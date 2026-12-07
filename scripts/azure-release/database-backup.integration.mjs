import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { databaseBackupPlan, RESTORE_ARGS } from "./database-backup.mjs";

assert.equal(process.env.ARTOO_POSTGRES_TEST_ISOLATED, "1", "Requires an explicitly isolated PostgreSQL 17 fixture");
const adminUrl = new URL(process.env.ARTOO_POSTGRES_TEST_ADMIN_URL);
assert.ok(
  ["postgres:", "postgresql:"].includes(adminUrl.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(adminUrl.hostname) &&
    adminUrl.pathname === "/postgres" &&
    !adminUrl.search &&
    !adminUrl.hash,
  "Only a direct loopback fixture in the postgres maintenance database is allowed",
);
const connection = {
  host: adminUrl.hostname.replace(/^\[|\]$/g, ""),
  port: Number(adminUrl.port || 5432),
  user: decodeURIComponent(adminUrl.username),
  password: decodeURIComponent(adminUrl.password),
  ssl: false,
  connectionTimeoutMillis: 5000,
};
const container = process.env.ARTOO_POSTGRES_TEST_CONTAINER;
if (container) assert.match(container, /^[0-9a-f]{12,64}$/);
const migration = await readFile(
  new URL("../../packages/db/migrations/0062_literal_search_indexes.sql", import.meta.url),
  "utf8",
);

function tool(program, database, args, input) {
  // CI uses the service's own PG17 utilities. Local runs use the binaries on PATH.
  const env = {
    ...process.env,
    PGHOST: connection.host,
    PGPORT: String(connection.port),
    PGUSER: connection.user,
    PGPASSWORD: connection.password,
    PGDATABASE: database,
    PGSSLMODE: "disable",
  };
  const inherit = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSSLMODE"].flatMap((key) => ["-e", key]);
  const result = spawnSync(
    container ? "docker" : program,
    container ? ["exec", "-i", ...inherit, container, program, ...args] : args,
    { input, env, timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, program + ": " + result.stderr.toString());
  return result.stdout;
}

async function fixtureDatabase(t, admin) {
  const name = "artoo_backup_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE DATABASE " + name + " TEMPLATE template0");
  const client = new pg.Client({ ...connection, database: name });
  t.after(async () => {
    try {
      await client.end();
    } finally {
      await admin.query("DROP DATABASE " + name);
    }
  });
  await client.connect();
  return { name, client };
}

describe("scoped PostgreSQL 17 release backups", () => {
  const admin = new pg.Client({ ...connection, database: "postgres" });
  before(async () => {
    await admin.connect();
    assert.match((await admin.query("SHOW server_version")).rows[0].server_version, /^17\./);
    for (const program of ["pg_dump", "pg_restore", "psql"]) {
      assert.match(tool(program, "postgres", ["--version"]).toString(), /\(PostgreSQL\) 17\./);
    }
  });
  after(() => admin.end());
  for (const schema of [null, "public", 'Trgm "External"']) {
    it("restores data, journal and indexes with pg_trgm " + (schema ?? "absent"), async (t) => {
      const source = await fixtureDatabase(t, admin);
      const destination = await fixtureDatabase(t, admin);
      await source.client.query(
        [
          "CREATE SCHEMA ignored_provider",
          "CREATE TABLE ignored_provider.never_export (payload text)",
          "INSERT INTO ignored_provider.never_export VALUES ('outside scope')",
          "CREATE SCHEMA artoo_meta",
          "CREATE TABLE artoo_meta.migrations (position integer, checksum text)",
          "INSERT INTO artoo_meta.migrations VALUES (0, repeat('a',64)), (1, repeat('b',64))",
          "CREATE TABLE public.tasks (title text, description text)",
          "CREATE TABLE public.messages (body text, moderated_at timestamptz)",
          "INSERT INTO public.tasks VALUES ('needle title', 'fixture description')",
          "INSERT INTO public.messages VALUES ('fixture body', NULL)",
        ].join(";\n"),
      );
      if (schema) {
        if (schema !== "public") {
          const quoted = '"' + schema.replaceAll('"', '""') + '"';
          await source.client.query("CREATE SCHEMA " + quoted);
          await source.client.query("CREATE TABLE " + quoted + ".never_export (payload text)");
          await source.client.query("INSERT INTO " + quoted + ".never_export VALUES ('outside scope')");
          await source.client.query("CREATE EXTENSION pg_trgm WITH SCHEMA " + quoted);
          await source.client.query("SET search_path TO public, " + quoted);
        }
        await source.client.query(migration);
      }

      const { dumpArgs, restorePrelude } = await databaseBackupPlan(source.client);
      const archive = tool("pg_dump", source.name, dumpArgs);
      const toc = tool("pg_restore", destination.name, ["--list"], archive).toString();
      assert.doesNotMatch(toc, /ignored_provider|never_export/);
      assert.equal(/\bEXTENSION - pg_trgm\b/.test(toc), schema !== null);
      const getExtension =
        "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_trgm'";
      assert.deepEqual((await destination.client.query(getExtension)).rows, []);
      tool("psql", destination.name, ["-X", "-v", "ON_ERROR_STOP=1", "-f", "-"], restorePrelude);
      tool("pg_restore", destination.name, [...RESTORE_ARGS, "-d", destination.name], archive);
      const rows = async (sql) => (await destination.client.query(sql)).rows;
      assert.deepEqual(await rows(getExtension), schema ? [{ nspname: schema }] : []);
      assert.deepEqual(await rows("SELECT 1 FROM pg_namespace WHERE nspname = 'ignored_provider'"), []);
      assert.deepEqual(await rows("SELECT 1 FROM pg_class WHERE relname = 'never_export'"), []);
      assert.deepEqual(await rows("SELECT title, description FROM public.tasks"), [
        { title: "needle title", description: "fixture description" },
      ]);
      assert.deepEqual(await rows("SELECT body FROM public.messages"), [{ body: "fixture body" }]);
      const journal = "SELECT position, checksum FROM artoo_meta.migrations ORDER BY position";
      assert.deepEqual(await rows(journal), (await source.client.query(journal)).rows);
      const indexes = await rows(
        "SELECT c.relname, i.indisvalid, n.nspname FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid " +
          "JOIN pg_opclass op ON op.oid=i.indclass[0] JOIN pg_namespace n ON n.oid=op.opcnamespace " +
          "WHERE op.opcname='gin_trgm_ops' ORDER BY c.relname",
      );
      assert.deepEqual(
        indexes,
        schema
          ? ["messages_body_trgm_idx", "tasks_description_trgm_idx", "tasks_title_trgm_idx"].map((relname) => ({
              relname,
              indisvalid: true,
              nspname: schema,
            }))
          : [],
      );
    });
  }
});
