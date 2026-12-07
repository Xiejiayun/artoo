import { agentInstances, agentRuntimes, agents, computers, runs, users } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("disconnect, emergency stop, epoch fencing, and safe failover recovery (PR 11 / E2E-08 & E2E-09)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
    const now = server.ctx.clock.nowIso();
    await server.db.db.insert(computers).values({
      id: "computer_b",
      organizationId: "org_default",
      displayName: "Machine B",
      hostname: "machine-b",
      os: "linux",
      arch: "x64",
      status: "online",
      lastHeartbeatAt: now,
      resources: { cpu_load: 0.2, memory_used_pct: 30, disk_free_gb: 100 },
      capabilities: ["code.modify", "test.run"],
      createdAt: now,
    });
    await server.db.db.insert(agents).values({
      id: "agent_b",
      organizationId: "org_default",
      displayName: "Agent B",
      kind: "coding",
      status: "idle",
      capabilities: ["code.modify", "test.run"],
      createdAt: now,
    });
    await server.db.db.insert(agentRuntimes).values({
      id: "runtime_b",
      organizationId: "org_default",
      computerId: "computer_b",
      runtime: "mock",
      version: "0.1.0",
      status: "available",
      capabilities: ["code.modify", "test.run"],
      lastSeenAt: now,
      metadata: {},
    });
    await server.db.db.insert(agentInstances).values({
      id: "instance_b",
      organizationId: "org_default",
      projectId: "proj_artoo",
      computerId: "computer_b",
      agentId: "agent_b",
      runtime: "mock",
      status: "idle",
      workspaceRoot: "/srv/b",
      memoryScope: "project:proj_artoo:instance:instance_b",
      config: {},
      createdAt: now,
    });
  });

  afterEach(async () => {
    await server.close();
  });

  async function startRunOnA() {
    const taskRes = await server.app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      payload: { project_id: "proj_artoo", title: "Epoch fenced work", acceptance_criteria: ["done"] },
    });
    const taskId = taskRes.json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${taskId}/ready` });
    const assignRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/assign`,
      payload: { mode: "manual", agent_instance_id: "instance_mock_coder" },
    });
    const runId = assignRes.json().run.id as string;
    const leaseRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/epoch-lease`,
      payload: { ttl_ms: 30_000 },
    });
    expect(leaseRes.statusCode).toBe(201);
    return { taskId, runId, epoch: leaseRes.json().lease.epoch as number };
  }

  it("retains slot on emergency stop until process_tree_gone=true and remaining_pids=0, then frees slot for reuse (E2E-08)", async () => {
    const { taskId, runId, epoch } = await startRunOnA();
    const stopRes = await server.app.inject({ method: "POST", url: `/api/v1/runs/${runId}/emergency-stop` });
    expect(stopRes.statusCode).toBe(200);
    expect(stopRes.json().lease.status).toBe("stop_requested");
    expect(stopRes.json().lease.process_closure_confirmed).toBe(false);

    // Run remains active (NOT cancelled yet) until physical closure; failover MUST be blocked!
    const [activeRun] = await server.db.db.select().from(runs).where(eq(runs.id, runId));
    expect(activeRun?.status).not.toBe("cancelled");

    const prematureFailover = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/failover`,
      payload: { target_agent_instance_id: "instance_b" },
    });
    expect(prematureFailover.statusCode).toBe(409);
    expect(prematureFailover.json().error.message).toContain("UNCERTAIN_PROCESS_CLOSURE");

    // Reporting remaining_pids > 0 fails closed.
    const partialClose = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/confirm-closure`,
      payload: { epoch, process_tree_gone: true, remaining_pids: 1 },
    });
    expect(partialClose.statusCode).toBe(409);

    // Confirmed 0 remaining PIDs transitions run to cancelled and frees slot!
    const confirmed = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/confirm-closure`,
      payload: { epoch, process_tree_gone: true, remaining_pids: 0 },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().lease.status).toBe("closed_confirmed");
    const [cancelledRun] = await server.db.db.select().from(runs).where(eq(runs.id, runId));
    expect(cancelledRun?.status).toBe("cancelled");

    // Now failover/reuse succeeds with epoch 2!
    const reused = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/failover`,
      payload: { target_agent_instance_id: "instance_b" },
    });
    expect(reused.statusCode).toBe(201);
    expect(reused.json().lease.epoch).toBe(2);
  });

  it("blocks duplicate execution on lease expiry until closure is confirmed, and rejects stale epoch writes (E2E-09)", async () => {
    const { taskId, runId, epoch } = await startRunOnA();
    expect(epoch).toBe(1);

    // Lease expires due to disconnect -> status becomes expired_uncertain, NOT released.
    const expired = await server.app.inject({ method: "POST", url: `/api/v1/runs/${runId}/epoch-expire` });
    expect(expired.statusCode).toBe(200);
    expect(expired.json().lease.status).toBe("expired_uncertain");

    // Machine A reconnecting with old epoch=1 heartbeat is fenced immediately!
    const staleHb1 = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/epoch-heartbeat`,
      payload: { epoch: 1 },
    });
    expect(staleHb1.statusCode).toBe(409);
    expect(staleHb1.json().error.message).toContain("STALE_EPOCH_FENCED");

    // Attempting failover to Machine B while epoch 1 closure is uncertain is blocked!
    const blockedFailover = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/failover`,
      payload: { target_agent_instance_id: "instance_b" },
    });
    expect(blockedFailover.statusCode).toBe(409);
    expect(blockedFailover.json().error.message).toContain("UNCERTAIN_PROCESS_CLOSURE");

    // Once Machine A confirms physical process closure, failover to Machine B issues epoch=2.
    await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/confirm-closure`,
      payload: { epoch: 1, process_tree_gone: true, remaining_pids: 0 },
    });
    const failover = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/failover`,
      payload: { target_agent_instance_id: "instance_b" },
    });
    expect(failover.statusCode).toBe(201);
    expect(failover.json().lease.epoch).toBe(2);
    expect(failover.json().lease.computer_id).toBe("computer_b");

    // Delayed write from Machine A carrying old epoch=1 is STILL strictly rejected!
    const staleHb2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/epoch-heartbeat`,
      payload: { epoch: 1 },
    });
    expect(staleHb2.statusCode).toBe(409);
    expect(staleHb2.json().error.message).toContain("STALE_EPOCH_FENCED");
  });

  it("enforces administrator RBAC (403 for member, allowed for owner/admin) on all run-epoch routes", async () => {
    const { runId, epoch } = await startRunOnA();
    await server.db.db.insert(users).values({
      id: "user_non_admin_member",
      organizationId: "org_default",
      displayName: "Regular Member",
      email: "member-epoch@example.com",
      role: "member",
      createdAt: server.ctx.clock.nowIso(),
    });
    const prevActor = server.ctx.actorUserId;
    try {
      server.ctx.actorUserId = "user_non_admin_member";
      const leaseRes = await server.app.inject({
        method: "POST",
        url: `/api/v1/runs/${runId}/epoch-lease`,
        payload: { ttl_ms: 30_000 },
      });
      expect(leaseRes.statusCode).toBe(403);

      const hbRes = await server.app.inject({
        method: "POST",
        url: `/api/v1/runs/${runId}/epoch-heartbeat`,
        payload: { epoch },
      });
      expect(hbRes.statusCode).toBe(403);

      const stopRes = await server.app.inject({
        method: "POST",
        url: `/api/v1/runs/${runId}/emergency-stop`,
      });
      expect(stopRes.statusCode).toBe(403);

      const closeRes = await server.app.inject({
        method: "POST",
        url: `/api/v1/runs/${runId}/confirm-closure`,
        payload: { epoch, process_tree_gone: true, remaining_pids: 0 },
      });
      expect(closeRes.statusCode).toBe(403);
    } finally {
      server.ctx.actorUserId = prevActor;
    }

    // Owner succeeds on the same routes.
    const ownerHb = await server.app.inject({
      method: "POST",
      url: `/api/v1/runs/${runId}/epoch-heartbeat`,
      payload: { epoch },
    });
    expect(ownerHb.statusCode).toBe(200);
  });
});
