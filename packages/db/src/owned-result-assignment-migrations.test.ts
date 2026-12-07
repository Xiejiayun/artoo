import { PgliteDbClient } from "@artoo/storage";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { loadMigrationStatements } from "./migrations.js";
import { seedPreProjectSquads as seed } from "./migration-test-support.js";

const now = "2026-11-05T00:00:00Z";
const allocation = { version: 1, strategy: "per-run", base_path: "/owned" };
// Storage validates the versioned envelope. This deliberately incomplete fixture
// has no server admission authority and is never sent as a run request.
const assignment = { version: 1, fixture: "immutable original request" };
async function seedTask(client: PgliteDbClient) {
  await seed(client, now);
  await client.db.execute(sql`INSERT INTO tasks (id, organization_id, project_id, title, status, created_by_type, created_by_id, created_at, updated_at)
      VALUES ('task_owned', 'org_default', 'proj_artoo', 'Preserve the original assignment', 'ready', 'user', 'user_owner', ${now}, ${now})`);
}

it("appends an opt-in nullable assignment without rewriting history or replaying the migration", async () => {
  const before = await loadMigrationStatements("0031_goal_planning_capabilities.sql");
  const after = await loadMigrationStatements("0032_owned_result_assignment.sql");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.length - before.length).toBe(3);
  const client = await PgliteDbClient.create();
  try {
    await client.migrate(before);
    await seedTask(client);
    await client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id,
      runtime_id, status, workspace_root, workspace_branch, created_at)
      VALUES ('run_history', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder',
        'fixture', 'completed', '/Original//草稿 /', 'Feature/Exact-Case', ${now})`);
    const original = (await client.db.execute(sql`SELECT to_jsonb(r) AS row FROM runs r`)).rows;
    const journal = (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows;
    await client.migrate(after);
    expect(
      (
        await client.db.execute(sql`SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns WHERE table_name = 'runs' AND column_name = 'owned_result_assignment'`)
      ).rows,
    ).toEqual([
      { column_name: "owned_result_assignment", data_type: "jsonb", is_nullable: "YES", column_default: null },
    ]);
    expect(
      (await client.db.execute(sql`SELECT to_jsonb(r) - 'owned_result_assignment' AS row FROM runs r`)).rows,
    ).toEqual(original);
    expect(
      (await client.db.execute(sql`SELECT owned_result_assignment FROM runs WHERE id = 'run_history'`)).rows[0],
    ).toEqual({ owned_result_assignment: null });
    const upgraded = (await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows;
    expect(upgraded.slice(0, journal.length)).toEqual(journal);
    await client.migrate(after);
    expect((await client.db.execute(sql`SELECT * FROM artoo_meta.migrations ORDER BY position`)).rows).toEqual(
      upgraded,
    );
    await client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, created_at)
      VALUES ('run_ordinary', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder', 'fixture', 'queued', ${now})`);
    await client.db.execute(sql`UPDATE runs SET status = 'failed' WHERE id = 'run_ordinary'`);
    expect(
      (await client.db.execute(sql`SELECT status, owned_result_assignment FROM runs WHERE id = 'run_ordinary'`))
        .rows[0],
    ).toEqual({
      status: "failed",
      owned_result_assignment: null,
    });
  } finally {
    await client.close();
  }
});

it("requires a version-1 allocated assignment at insertion and prevents replacement or legacy downgrade", async () => {
  const client = await PgliteDbClient.create();
  try {
    await client.migrate(await loadMigrationStatements("0032_owned_result_assignment.sql"));
    await seedTask(client);
    const invalid = [null, "", true, 1, [], {}, { version: null }, { version: "1" }, { version: 2 }];
    let serial = 0;
    for (const value of invalid) {
      await expect(
        client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id,
        runtime_id, status, workspace_allocation, owned_result_assignment, created_at)
        VALUES (${`run_bad_${serial++}`}, 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder',
          'fixture', 'queued', ${JSON.stringify(allocation)}::jsonb, ${JSON.stringify(value)}::jsonb, ${now})`),
      ).rejects.toThrow();
    }
    await expect(
      client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, owned_result_assignment, created_at)
        VALUES ('run_missing_allocation', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder', 'fixture', 'queued', ${JSON.stringify(assignment)}::jsonb, ${now})`),
    ).rejects.toThrow();
    await expect(
      client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, workspace_allocation, verification_requirement, owned_result_assignment, created_at)
        VALUES ('run_mixed', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder', 'fixture', 'queued', ${JSON.stringify(allocation)}::jsonb, '{"version":1}'::jsonb, ${JSON.stringify(assignment)}::jsonb, ${now})`),
    ).rejects.toThrow();
    await client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, workspace_allocation, owned_result_assignment, created_at)
      VALUES ('run_owned', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder', 'fixture', 'queued', ${JSON.stringify(allocation)}::jsonb, ${JSON.stringify(assignment)}::jsonb, ${now})`);
    await client.db.execute(sql`INSERT INTO runs (id, organization_id, task_id, computer_id, agent_instance_id, runtime_id, status, workspace_allocation, created_at)
      VALUES ('run_legacy', 'org_default', 'task_owned', 'computer_local_mock', 'instance_mock_coder', 'fixture', 'queued', ${JSON.stringify(allocation)}::jsonb, ${now})`);
    await expect(
      client.db.execute(sql`UPDATE runs SET owned_result_assignment = NULL WHERE id = 'run_owned'`),
    ).rejects.toThrow();
    await expect(
      client.db.execute(
        sql`UPDATE runs SET owned_result_assignment = ${JSON.stringify({ ...assignment, fixture: "replacement" })}::jsonb WHERE id = 'run_owned'`,
      ),
    ).rejects.toThrow();
    await expect(
      client.db.execute(
        sql`UPDATE runs SET owned_result_assignment = ${JSON.stringify(assignment)}::jsonb WHERE id = 'run_legacy'`,
      ),
    ).rejects.toThrow();
    await expect(
      client.db.execute(sql`UPDATE runs SET workspace_allocation = NULL WHERE id = 'run_owned'`),
    ).rejects.toThrow();
    await expect(
      client.db.execute(sql`UPDATE runs SET verification_requirement = '{"version":1}'::jsonb WHERE id = 'run_owned'`),
    ).rejects.toThrow();
    await client.db.execute(
      sql`UPDATE runs SET owned_result_assignment = ${JSON.stringify(assignment)}::jsonb, status = 'running' WHERE id = 'run_owned'`,
    );
    expect(
      (await client.db.execute(sql`SELECT status, owned_result_assignment FROM runs WHERE id = 'run_owned'`)).rows[0],
    ).toEqual({
      status: "running",
      owned_result_assignment: assignment,
    });
    expect(
      (await client.db.execute(sql`SELECT owned_result_assignment FROM runs WHERE id = 'run_legacy'`)).rows[0],
    ).toEqual({ owned_result_assignment: null });
  } finally {
    await client.close();
  }
});
