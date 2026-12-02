import { agents, projectDecisions } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("project decision-maker and authorization governance (PR 06)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it("defaults to key_checkpoints v0 and requires appointing a logical decision-maker for delegated_team", async () => {
    const initial = await server.app.inject({ method: "GET", url: "/api/v1/projects/proj_artoo/authorization" });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().authorization).toMatchObject({
      project_id: "proj_artoo",
      version: 0,
      mode: "key_checkpoints",
      status: "active",
      decision_maker_agent_id: null,
    });

    const missingDm = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "delegated_team",
        decision_maker_agent_id: null,
      },
    });
    expect(missingDm.statusCode).toBe(400);

    const granted = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "delegated_team",
        decision_maker_agent_id: "agent_mock_coder",
        scope: {
          version: 1,
          allow_auto_merge: true,
          allow_auto_deploy: true,
          deploy_trigger: "deploy_on_merge",
          target_environment: "https://changelog.example.com",
          rollback_policy: "auto_last_healthy",
          max_concurrent_runs: 4,
          max_auto_repairs: 3,
        },
      },
    });
    expect(granted.statusCode).toBe(200);
    expect(granted.json().authorization).toMatchObject({
      version: 1,
      mode: "delegated_team",
      status: "active",
      decision_maker_agent_id: "agent_mock_coder",
      authorized_by_user_id: server.ctx.actorUserId,
    });

    // Stale expected_version is rejected with 409.
    const stale = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
      },
    });
    expect(stale.statusCode).toBe(409);
  });

  it("separates user authorization from decision-maker agent decisions, prevents replay/impersonation, and blocks mandatory human approvals", async () => {
    await server.db.db.insert(agents).values({
      id: "agent_other",
      organizationId: "org_default",
      displayName: "Other Agent",
      kind: "reviewer",
      status: "idle",
      capabilities: ["code.review"],
      createdAt: server.ctx.clock.nowIso(),
    });

    const grant = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "delegated_team",
        decision_maker_agent_id: "agent_mock_coder",
      },
    });
    expect(grant.statusCode).toBe(200);

    // Non-decision-maker agent is forbidden.
    const impostor = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/decisions",
      payload: {
        authorization_version: 1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_other",
        subject_kind: "disagreement",
        subject_id: "dis_1",
        subject_revision: 1,
        outcome: "resolved",
        rationale: "Trying to decide without appointment",
      },
    });
    expect(impostor.statusCode).toBe(403);

    // Mandatory human approval cannot be signed by the decision-maker agent.
    const forcedHuman = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/decisions",
      payload: {
        authorization_version: 1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
        subject_kind: "release_gate",
        subject_id: "rel_1",
        subject_revision: 1,
        outcome: "approved",
        rationale: "Attempt bypass",
        requires_human_approval: true,
      },
    });
    expect(forcedHuman.statusCode).toBe(409);

    // Valid decision-maker decision separates authorized_by_user_id from decider_agent_id (decider_user_id MUST be null).
    const ok = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/decisions",
      payload: {
        authorization_version: 1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
        subject_kind: "disagreement",
        subject_id: "dis_1",
        subject_revision: 1,
        outcome: "resolved",
        rationale: "Default changelog sort descending by release date.",
      },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().decision).toMatchObject({
      authorized_by_user_id: server.ctx.actorUserId,
      decider_kind: "decision_maker_agent",
      decider_user_id: null,
      decider_agent_id: "agent_mock_coder",
      authorization_version: 1,
    });

    // Exact replay is idempotent (200, replayed: true) without inserting duplicate row.
    const replay = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/decisions",
      payload: {
        authorization_version: 1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
        subject_kind: "disagreement",
        subject_id: "dis_1",
        subject_revision: 1,
        outcome: "resolved",
        rationale: "Default changelog sort descending by release date.",
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);

    // Immutability trigger blocks updates in DB.
    await expect(
      server.db.db
        .update(projectDecisions)
        .set({ outcome: "rejected" })
        .where(eq(projectDecisions.id, ok.json().decision.id)),
    ).rejects.toThrow();
    const [unchanged] = await server.db.db
      .select()
      .from(projectDecisions)
      .where(eq(projectDecisions.id, ok.json().decision.id));
    expect(unchanged?.outcome).toBe("resolved");

    // Revoking authorization increments version and invalidates further agent decisions.
    const revoked = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/authorization/revoke",
      payload: { expected_version: 1 },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().authorization).toMatchObject({
      version: 2,
      status: "revoked",
      mode: "key_checkpoints",
      decision_maker_agent_id: null,
    });

    const afterRevoke = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/decisions",
      payload: {
        authorization_version: 2,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
        subject_kind: "disagreement",
        subject_id: "dis_2",
        subject_revision: 1,
        outcome: "resolved",
        rationale: "Should fail after revoke",
      },
    });
    expect(afterRevoke.statusCode).toBe(409);
  });
});
