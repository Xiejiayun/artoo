import { agentInstances, agentRuntimes, agents, computers, runs, tasks } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBlocker, setBlockerStatus } from "./services/collaboration-service.js";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("multi-machine load-aware scheduling, parallelism, and blocker suspend/resume (PR 10)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
    const now = server.ctx.clock.nowIso();

    // Update default computer with high CPU load, and add a second low-load machine.
    await server.db.db
      .update(computers)
      .set({ resources: { cpu_load: 1.8, memory_used_pct: 85, disk_free_gb: 20 } })
      .where(eq(computers.id, "computer_local_mock"));

    await server.db.db.insert(computers).values({
      id: "computer_second_fast",
      organizationId: "org_default",
      displayName: "Fast Linux Node",
      hostname: "linux-b",
      os: "linux",
      arch: "x64",
      status: "online",
      lastHeartbeatAt: now,
      resources: { cpu_load: 0.1, memory_used_pct: 20, disk_free_gb: 200 },
      capabilities: ["code.modify", "test.run", "code.review"],
      createdAt: now,
    });

    await server.db.db.insert(agents).values({
      id: "agent_second_reviewer",
      organizationId: "org_default",
      displayName: "Second Builder",
      kind: "coding",
      status: "idle",
      capabilities: ["code.modify", "test.run", "code.review"],
      createdAt: now,
    });

    await server.db.db.insert(agentRuntimes).values({
      id: "runtime_mock_b",
      organizationId: "org_default",
      computerId: "computer_second_fast",
      runtime: "mock",
      version: "0.1.0",
      status: "available",
      capabilities: ["code.modify", "test.run", "code.review"],
      lastSeenAt: now,
      metadata: {},
    });

    await server.db.db.insert(agentInstances).values({
      id: "instance_second_fast",
      organizationId: "org_default",
      projectId: "proj_artoo",
      computerId: "computer_second_fast",
      agentId: "agent_second_reviewer",
      runtime: "mock",
      status: "idle",
      workspaceRoot: "/srv/artoo-b",
      memoryScope: "project:proj_artoo:instance:instance_second_fast",
      config: {},
      createdAt: now,
    });
  });

  afterEach(async () => {
    await server.close();
  });

  async function createReadyTask(title: string, caps: string[] = ["code.modify"]) {
    const res = await server.app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      payload: { project_id: "proj_artoo", title, acceptance_criteria: ["pass"], required_capabilities: caps },
    });
    expect(res.statusCode).toBe(201);
    const task = res.json().task as { id: string; room_id: string };
    const ready = await server.app.inject({ method: "POST", url: `/api/v1/tasks/${task.id}/ready` });
    expect(ready.statusCode).toBe(200);
    return task;
  }

  it("dispatches independent tasks in parallel across two machines, prefers lower load, prioritizes reviews, and never over-allocates", async () => {
    // Authorize concurrency=2 for this project.
    const authRes = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
        scope: { version: 1, max_concurrent_runs: 2 },
      },
    });
    expect(authRes.statusCode).toBe(200);

    const tCoding1 = await createReadyTask("Implement changelog filter", ["code.modify"]);
    const tCoding2 = await createReadyTask("Implement version detail", ["code.modify"]);
    const tReview = await createReadyTask("Independent review of schema", ["code.review"]);

    const wave = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/scheduler/dispatch-wave",
      payload: {},
    });
    expect(wave.statusCode).toBe(200);
    const body = wave.json();
    expect(body.max_concurrent_runs).toBe(2);
    expect(body.dispatched).toHaveLength(2);

    // Review task gets prioritized first AND routed to the lower-load fast Linux node!
    expect(body.dispatched[0]).toMatchObject({
      task_id: tReview.id,
      computer_id: "computer_second_fast",
      task_kind: "review",
    });
    // Second independent task runs concurrently on the other machine!
    expect(body.dispatched[1]).toMatchObject({
      task_id: tCoding1.id,
      computer_id: "computer_local_mock",
      task_kind: "coding",
    });
    // Third task stays ready because project capacity=2 is full (no over-allocation).
    const [remaining] = await server.db.db.select().from(tasks).where(eq(tasks.id, tCoding2.id));
    expect(remaining?.status).toBe("ready");
    expect(await server.db.db.select().from(runs)).toHaveLength(2);
  });

  it("suspends a ready task when a blocker is opened and wakes it back to ready once resolved", async () => {
    const task = await createReadyTask("Blocked feature");
    const blocker = await createBlocker(server.ctx, {
      room_id: task.room_id,
      task_id: task.id,
      type: "human_input",
      owner_type: "user",
      owner_id: server.ctx.actorUserId,
      summary: "Need target environment domain",
    });

    const [suspended] = await server.db.db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(suspended?.status).toBe("blocked");

    // Wave dispatch skips blocked tasks.
    const blockedWave = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/scheduler/dispatch-wave",
      payload: {},
    });
    expect(blockedWave.json().dispatched).toHaveLength(0);

    // Resolving the blocker automatically wakes the task back to ready.
    await setBlockerStatus(server.ctx, blocker.id, "resolved", { mitigation: "Domain confirmed" });
    const [resumed] = await server.db.db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(resumed?.status).toBe("ready");
  });
});
