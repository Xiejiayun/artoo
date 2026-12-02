import { describe, expect, it } from "vitest";
import {
  isSupportedWorkspaceSourceV1,
  MergeOutcomeV1Schema,
  SealedChangeManifestV1Schema,
  VersionRefV1Schema,
  WorkspaceSourceV1Schema,
} from "./workspace-source.js";

describe("workspace-source domain contracts (PR 08)", () => {
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);
  const digest = `sha256:${"c".repeat(64)}`;

  it("supports git_remote and marks local_folder / vcs_plugin as unsupported in v1", () => {
    const git = WorkspaceSourceV1Schema.parse({
      version: 1,
      kind: "git_remote",
      url: "https://github.com/org/changelog.git",
      default_branch: "main",
      provider: "github",
    });
    expect(isSupportedWorkspaceSourceV1(git)).toBe(true);

    const local = WorkspaceSourceV1Schema.parse({
      version: 1,
      kind: "local_folder",
      root_path: "/srv/local",
      sync_mode: "single_node",
    });
    expect(isSupportedWorkspaceSourceV1(local)).toBe(false);

    const svn = WorkspaceSourceV1Schema.parse({
      version: 1,
      kind: "vcs_plugin",
      vcs: "svn",
      endpoint: "https://svn.example.com/repo",
    });
    expect(isSupportedWorkspaceSourceV1(svn)).toBe(false);
  });

  it("validates immutable VersionRefV1, SealedChangeManifestV1, and MergeOutcomeV1", () => {
    const base = VersionRefV1Schema.parse({ kind: "git_commit", sha: shaA });
    const sealed = VersionRefV1Schema.parse({ kind: "git_commit", sha: shaB, ref: "refs/heads/artoo/req-1/t-1" });
    const manifest = SealedChangeManifestV1Schema.parse({
      version: 1,
      run_id: "run_1",
      workspace_source: { version: 1, kind: "git_remote", url: "https://github.com/org/repo.git" },
      base_version: base,
      sealed_version: sealed,
      manifest_digest: digest,
      files_count: 12,
      total_bytes: 4096,
      closure_confirmed: true,
      sealed_at: "2026-12-02T00:00:00.000Z",
    });
    expect(manifest.closure_confirmed).toBe(true);

    expect(
      MergeOutcomeV1Schema.parse({
        status: "conflict",
        base_version: base,
        inputs: [base, sealed],
        conflict_paths: ["src/changelog.ts"],
        summary: "Both branches modified src/changelog.ts",
      }).status,
    ).toBe("conflict");
  });
});
