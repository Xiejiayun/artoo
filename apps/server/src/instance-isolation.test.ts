import { agentInstances, agentRuntimes, projects } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("1:1 agent instance project isolation and provisioning (PR 04)", () => {
  let server: TestServer;
  const instanceId = "instance_mock_coder";

  beforeEach(async () => {
    server = await buildTestServer();
    await server.db.db.insert(projects).values({
      id: "proj_second",
      organizationId: "org_default",
      name: "Second Project",
      defaultWorkspace: "/srv/second",
      createdAt: server.ctx.clock.nowIso(),
    });
  });

  afterEach(async () => {
    await server.close();
  });

  it("rejects claiming an instance already bound to another project with 409 INSTANCE_PROJECT_EXCLUSIVE", async () => {
    const res = await server.app.inject({
      method: "POST",
      url: `/api/v1/agent-instances/${instanceId}/claim`,
      payload: { project_id: "proj_second" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain("INSTANCE_PROJECT_EXCLUSIVE");
    expect(res.json().error.details).toMatchObject({
      code: "INSTANCE_PROJECT_EXCLUSIVE",
      bound_project_id: "proj_artoo",
    });

    // Idempotent claim for the already-bound project succeeds without altering memory_scope.
    const same = await server.app.inject({
      method: "POST",
      url: `/api/v1/agent-instances/${instanceId}/claim`,
      payload: { project_id: "proj_artoo" },
    });
    expect(same.statusCode).toBe(200);
    expect(same.json().agent_instance.project_id).toBe("proj_artoo");
  });

  it("rotates memory_scope on release and allows claiming idle instances cleanly", async () => {
    const [before] = await server.db.db.select().from(agentInstances).where(eq(agentInstances.id, instanceId));
    expect(before?.memoryScope).toBe(`project:proj_artoo:instance:${instanceId}`);

    const released = await server.app.inject({
      method: "POST",
      url: `/api/v1/agent-instances/${instanceId}/release`,
    });
    expect(released.statusCode).toBe(200);
    const releasedInst = released.json().agent_instance;
    expect(releasedInst.project_id).toBeNull();
    expect(releasedInst.memory_scope).toMatch(/^unassigned:instance:instance_mock_coder:released_/);

    const claimed = await server.app.inject({
      method: "POST",
      url: `/api/v1/agent-instances/${instanceId}/claim`,
      payload: { project_id: "proj_second" },
    });
    expect(claimed.statusCode).toBe(200);
    const claimedInst = claimed.json().agent_instance;
    expect(claimedInst.project_id).toBe("proj_second");
    expect(claimedInst.memory_scope).toMatch(/^project:proj_second:instance:instance_mock_coder:/);
    expect(claimedInst.memory_scope).not.toBe(before?.memoryScope);
  });

  it("clones an isolated instance on the same machine without affecting the original project binding", async () => {
    const cloned = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_second/team/clone-instance",
      payload: { source_instance_id: instanceId },
    });
    expect(cloned.statusCode).toBe(201);
    const inst = cloned.json().agent_instance;
    expect(inst.id).not.toBe(instanceId);
    expect(inst.project_id).toBe("proj_second");
    expect(inst.computer_id).toBe("computer_local_mock");
    expect(inst.workspace_root).toContain("proj_second");
    expect(inst.memory_scope).toMatch(/^project:proj_second:instance:/);

    const [original] = await server.db.db.select().from(agentInstances).where(eq(agentInstances.id, instanceId));
    expect(original?.projectId).toBe("proj_artoo");
  });

  it("provisions multiple isolated team members for a project transactionally", async () => {
    await server.db.db
      .update(agentRuntimes)
      .set({ capabilities: ["code.modify", "test.run"] })
      .where(eq(agentRuntimes.id, "runtime_mock"));

    const res = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_second/team/provision",
      payload: {
        members: [
          { computer_id: "computer_local_mock", runtime: "mock", display_name: "Builder", kind: "coding" },
          { computer_id: "computer_local_mock", runtime: "mock", display_name: "Reviewer", kind: "reviewer" },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.agents).toHaveLength(2);
    expect(body.agent_instances).toHaveLength(2);
    expect(body.agent_instances[0].project_id).toBe("proj_second");
    expect(body.agent_instances[1].project_id).toBe("proj_second");
    expect(body.agent_instances[0].memory_scope).not.toBe(body.agent_instances[1].memory_scope);
    expect(body.agent_instances[0].workspace_root).not.toBe(body.agent_instances[1].workspace_root);
  });
});
