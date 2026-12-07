export const RESTORE_PRELUDE_FILE = "database-restore-prelude.sql";
export const RESTORE_ARGS = Object.freeze(["--exit-on-error", "--clean", "--if-exists", "--no-owner", "--no-acl"]);

export async function databaseBackupPlan(client) {
  const { rows } = await client.query(`
    SELECT CASE WHEN ns.nspname IN ('public', 'artoo_meta', 'pg_catalog', 'information_schema') THEN ''
                ELSE pg_catalog.format('CREATE SCHEMA IF NOT EXISTS %I;', ns.nspname) END AS prelude
    FROM pg_catalog.pg_extension ext
    JOIN pg_catalog.pg_namespace ns ON ns.oid = ext.extnamespace
    WHERE ext.extname = 'pg_trgm'
  `);
  const dumpArgs = ["--format=custom", "--no-owner", "--no-acl", "--schema=public", "--schema=artoo_meta"];
  // Schema-filtered pg_dump needs the extension explicitly to restore its index operator classes.
  if (rows.length) dumpArgs.push("--extension=pg_trgm");
  return { dumpArgs, restorePrelude: rows[0]?.prelude ? `${rows[0].prelude}\n` : "" };
}
