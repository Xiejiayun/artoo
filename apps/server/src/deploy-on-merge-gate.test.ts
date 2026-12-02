import { computers, liveDeployments } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("deploy-on-merge pre-merge release gate (PR 16)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
    await server.db.db
      .update(computers)
      .set({ capabilities: ["code.modify", "test.run", "delivery.git_pr"] })
      .where(eq(computers.id, "computer_local_mock"));
  });

  afterEach(async () => {
    await server.close();
  });

  async function seedOpenPr(sha: string, digest: string): Promise<string> {
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: "Changelog Deploy-on-Merge",
        prompt: "Ship changelog",
        split_draft: [
          {
            key: "dom",
            code: "DOM-1",
            title: "Filterable changelog",
            description: "Desc",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Works"],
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
    const reqId = mat.json().requirements[0].id as string;
    await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha },
        manifest_digest: digest,
        profile_id: "default",
        state: "passed",
        passed: 10,
        total: 10,
      },
    });
    await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    const dlv = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: `dom_${sha.slice(0, 8)}`,
        requirement_ids: [reqId],
        head_branch: "artoo/dom/integration",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
        pr_number: 301,
      },
    });
    const deliveryId = dlv.json().delivery.id as string;
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/sync-ci`,
      payload: {
        state: "passing",
        passed: 2,
        failed: 0,
        pending: 0,
        checks: [{ name: "ci", status: "completed", conclusion: "success" }],
        observed_at: "2026-12-02T03:00:00Z",
      },
    });
    return deliveryId;
  }

  it("blocks unconfigured deploy triggers, rejects stale pre-merge gates when main moves (0 deploys), and records exactly 1 deploy on fresh re-approval", async () => {
    const baseSha1 = "1".repeat(40);
    const baseSha2 = "2".repeat(40);
    const candidateSha = "a".repeat(40);
    const mergeSha = "f".repeat(40);
    const digest = `sha256:${"b".repeat(64)}`;
    const deliveryId = await seedOpenPr(candidateSha, digest);

    // 1. Unconfigured deploy trigger fails closed.
    const unconf = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/pre-merge-gate`,
      payload: { base_branch_sha: baseSha1, candidate_sha: candidateSha, artifact_digest: digest },
    });
    expect(unconf.statusCode).toBe(409);
    expect(unconf.json().error.message).toContain("DEPLOY_TRIGGER_UNCONFIGURED");

    // 2. Configure delegated_team + deploy_on_merge.
    await server.app.inject({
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
        },
      },
    });

    // 3. Decision-maker approves pre-merge gate on baseSha1.
    const gate1 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/pre-merge-gate`,
      payload: {
        base_branch_sha: baseSha1,
        candidate_sha: candidateSha,
        artifact_digest: digest,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
      },
    });
    expect(gate1.statusCode).toBe(201);
    const gate1Id = gate1.json().gate.id as string;

    // 4. Before merge, main advances to baseSha2 -> stale gate rejected with 409 and 0 deployments!
    const moved = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/execute-deploy-on-merge`,
      payload: {
        gate_id: gate1Id,
        current_base_branch_sha: baseSha2,
        observed_merge_commit_sha: mergeSha,
      },
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error.message).toContain("BASE_BRANCH_MOVED_REVERIFY_REQUIRED");
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(0);

    // 5. Re-approve on baseSha2 -> merge succeeds with exactly 1 merge_pipeline deploy and idempotent replay!
    const gate2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/pre-merge-gate`,
      payload: {
        base_branch_sha: baseSha2,
        candidate_sha: candidateSha,
        artifact_digest: digest,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
      },
    });
    expect(gate2.statusCode).toBe(201);
    const gate2Id = gate2.json().gate.id as string;

    const merged = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/execute-deploy-on-merge`,
      payload: {
        gate_id: gate2Id,
        current_base_branch_sha: baseSha2,
        observed_merge_commit_sha: mergeSha,
        pipeline_run_id: "gh_run_9001",
      },
    });
    expect(merged.statusCode).toBe(201);
    expect(merged.json().deployment.deploy_count).toBe(1);
    expect(merged.json().secondary_deploy_triggered).toBe(false);

    // Replay returns 200 without creating a second deploy!
    const replay = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/execute-deploy-on-merge`,
      payload: {
        gate_id: gate2Id,
        current_base_branch_sha: baseSha2,
        observed_merge_commit_sha: mergeSha,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(1);
  });
});
