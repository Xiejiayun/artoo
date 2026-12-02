import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("Single Source of Truth verification & unified Inbox (PR 12 / E2E-06)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it("projects identical failing verification (39/42) across Inbox, Project Progress, and Requirement detail, and blocks accept with 409", async () => {
    const idea = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: {
        title: "Changelog Verification",
        prompt: "Build changelog filtering",
        split_draft: [
          {
            key: "req2",
            code: "REQ-02",
            title: "Filterable entries",
            description: "Filter by tag and version",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["All 42 tests pass"],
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

    // Cannot accept before any verification exists.
    const acceptEmpty = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(acceptEmpty.statusCode).toBe(409);
    expect(acceptEmpty.json().error.message).toContain("VERIFICATION_NOT_PASSED");

    // Record failing node-owned verification: 39/42.
    const failVer = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha: "a".repeat(40) },
        manifest_digest: `sha256:${"1".repeat(64)}`,
        profile_id: "default",
        state: "failed",
        passed: 39,
        total: 42,
        repair_attempt: 1,
        failing_log_excerpt: "3 assertions failed in tag-filter.spec.ts",
        recorded_by_computer_id: "computer_local_mock",
      },
    });
    expect(failVer.statusCode).toBe(201);

    // Check ALL surfaces read exact same SSOT: 39/42 failed, never 42/42 or passed!
    const inbox = (await server.app.inject({ method: "GET", url: "/api/v1/inbox" })).json();
    expect(inbox.counts.verification_failed).toBe(1);
    const inboxItem = inbox.items.find((i: { entity_id: string }) => i.entity_id === reqId);
    expect(inboxItem.verification).toMatchObject({ state: "failed", passed: 39, total: 42 });

    const progress = (
      await server.app.inject({ method: "GET", url: "/api/v1/projects/proj_artoo/requirements/progress" })
    ).json();
    expect(progress.requirements[0].verification).toMatchObject({ state: "failed", passed: 39, total: 42 });

    const detail = (await server.app.inject({ method: "GET", url: `/api/v1/requirements/${reqId}` })).json();
    expect(detail.requirement.verification).toMatchObject({ state: "failed", passed: 39, total: 42 });

    // Direct API accept MUST be blocked with 409 VERIFICATION_NOT_PASSED.
    const acceptFail = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(acceptFail.statusCode).toBe(409);
    expect(acceptFail.json().error.message).toContain("VERIFICATION_NOT_PASSED");
    expect(acceptFail.json().error.details).toMatchObject({ passed: 39, total: 42, state: "failed" });

    // Record passing verification (42/42) on fresh repaired commit -> all surfaces update atomically and accept succeeds!
    const passVer = await server.app.inject({
      method: "POST",
      url: `/api/v1/requirements/${reqId}/verifications`,
      payload: {
        version_ref: { kind: "git_commit", sha: "b".repeat(40) },
        manifest_digest: `sha256:${"2".repeat(64)}`,
        profile_id: "default",
        state: "passed",
        passed: 42,
        total: 42,
        repair_attempt: 2,
        recorded_by_computer_id: "computer_local_mock",
      },
    });
    expect(passVer.statusCode).toBe(201);

    const inboxAfter = (await server.app.inject({ method: "GET", url: "/api/v1/inbox" })).json();
    expect(inboxAfter.counts.verification_failed).toBe(0);
    expect(inboxAfter.counts.ready_for_acceptance).toBe(1);

    const accepted = await server.app.inject({ method: "POST", url: `/api/v1/requirements/${reqId}/accept` });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().requirement.stage).toBe("ready_to_ship");
  });
});
