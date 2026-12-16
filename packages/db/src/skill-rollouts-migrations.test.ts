import { PgliteDbClient } from "@artoo/storage";
import { expect, it } from "vitest";
import { loadMigrationStatements } from "./migrations.js";
import { computers, skillRollouts, skillRolloutTargets } from "./schema.js";
import { seed } from "./seed.js";

it("adds rollout storage on top of 0089 while preserving machines and rejecting invalid rollout data", async () => {
  const before = await loadMigrationStatements("0089_agent_execution_config.sql");
  const after = await loadMigrationStatements("0090_skill_rollouts.sql");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.length - before.length).toBe(4);
  const client = await PgliteDbClient.create();
  try {
    const createdAt = "2026-12-16T00:00:00Z";
    await client.migrate(before);
    await seed(client, createdAt);
    const machines = await client.db.select().from(computers);
    await client.migrate(after);
    await client.migrate(after);
    expect(await client.db.select().from(computers)).toEqual(machines);
    expect(await client.db.select().from(skillRolloutTargets)).toEqual([]);
    const row = {
      id: "batch",
      organizationId: "org_default",
      requestedBy: "user_owner",
      source: "org/repo",
      skillId: "test",
      revision: "a".repeat(40),
      sha256: "b".repeat(64),
      bundle: { version: 1 },
      runtime: "codex",
      createdAt,
      expiresAt: "2026-12-17T00:00:00Z",
    };
    for (const extra of [{ runtime: "unavailable" }, { bundle: {} }, { expiresAt: createdAt }]) {
      await expect(client.db.insert(skillRollouts).values({ ...row, ...extra })).rejects.toThrow();
    }
    await client.db.insert(skillRollouts).values(row);
    expect(await client.db.select().from(skillRollouts)).toHaveLength(1);
  } finally {
    await client.close();
  }
});
