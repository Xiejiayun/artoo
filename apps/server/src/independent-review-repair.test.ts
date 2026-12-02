import { agents, taskEnqueueSources } from "@artoo/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";
import { loadSchedulerRollout } from "./config/scheduler-rollout.js";

describe("independent non-author review, bounded auto-repair, and owner escalation (PR 13 / E2E-07)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
    await server.db.db.insert(agents).values({
      id: "agent_independent_reviewer",
      organizationId: "org_default",
      displayName: "Independent Reviewer",
      kind: "reviewer",
      status: "idle",
      capabilities: ["code.review"],
      createdAt: server.ctx.clock.nowIso(),
    });
  });

  afterEach(async () => {
    await server.close();
  });

  async function seedRequirement(): Promise<string> {
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: "Changelog Detail",
        prompt: "Build version detail view",
        split_draft: [
          {
            key: "detail",
            code: "CL-10",
            title: "Version detail view",
            description: "Render changelog version details",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Renders title, date, and body"],
            depends_on_keys: [],
            required_capabilities: ["code.modify", "test.run"],
          },
        ],
      },
    });
    const mat = await server.app.inject({
      method: "POST",
      url: `/api/v1/ideas/${idea.json().idea.id}/materialize`,
      payload: {},
    });
    return mat.json().requirements[0].id as string;
  }

  it("blocks self-review, enforces changes_requested against accept, and allows fresh verified version + approval", async () => {
    const reqId = await seedRequirement();
    const digestV1 = `sha256:${"a".repeat(64)}`;
    await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha: "1".repeat(40) },
        manifest_digest: digestV1,
        profile_id: "default",
        state: "passed",
        passed: 10,
        total: 10,
      },
    });

    // Author self-review MUST be rejected!
    const selfReview = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/independent-reviews`,
      payload: {
        author_agent_id: "agent_mock_coder",
        reviewer_agent_id: "agent_mock_coder",
        manifest_digest: digestV1,
        outcome: "approved",
        findings_summary: "Self approval must fail",
      },
    });
    expect(selfReview.statusCode).toBe(409);
    expect(selfReview.json().error.message).toContain("SELF_REVIEW_FORBIDDEN");

    // Non-author reviewer requests changes -> blocks acceptance!
    const reqChanges = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/independent-reviews`,
      payload: {
        author_agent_id: "agent_mock_coder",
        reviewer_agent_id: "agent_independent_reviewer",
        manifest_digest: digestV1,
        outcome: "changes_requested",
        findings_summary: "Missing release date formatting on version detail.",
      },
    });
    expect(reqChanges.statusCode).toBe(201);

    const blockedAccept = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(blockedAccept.statusCode).toBe(409);
    expect(blockedAccept.json().error.message).toContain("INDEPENDENT_REVIEW_CHANGES_REQUESTED");

    // Fresh repaired commit + fresh verification receipt + non-author approval -> accept succeeds!
    const digestV2 = `sha256:${"b".repeat(64)}`;
    await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha: "2".repeat(40) },
        manifest_digest: digestV2,
        profile_id: "default",
        state: "passed",
        passed: 12,
        total: 12,
      },
    });

    // Stale digest review is rejected!
    const staleRev = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/independent-reviews`,
      payload: {
        author_agent_id: "agent_mock_coder",
        reviewer_agent_id: "agent_independent_reviewer",
        manifest_digest: digestV1,
        outcome: "approved",
        findings_summary: "Stale digest",
      },
    });
    expect(staleRev.statusCode).toBe(409);
    expect(staleRev.json().error.message).toContain("STALE_REVIEW_SUBJECT");

    const approved = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/independent-reviews`,
      payload: {
        author_agent_id: "agent_mock_coder",
        reviewer_agent_id: "agent_independent_reviewer",
        manifest_digest: digestV2,
        outcome: "approved",
        findings_summary: "All criteria covered and verified on fresh digest.",
      },
    });
    expect(approved.statusCode).toBe(201);

    const accepted = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().requirement.stage).toBe("ready_to_ship");
  });

  it.each([false, true])("caps auto-repair attempts and escalates exhaustion (unified enqueue=%s)", async (enabled) => {
    server.ctx.schedulerRollout = loadSchedulerRollout({
      ARTOO_SCHEDULER_ROLLOUT: JSON.stringify({
        version: 1,
        workspaces: { org_default: { flags: { unified_enqueue: enabled } } },
      }),
    });
    await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
        scope: { version: 1, max_auto_repairs: 2 },
      },
    });
    const reqId = await seedRequirement();
    await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha: "3".repeat(40) },
        manifest_digest: `sha256:${"c".repeat(64)}`,
        profile_id: "default",
        state: "failed",
        passed: 8,
        total: 10,
        failing_log_excerpt: "2 assertions failed in detail.test.ts",
      },
    });

    const r1 = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/auto-repair`,
      payload: {},
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().repair_attempt.attempt_number).toBe(1);

    const r2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/auto-repair`,
      payload: {},
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().repair_attempt.attempt_number).toBe(2);
    expect(r2.json().repair_task.created_by_type).toBe("system");
    const repairSources = (await server.db.db.select().from(taskEnqueueSources)).filter(
      (source) => source.kind === "requirement-repair",
    );
    expect(repairSources).toHaveLength(enabled ? 2 : 0);
    for (const source of repairSources)
      expect(source).toMatchObject({ sourceKey: reqId, actorUserId: server.ctx.actorUserId });

    // Attempt 3 exceeds max_auto_repairs (2) -> 409 AUTO_REPAIR_BUDGET_EXHAUSTED + escalates to Inbox!
    const r3 = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/auto-repair`,
      payload: {},
    });
    expect(r3.statusCode).toBe(409);
    expect(r3.json().error.message).toContain("AUTO_REPAIR_BUDGET_EXHAUSTED");
    expect(r3.json().error.details.escalated_idea_id).toBeTruthy();

    const inbox = (await server.app.inject({ method: "GET", url: "/api/v1/inbox" })).json();
    expect(inbox.counts.decision_needed).toBeGreaterThanOrEqual(1);
  });
});
