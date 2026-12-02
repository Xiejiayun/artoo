import { computers } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("git_pr delivery executor, node permission gate, and honest repository states (PR 14 / E2E-10)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  async function seedAcceptedRequirement(code: string): Promise<{ reqId: string; sha: string; digest: string }> {
    const sha = "a".repeat(40);
    const digest = `sha256:${"b".repeat(64)}`;
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: `Idea ${code}`,
        prompt: "Deliver feature",
        split_draft: [
          {
            key: code,
            code,
            title: `Feature ${code}`,
            description: "Desc",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Passes tests"],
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
    const acc = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(acc.statusCode).toBe(200);
    return { reqId, sha, digest };
  }

  it("blocks when no authorized delivery node is online, advances pr_open -> merged honestly, and supports unmerged PR withdrawal", async () => {
    const { reqId: req1, sha, digest } = await seedAcceptedRequirement("CL-01");
    const { reqId: req2 } = await seedAcceptedRequirement("CL-02");

    // 1. Default computer lacks delivery.git_pr capability -> blocked with 409 NO_AUTHORIZED_DELIVERY_NODE.
    const noPerm = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "pr_batch_1",
        requirement_ids: [req1],
        head_branch: "artoo/cl-01/integration",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
      },
    });
    expect(noPerm.statusCode).toBe(409);
    expect(noPerm.json().error.message).toContain("NO_AUTHORIZED_DELIVERY_NODE");

    // 2. Grant delivery.git_pr capability on the online node -> opens PR cleanly in pr_open state (NOT merged/released!).
    await server.db.db
      .update(computers)
      .set({ capabilities: ["code.modify", "test.run", "delivery.git_pr"] })
      .where(eq(computers.id, "computer_local_mock"));

    const opened = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "pr_batch_1",
        requirement_ids: [req1],
        head_branch: "artoo/cl-01/integration",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
        pr_number: 101,
        pr_url: "https://github.com/org/changelog/pull/101",
      },
    });
    expect(opened.statusCode).toBe(201);
    const deliveryId = opened.json().delivery.id as string;
    expect(opened.json().delivery.state).toBe("pr_open");

    // Idempotent retry returns the same delivery batch without duplicating PRs.
    const retry = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "pr_batch_1",
        requirement_ids: [req1],
        head_branch: "artoo/cl-01/integration",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
      },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().replayed).toBe(true);
    expect(retry.json().delivery.id).toBe(deliveryId);

    // Confirming merge before CI passes is blocked!
    const mergeBeforeCi = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/confirm-merge`,
      payload: { merge_commit_sha: "c".repeat(40), candidate_sha: sha },
    });
    expect(mergeBeforeCi.statusCode).toBe(409);
    expect(mergeBeforeCi.json().error.message).toContain("CI_NOT_PASSING");

    // Sync passing CI -> confirm merge advances honestly to merged!
    await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/sync-ci`,
      payload: {
        state: "passing",
        passed: 2,
        failed: 0,
        pending: 0,
        checks: [{ name: "ci", status: "completed", conclusion: "success" }],
        observed_at: "2026-12-02T02:00:00Z",
      },
    });
    const merged = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${deliveryId}/confirm-merge`,
      payload: { merge_commit_sha: "c".repeat(40), candidate_sha: sha },
    });
    expect(merged.statusCode).toBe(200);
    expect(merged.json().delivery).toMatchObject({ state: "merged", merge_commit_sha: "c".repeat(40) });

    // 3. Separate unmerged PR withdrawal returns requirement back to ready_to_ship with live_environment_changed=false.
    const pr2 = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/deliveries",
      payload: {
        executor_kind: "git_pr",
        idempotency_key: "pr_batch_2",
        requirement_ids: [req2],
        head_branch: "artoo/cl-02/integration",
        candidate_sha: sha,
        candidate_manifest_digest: digest,
        pr_number: 102,
      },
    });
    const d2Id = pr2.json().delivery.id as string;
    const withdrawn = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/deliveries/${d2Id}/rollback`,
    });
    expect(withdrawn.statusCode).toBe(200);
    expect(withdrawn.json().delivery.state).toBe("withdrawn");
    expect(withdrawn.json().live_environment_changed).toBe(false);

    const req2Detail = (await server.app.inject({ method: "GET", url: `/api/v1/requirements/${req2}` })).json();
    expect(req2Detail.requirement.stage).toBe("ready_to_ship");
  });
});
