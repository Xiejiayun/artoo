import { computers } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("external live-site verification, business acceptance, and authorized rollback (PR 18 / E2E-14)", () => {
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

  async function deployVersion(tag: string, sha: string, mergeSha: string, digest: string) {
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: `Release ${tag}`,
        prompt: "Deliver changelog",
        split_draft: [
          {
            key: tag,
            code: `LIVE-${tag}`,
            title: `Changelog ${tag}`,
            description: "Desc",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Filter and detail work"],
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
        passed: 12,
        total: 12,
      },
    });
    await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    const dlv = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: `live_${tag}`,
        requirement_ids: [reqId],
        head_branch: `artoo/live/${tag}`,
        candidate_sha: sha,
        candidate_manifest_digest: digest,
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
        observed_at: "2026-12-02T04:00:00Z",
      },
    });
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/confirm-merge`,
      payload: { merge_commit_sha: mergeSha, candidate_sha: sha },
    });
    const gate = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/post-merge-gate`,
      payload: { merged_commit_sha: mergeSha, artifact_digest: digest },
    });
    const dep = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/trigger-post-merge-deploy`,
      payload: { gate_id: gate.json().gate.id },
    });
    return dep.json().deployment as {
      id: string;
      expected_release_id: string;
      expected_artifact_digest: string;
    };
  }

  it("distinguishes version_unproven, version_mismatch, healthy_verified, independent business acceptance, and re-probed live rollback", async () => {
    await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/authorization",
      payload: {
        expected_version: 0,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
        scope: {
          version: 1,
          deploy_trigger: "post_merge_manual",
          target_environment: "https://changelog.example.com",
          rollback_policy: "auto_last_healthy",
        },
      },
    });

    // 1. Deploy v1 -> prove missing headers = version_unproven, wrong digest = version_mismatch, exact match = healthy_verified.
    const d1 = await deployVersion("v1", "1".repeat(40), "2".repeat(40), `sha256:${"a".repeat(64)}`);

    const unproven = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d1.id}/probe`,
      payload: {
        observed_url: "https://changelog.example.com",
        http_status: 200,
        observed_release_id: null,
        observed_artifact_digest: null,
        functional_checks: [{ name: "filter_and_detail", passed: true }],
      },
    });
    expect(unproven.json().deployment.status).toBe("version_unproven");

    // Business acceptance MUST be blocked when status is version_unproven!
    const accUnproven = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d1.id}/business-acceptance`,
      payload: { outcome: "accepted", checklist: [{ item: "Filter changelog", passed: true }] },
    });
    expect(accUnproven.statusCode).toBe(409);
    expect(accUnproven.json().error.message).toContain("LIVE_VERSION_NOT_VERIFIED");

    // Wrong digest on HTTP 200 -> version_mismatch!
    const mismatch = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d1.id}/probe`,
      payload: {
        observed_url: "https://changelog.example.com",
        http_status: 200,
        observed_release_id: d1.expected_release_id,
        observed_artifact_digest: `sha256:${"f".repeat(64)}`,
        functional_checks: [{ name: "filter_and_detail", passed: true }],
      },
    });
    expect(mismatch.json().deployment.status).toBe("version_mismatch");

    // Exact release_id + exact artifact_digest + passing functional checks -> healthy_verified -> business acceptance unlocked!
    const healthy = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d1.id}/probe`,
      payload: {
        observed_url: "https://changelog.example.com",
        http_status: 200,
        observed_release_id: d1.expected_release_id,
        observed_artifact_digest: d1.expected_artifact_digest,
        functional_checks: [
          { name: "filter_changelog_entries", passed: true },
          { name: "open_version_detail", passed: true },
        ],
      },
    });
    expect(healthy.json().deployment.status).toBe("healthy_verified");

    const accepted = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d1.id}/business-acceptance`,
      payload: {
        outcome: "accepted",
        notes: "Verified live filtering and detail navigation",
        checklist: [{ item: "Filter by tag and open v1 detail", passed: true }],
      },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().deployment.business_acceptance.outcome).toBe("accepted");

    // 2. Deploy v2 -> external probe fails -> rollback requires confirming v1 is actually restored!
    const d2 = await deployVersion("v2", "3".repeat(40), "4".repeat(40), `sha256:${"b".repeat(64)}`);
    const failedV2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d2.id}/probe`,
      payload: {
        observed_url: "https://changelog.example.com",
        http_status: 503,
        observed_release_id: d2.expected_release_id,
        observed_artifact_digest: d2.expected_artifact_digest,
        functional_checks: [{ name: "filter_changelog_entries", passed: false, detail: "503 Service Unavailable" }],
      },
    });
    expect(failedV2.json().deployment.status).toBe("failed");

    // Rollback with failing re-probe MUST fail closed and retain fault!
    const badRollback = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d2.id}/rollback`,
      payload: {
        automatic: true,
        reason: "v2 health check failed",
        reprobe: {
          observed_url: "https://changelog.example.com",
          http_status: 200,
          observed_release_id: d2.expected_release_id, // Still serving broken v2!
          observed_artifact_digest: d2.expected_artifact_digest,
          functional_checks: [{ name: "filter_changelog_entries", passed: true }],
        },
      },
    });
    expect(badRollback.statusCode).toBe(409);
    expect(badRollback.json().error.message).toContain("ROLLBACK_REPROBE_FAILED");

    // Rollback with external re-probe proving v1 is restored -> succeeds!
    const goodRollback = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d2.id}/rollback`,
      payload: {
        automatic: true,
        reason: "v2 health check failed; restored v1",
        reprobe: {
          observed_url: "https://changelog.example.com",
          http_status: 200,
          observed_release_id: d1.expected_release_id,
          observed_artifact_digest: d1.expected_artifact_digest,
          functional_checks: [{ name: "filter_changelog_entries", passed: true }],
        },
      },
    });
    expect(goodRollback.statusCode).toBe(200);
    expect(goodRollback.json().recovery_verified).toBe(true);
    expect(goodRollback.json().failed_deployment.status).toBe("rolled_back");
    expect(goodRollback.json().restored_deployment.id).toBe(d1.id);

    // Rolled-back v2 CANNOT be business-accepted as delivered!
    const acceptRolledBack = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${d2.id}/business-acceptance`,
      payload: { outcome: "accepted", checklist: [{ item: "Should fail", passed: true }] },
    });
    expect(acceptRolledBack.statusCode).toBe(409);
  });
});
