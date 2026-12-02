import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";

describe("project workspace sources and version handoffs (PR 09)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it("accepts git_remote workspace source and fails closed for local_folder / vcs_plugin", async () => {
    const unsupportedLocal = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/workspace-source",
      payload: { version: 1, kind: "local_folder", root_path: "/srv/app", sync_mode: "single_node" },
    });
    expect(unsupportedLocal.statusCode).toBe(400);
    expect(unsupportedLocal.json().error.message).toContain("UNSUPPORTED_WORKSPACE_SOURCE");

    const unsupportedSvn = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/workspace-source",
      payload: { version: 1, kind: "vcs_plugin", vcs: "svn", endpoint: "https://svn.example.com/repo" },
    });
    expect(unsupportedSvn.statusCode).toBe(400);
    expect(unsupportedSvn.json().error.message).toContain("UNSUPPORTED_WORKSPACE_SOURCE");

    const ok = await server.app.inject({
      method: "PUT",
      url: "/api/v1/projects/proj_artoo/workspace-source",
      payload: {
        version: 1,
        kind: "git_remote",
        url: "https://github.com/org/changelog.git",
        default_branch: "main",
        provider: "github",
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().workspace_source.kind).toBe("git_remote");
  });

  it("persists sealed version handoffs and rejects digest mismatches", async () => {
    const digest = `sha256:${"e".repeat(64)}`;
    const created = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/handoffs",
      payload: {
        computer_id: "computer_local_mock",
        manifest: {
          version: 1,
          run_id: "run_handoff_1",
          workspace_source: {
            version: 1,
            kind: "git_remote",
            url: "https://github.com/org/changelog.git",
            default_branch: "main",
            provider: "github",
          },
          base_version: { kind: "git_commit", sha: "a".repeat(40) },
          sealed_version: { kind: "git_commit", sha: "b".repeat(40), ref: "refs/heads/artoo/req-1/t-1" },
          manifest_digest: digest,
          files_count: 5,
          total_bytes: 2048,
          closure_confirmed: true,
          sealed_at: "2026-12-02T01:00:00.000Z",
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const handoffId = created.json().handoff.id as string;

    const okVerify = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/handoffs/${handoffId}/verify`,
      payload: { observed_manifest_digest: digest },
    });
    expect(okVerify.statusCode).toBe(200);
    expect(okVerify.json().verified).toBe(true);

    const badVerify = await server.app.inject({
      method: "POST",
      url: `/api/v1/projects/proj_artoo/handoffs/${handoffId}/verify`,
      payload: { observed_manifest_digest: `sha256:${"f".repeat(64)}` },
    });
    expect(badVerify.statusCode).toBe(409);
    expect(badVerify.json().error.message).toContain("MANIFEST_DIGEST_MISMATCH");
  });
});
