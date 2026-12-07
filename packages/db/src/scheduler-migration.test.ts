import { PgliteDbClient } from "@artoo/storage";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { loadMigrationStatements } from "./migrations.js";
import { schedulerTaskProjections } from "./scheduler-schema.js";
import { seedPreInstanceIsolation as seed } from "./migration-test-support.js";

describe("additive scheduler migration", () => {
  const clients: PgliteDbClient[] = [];
  afterEach(async () => {
    for (const client of clients) await client.close();
    clients.length = 0;
  });
  it("preserves legacy data/journal on upgrade failure, upgrades and restores a full backup", async () => {
    const client = await PgliteDbClient.create();
    clients.push(client);
    const baseline = await loadMigrationStatements("0062_literal_search_indexes.sql");
    await client.migrate(baseline);
    const now = "2026-06-13T00:00:00.000Z";
    await seed(client, now);
    await client.db.execute(sql`INSERT INTO tasks (id, organization_id, project_id, title, status, created_by_type, created_by_id, created_at, updated_at)
      VALUES ('existing', 'org_default', 'proj_artoo', 'Existing task', 'running', 'user', 'user_owner', ${now}, ${now})`);
    await client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, created_at)
      VALUES ('existing_run', 'org_default', 'existing', 'computer_local_mock', 'instance_mock_coder', 'mock', 'running', ${now})`);
    const readHistoricalTasks = async (database = client) =>
      (await database.db.execute(sql`SELECT to_jsonb(t) - 'requirement_id' AS row FROM tasks t ORDER BY id`)).rows;
    const readHistoricalRuns = async (database = client) =>
      (await database.db.execute(sql`SELECT to_jsonb(r) - 'execution_config' AS row FROM runs r ORDER BY id`)).rows;
    const originalTasks = await readHistoricalTasks(),
      originalRuns = await readHistoricalRuns();
    const journal = (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows;
    const all = await loadMigrationStatements();
    expect(all.slice(0, baseline.length)).toEqual(baseline);
    await expect(client.migrate([...all, "SELECT 1/0"])).rejects.toThrow();
    expect((await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows).toEqual(journal);
    expect(
      (await client.db.execute(sql`SELECT to_regclass('public.scheduler_task_projections') AS name`)).rows,
    ).toEqual([{ name: null }]);
    expect(await readHistoricalTasks()).toEqual(originalTasks);
    expect(await readHistoricalRuns()).toEqual(originalRuns);
    await client.migrate(all);
    expect(
      (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows.slice(
        0,
        journal.length,
      ),
    ).toEqual(journal);
    // DDL migration does not fabricate histories or timestamps.
    expect(await client.db.select().from(schedulerTaskProjections)).toEqual([]);
    await client.db.insert(schedulerTaskProjections).values({
      taskId: "existing",
      organizationId: "org_default",
      projectId: "proj_artoo",
      legacyStatus: "running",
      attemptCount: 1,
      sourceUpdatedAt: now,
      syncedAt: now,
    });
    for (const invalid of [{ version: 2 }, { leaseEpoch: -1 }, { attemptCount: -1 }, { legacyStatus: "queued" }]) {
      await expect(
        client.db.update(schedulerTaskProjections).set(invalid).where(eq(schedulerTaskProjections.taskId, "existing")),
      ).rejects.toThrow();
    }
    const archive = await client.backup();
    const restored = await PgliteDbClient.create({ archive });
    clients.push(restored);
    await restored.migrate(all);
    expect(await readHistoricalTasks(restored)).toEqual(originalTasks);
    expect(await readHistoricalRuns(restored)).toEqual(originalRuns);
    expect(await restored.db.select().from(schedulerTaskProjections)).toEqual(
      await client.db.select().from(schedulerTaskProjections),
    );
    await restored.migrate(all);
  }, 120_000);
});
