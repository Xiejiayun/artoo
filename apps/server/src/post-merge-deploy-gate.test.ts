import { computers, liveDeployments } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("separate post-merge deploy gate and single-trigger execution (PR 17)", () => {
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

  it("keeps live deployments at 0 after merge, rejects pre-merge candidate SHA substitution, and triggers exactly once idempotently", async () => {
    const prCandidateSha = "a".repeat(40);
    const actualMergedSha = "e".repeat(40);
    const digestPre = `sha256:${"1".repeat(64)}`;
    const digestMerged = `sha256:${"2".repeat(64)}`;

    await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
        scope: {
          version: 1,
          allow_auto_merge: false,
          allow_auto_deploy: false,
          deploy_trigger: "post_merge_manual",
          target_environment: "https://changelog.example.com",
          rollback_policy: "auto_last_healthy",
        },
      },
    });

    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: "Post-merge deploy feature",
        prompt: "Ship changelog detail",
        split_draft: [
          {
            key: "pmd",
            code: "PMD-1",
            title: "Detail page",
            description: "Desc",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Passes"],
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
        version_ref: { kind: "git_commit", sha: prCandidateSha },
        manifest_digest: digestPre,
        profile_id: "default",
        state: "passed",
        passed: 15,
        total: 15,
      },
    });
    await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });

    const dlv = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "pmd_pr_1",
        requirement_ids: [reqId],
        head_branch: "artoo/pmd/1",
        candidate_sha: prCandidateSha,
        candidate_manifest_digest: digestPre,
        pr_number: 401,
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
        observed_at: "2026-12-02T03:30:00Z",
      },
    });

    // Confirm merge -> live_deployments MUST still be 0 ("merged, awaiting deploy")!
    const merged = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/confirm-merge`,
      payload: { merge_commit_sha: actualMergedSha, candidate_sha: prCandidateSha },
    });
    expect(merged.statusCode).toBe(200);
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(0);

    // Attempting post-merge gate using the pre-merge candidate SHA is rejected!
    const wrongShaGate = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/post-merge-gate`,
      payload: { merged_commit_sha: prCandidateSha, artifact_digest: digestPre },
    });
    expect(wrongShaGate.statusCode).toBe(409);
    expect(wrongShaGate.json().error.message).toContain("MERGED_COMMIT_MISMATCH");

    // Approve post-merge gate on exact actualMergedSha + freshly verified merged artifact digest!
    const gate = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/post-merge-gate`,
      payload: { merged_commit_sha: actualMergedSha, artifact_digest: digestMerged },
    });
    expect(gate.statusCode).toBe(201);
    const gateId = gate.json().gate.id as string;

    // Trigger post-merge deploy once -> creates exactly 1 explicit_trigger deployment.
    const deploy1 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/trigger-post-merge-deploy`,
      payload: { gate_id: gateId, pipeline_run_id: "deploy_run_55" },
    });
    expect(deploy1.statusCode).toBe(201);
    expect(deploy1.json().deployment).toMatchObject({
      trigger_source: "explicit_trigger",
      deploy_count: 1,
      deployed_commit_sha: actualMergedSha,
      expected_artifact_digest: digestMerged,
    });

    // Replaying exact trigger request does NOT create a second deployment!
    const replay = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/trigger-post-merge-deploy`,
      payload: { gate_id: gateId },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(1);
  });
});
