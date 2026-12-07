import { PgliteDbClient } from "@artoo/storage";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { loadMigrationStatements } from "./migrations.js";
import { runs, tasks } from "./schema.js";
import { seed } from "./seed.js";

const now = "2026-12-07T00:00:00.000Z";

async function seedTask(client: PgliteDbClient) {
  await seed(client, now);
  await client.db.insert(tasks).values({
    id: "task_exec_cfg",
    organizationId: "org_default",
    projectId: "proj_artoo",
    title: "Execution config snapshot task",
    status: "ready",
    createdByType: "user",
    createdById: "user_owner",
    createdAt: now,
    updatedAt: now,
  });
}

const runDefaults = {
  organizationId: "org_default",
  taskId: "task_exec_cfg",
  computerId: "computer_local_mock",
  agentInstanceId: "instance_mock_coder",
  runtimeId: "codex",
  status: "queued",
  createdAt: now,
};

it("appends nullable runs.execution_config in 0089 without altering prior migrations or existing rows", async () => {
  const before = await loadMigrationStatements("0088_deployment_gates_and_live.sql");
  const after = await loadMigrationStatements("0089_agent_execution_config.sql");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.length - before.length).toBe(2);

  const client = await PgliteDbClient.create();
  try {
    await client.migrate(before);
    await seedTask(client);
    await client.db.execute(sql`
      INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, created_at)
      VALUES ('run_legacy', 'org_default', 'task_exec_cfg', 'computer_local_mock', 'instance_mock_coder', 'codex', 'completed', ${now})
    `);
    const original = (await client.db.execute(sql`SELECT to_jsonb(r) AS row FROM runs r`)).rows;
    const journalBefore = (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows;

    await client.migrate(after);

    const col = (
      await client.db.execute(sql`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_name = 'runs' AND column_name = 'execution_config'
      `)
    ).rows;
    expect(col).toEqual([
      { column_name: "execution_config", data_type: "jsonb", is_nullable: "YES", column_default: null },
    ]);
    expect((await client.db.execute(sql`SELECT to_jsonb(r) - 'execution_config' AS row FROM runs r`)).rows).toEqual(
      original,
    );
    expect((await client.db.select().from(runs).where(eq(runs.id, "run_legacy")))[0]!.executionConfig).toBeNull();

    const journalAfter = (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows;
    expect(journalAfter.slice(0, journalBefore.length)).toEqual(journalBefore);
    // Re-running migration is idempotent.
    await client.migrate(after);
    expect((await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows).toEqual(
      journalAfter,
    );
  } finally {
    await client.close();
  }
});

it("enforces version-1 object CHECK constraint on runs.execution_config", async () => {
  const client = await PgliteDbClient.create();
  try {
    await client.migrate(await loadMigrationStatements("0089_agent_execution_config.sql"));
    await seedTask(client);

    const validConfig = {
      version: 1,
      model: "gemini-4-neon",
      thinking_effort: "high",
      workspace_access: "workspace_rw",
    };
    await client.db.insert(runs).values({
      ...runDefaults,
      id: "run_with_config",
      executionConfig: validConfig,
    });
    await client.db.insert(runs).values({
      ...runDefaults,
      id: "run_without_config",
    });

    expect((await client.db.select().from(runs).where(eq(runs.id, "run_with_config")))[0]!.executionConfig).toEqual(
      validConfig,
    );
    expect(
      (await client.db.select().from(runs).where(eq(runs.id, "run_without_config")))[0]!.executionConfig,
    ).toBeNull();

    const invalidValues = ["", true, 1, [], {}, { version: null }, { version: "1" }, { version: 2 }];
    let serial = 0;
    for (const bad of invalidValues) {
      await expect(
        client.db.execute(sql`
          INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, execution_config, created_at)
          VALUES (${`run_bad_${serial++}`}, 'org_default', 'task_exec_cfg', 'computer_local_mock', 'instance_mock_coder', 'codex', 'queued', ${JSON.stringify(bad)}::jsonb, ${now})
        `),
      ).rejects.toThrow();
    }
  } finally {
    await client.close();
  }
});
