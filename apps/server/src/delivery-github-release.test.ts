import { computers } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  verifySignedDeliveryAuditBundle,
  type SignedDeliveryAuditBundleV1,
} from "./services/delivery-release-service.js";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("GitHub Release publication and ed25519-v1 offline-verifiable audit bundle (PR 15 / E2E-11)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
    await server.db.db
      .update(computers)
      .set({ capabilities: ["code.modify", "test.run", "delivery.git_pr", "delivery.github_release"] })
      .where(eq(computers.id, "computer_local_mock"));
  });

  afterEach(async () => {
    await server.close();
  });

  it("publishes an immutable release with SHA256SUMS after merge and exports a tamper-evident ed25519-v1 audit bundle", async () => {
    const sha = "a".repeat(40);
    const mergeSha = "d".repeat(40);
    const digest = `sha256:${"b".repeat(64)}`;
    const checksumsDigest = `sha256:${"e".repeat(64)}`;

    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: "Release v1.0.0",
        prompt: "Package verified changelog features",
        split_draft: [
          {
            key: "r1",
            code: "CL-01",
            title: "Filterable list",
            description: "List view",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Filters work"],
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
        passed: 25,
        total: 25,
      },
    });
    await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });

    const opened = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "rel_v1",
        requirement_ids: [reqId],
        head_branch: "artoo/rel/v1",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
        pr_number: 201,
      },
    });
    const deliveryId = opened.json().delivery.id as string;

    // Cannot publish release before PR is merged!
    const earlyRelease = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/publish-release`,
      payload: {
        release_tag: "v1.0.0",
        release_url: "https://github.com/org/changelog/releases/tag/v1.0.0",
        checksums_sha256: checksumsDigest,
      },
    });
    expect(earlyRelease.statusCode).toBe(409);
    expect(earlyRelease.json().error.message).toContain("RELEASE_REQUIRES_MERGED_COMMIT");

    // Pass CI + confirm merge -> publish GitHub Release!
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/sync-ci`,
      payload: {
        state: "passing",
        passed: 1,
        failed: 0,
        pending: 0,
        checks: [{ name: "ci", status: "completed", conclusion: "success" }],
        observed_at: "2026-12-02T02:10:00Z",
      },
    });
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/confirm-merge`,
      payload: { merge_commit_sha: mergeSha, candidate_sha: sha },
    });

    const rel = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/publish-release`,
      payload: {
        release_tag: "v1.0.0",
        release_url: "https://github.com/org/changelog/releases/tag/v1.0.0",
        checksums_sha256: checksumsDigest,
      },
    });
    expect(rel.statusCode).toBe(200);
    expect(rel.json().release).toMatchObject({
      state: "released",
      release_tag: "v1.0.0",
      checksums_sha256: checksumsDigest,
      merge_commit_sha: mergeSha,
    });

    // Export ed25519-v1 audit bundle and verify offline!
    const auditRes = await server.app.inject({
      method: "GET",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/audit-bundle`,
    });
    expect(auditRes.statusCode).toBe(200);
    const signed = auditRes.json() as SignedDeliveryAuditBundleV1;
    expect(signed.signature.algorithm).toBe("ed25519-v1");
    expect(signed.bundle.merge_commit_sha).toBe(mergeSha);
    expect(signed.bundle.requirements[0]).toMatchObject({ code: "CL-01", stage: "released", passed: 25, total: 25 });
    expect(verifySignedDeliveryAuditBundle(signed)).toBe(true);

    // Tampering with even one field invalidates the offline signature!
    const tampered: SignedDeliveryAuditBundleV1 = {
      ...signed,
      bundle: { ...signed.bundle, release_tag: "v1.0.1-tampered" },
    };
    expect(verifySignedDeliveryAuditBundle(tampered)).toBe(false);
  });
});
