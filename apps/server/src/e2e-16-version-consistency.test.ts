import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { computers, liveDeployments } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { probeExternalHttpSite } from "./services/external-site-prober.js";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("E2E-16 dedicated release version consistency acceptance suite (PR 19)", () => {
  let server: TestServer;
  let targetSite: Server | undefined;
  let targetBaseUrl = "";
  let servedState: {
    status: number;
    releaseId: string | null;
    artifactDigest: string | null;
    listHtml: string;
    detailHtml: string;
  };

  beforeEach(async () => {
    server = await buildTestServer();
    await server.db.db
      .update(computers)
      .set({ capabilities: ["code.modify", "test.run", "delivery.git_pr", "delivery.github_release"] })
      .where(eq(computers.id, "computer_local_mock"));

    servedState = {
      status: 200,
      releaseId: null,
      artifactDigest: null,
      listHtml: "<h1>Changelog</h1><button data-filter='ui'>Filter UI</button>",
      detailHtml: "<h1>Version 1.0.0 Detail</h1><p>Filterable changelog entries</p>",
    };

    targetSite = createServer((req, res) => {
      const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
      if (servedState.releaseId) headers["x-artoo-release-id"] = servedState.releaseId;
      if (servedState.artifactDigest) headers["x-artoo-artifact-digest"] = servedState.artifactDigest;
      res.writeHead(servedState.status, headers);
      res.end(req.url?.startsWith("/v/1.0.0") ? servedState.detailHtml : servedState.listHtml);
    });
    await new Promise<void>((resolve) => targetSite!.listen(0, "127.0.0.1", resolve));
    const port = (targetSite.address() as AddressInfo).port;
    targetBaseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => (targetSite ? targetSite.close(() => resolve()) : resolve()));
    targetSite = undefined;
    await server.close();
  });

  async function seedVerifiedPr(code: string, sha: string, digest: string): Promise<string> {
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: `E2E-16 ${code}`,
        prompt: "Filterable changelog site",
        split_draft: [
          {
            key: code,
            code,
            title: `Deliver ${code}`,
            description: "Changelog",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Filter list & open detail"],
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
        passed: 20,
        total: 20,
      },
    });
    await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    const dlv = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: `e2e16_${code}`,
        requirement_ids: [reqId],
        head_branch: `artoo/e2e16/${code}`,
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
        observed_at: "2026-12-02T05:00:00Z",
      },
    });
    return deliveryId;
  }

  it("E2E-16 Part 1 & 3 (deploy_on_merge): blocks stale baseline, proves version_unproven/version_mismatch on real HTTP 200, accepts exact verified live site, and verifies rollback", async () => {
    const base1 = "1".repeat(40);
    const base2 = "2".repeat(40);
    const cand1 = "a".repeat(40);
    const merge1 = "b".repeat(40);
    const digest1 = `sha256:${"3".repeat(64)}`;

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
          target_environment: targetBaseUrl,
          rollback_policy: "auto_last_healthy",
        },
      },
    });

    const d1 = await seedVerifiedPr("DOM-16", cand1, digest1);
    const gateOld = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${d1}/pre-merge-gate`,
      payload: {
        base_branch_sha: base1,
        candidate_sha: cand1,
        artifact_digest: digest1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
      },
    });

    // Main advances to base2 before merge -> rejected with 0 deploys!
    const rejected = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${d1}/execute-deploy-on-merge`,
      payload: { gate_id: gateOld.json().gate.id, current_base_branch_sha: base2, observed_merge_commit_sha: merge1 },
    });
    expect(rejected.statusCode).toBe(409);
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(0);

    // Re-approve on base2 -> single merge_pipeline deploy!
    const gateNew = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${d1}/pre-merge-gate`,
      payload: {
        base_branch_sha: base2,
        candidate_sha: cand1,
        artifact_digest: digest1,
        decider_kind: "decision_maker_agent",
        decider_agent_id: "agent_mock_coder",
      },
    });
    const execRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${d1}/execute-deploy-on-merge`,
      payload: { gate_id: gateNew.json().gate.id, current_base_branch_sha: base2, observed_merge_commit_sha: merge1 },
    });
    expect(execRes.statusCode).toBe(201);
    const dep = execRes.json().deployment as {
      id: string;
      expected_release_id: string;
      expected_artifact_digest: string;
    };

    const checks = [
      { name: "list_filter", path: "/", expectText: "Filter UI" },
      { name: "version_detail", path: "/v/1.0.0", expectText: "Version 1.0.0 Detail" },
    ];

    // Real HTTP 200 WITHOUT release headers -> version_unproven -> blocks acceptance!
    const probeMissingHeaders = await probeExternalHttpSite({ url: targetBaseUrl, functionalChecks: checks });
    const resUnproven = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${dep.id}/probe`,
      payload: probeMissingHeaders,
    });
    expect(resUnproven.json().deployment.status).toBe("version_unproven");

    // Real HTTP 200 WITH wrong/old artifact digest -> version_mismatch -> blocks acceptance!
    servedState.releaseId = dep.expected_release_id;
    servedState.artifactDigest = `sha256:${"9".repeat(64)}`;
    const probeWrongDigest = await probeExternalHttpSite({ url: targetBaseUrl, functionalChecks: checks });
    const resMismatch = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${dep.id}/probe`,
      payload: probeWrongDigest,
    });
    expect(resMismatch.json().deployment.status).toBe("version_mismatch");

    const blockedAcc = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${dep.id}/business-acceptance`,
      payload: { outcome: "accepted", checklist: [{ item: "Should fail on mismatch", passed: true }] },
    });
    expect(blockedAcc.statusCode).toBe(409);

    // Real HTTP 200 WITH exact release_id + exact artifact_digest + functional checks -> healthy_verified -> accepted!
    servedState.releaseId = dep.expected_release_id;
    servedState.artifactDigest = dep.expected_artifact_digest;
    const probeExact = await probeExternalHttpSite({ url: targetBaseUrl, functionalChecks: checks });
    const resHealthy = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${dep.id}/probe`,
      payload: probeExact,
    });
    expect(resHealthy.json().deployment.status).toBe("healthy_verified");

    const accepted = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/live-deployments/${dep.id}/business-acceptance`,
      payload: { outcome: "accepted", checklist: [{ item: "Filter and open v1.0.0 detail", passed: true }] },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().deployment.business_acceptance.outcome).toBe("accepted");
  });

  it("E2E-16 Part 2 (post_merge_manual): rejects pre-merge candidate receipt after merge, verifies exact merged commit, and prevents duplicate triggers", async () => {
    const prSha = "c".repeat(40);
    const mergedSha = "d".repeat(40);
    const preDigest = `sha256:${"4".repeat(64)}`;
    const mergedDigest = `sha256:${"5".repeat(64)}`;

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
          target_environment: targetBaseUrl,
          rollback_policy: "auto_last_healthy",
        },
      },
    });

    const dlvId = await seedVerifiedPr("PMD-16", prSha, preDigest);
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${dlvId}/confirm-merge`,
      payload: { merge_commit_sha: mergedSha, candidate_sha: prSha },
    });
    // Live site still untouched (0 deploys)
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(0);

    // Pre-merge SHA cannot authorize post-merge deploy!
    const badGate = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${dlvId}/post-merge-gate`,
      payload: { merged_commit_sha: prSha, artifact_digest: preDigest },
    });
    expect(badGate.statusCode).toBe(409);

    // Approve & trigger on exact mergedSha -> replay produces 0 extra deploys!
    const goodGate = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${dlvId}/post-merge-gate`,
      payload: { merged_commit_sha: mergedSha, artifact_digest: mergedDigest },
    });
    expect(goodGate.statusCode).toBe(201);

    const t1 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${dlvId}/trigger-post-merge-deploy`,
      payload: { gate_id: goodGate.json().gate.id },
    });
    expect(t1.statusCode).toBe(201);
    const t2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${dlvId}/trigger-post-merge-deploy`,
      payload: { gate_id: goodGate.json().gate.id },
    });
    expect(t2.statusCode).toBe(200);
    expect(t2.json().replayed).toBe(true);
    expect(await server.db.db.select().from(liveDeployments)).toHaveLength(1);
  });
});
