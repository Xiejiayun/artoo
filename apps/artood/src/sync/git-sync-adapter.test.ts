import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertAllowedArtooBranch, createGitSyncAdapter, type GitRemoteSourceV1 } from "./git-sync-adapter.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  }).trim();
}

function initBareRemoteWithSeedCommit(): { remoteUrl: string; baseSha: string } {
  const root = tempDir("artoo-git-remote-");
  const bare = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(bare);
  mkdirSync(seed);
  git(bare, ["init", "--bare", "--initial-branch=main"]);
  git(seed, ["init", "--initial-branch=main"]);
  writeFileSync(join(seed, "README.md"), "# Changelog Site\n", "utf8");
  writeFileSync(join(seed, "entries.json"), '[{"version":"1.0.0"}]\n', "utf8");
  git(seed, ["add", "-A"]);
  git(seed, ["commit", "-m", "initial commit"]);
  git(seed, ["remote", "add", "origin", bare]);
  git(seed, ["push", "-u", "origin", "main"]);
  const baseSha = git(seed, ["rev-parse", "HEAD"]);
  return { remoteUrl: bare, baseSha };
}

describe("GitSyncAdapter cross-machine handoff, digest verification, and merge conflicts (PR 09)", () => {
  it("enforces refs/heads/artoo/* branch allowlist and rejects main/master/traversal", () => {
    expect(assertAllowedArtooBranch("artoo/req-01/task-1")).toBe("artoo/req-01/task-1");
    expect(assertAllowedArtooBranch("refs/heads/artoo/req-01/integration")).toBe("artoo/req-01/integration");
    for (const bad of ["main", "master", "refs/heads/main", "artoo/../main", "artoo/bad.lock", "feature/foo"]) {
      expect(() => assertAllowedArtooBranch(bad)).toThrow(/artoo\/\*/);
    }
  });

  it("transfers exact sealed bytes from Node A to Node B, rejects tampered digest, merges parallel work, and captures conflicts", async () => {
    const { remoteUrl, baseSha } = initBareRemoteWithSeedCommit();
    const source: GitRemoteSourceV1 = {
      version: 1,
      kind: "git_remote",
      url: remoteUrl,
      default_branch: "main",
      provider: "github",
    };
    const baseVersion = { kind: "git_commit" as const, sha: baseSha };

    const nodeARoot = tempDir("artoo-node-a-");
    const nodeBRoot = tempDir("artoo-node-b-");
    const nodeA = createGitSyncAdapter({
      cacheRoot: join(nodeARoot, "cache"),
      worktreeRoot: join(nodeARoot, "wt"),
    });
    const nodeB = createGitSyncAdapter({
      cacheRoot: join(nodeBRoot, "cache"),
      worktreeRoot: join(nodeBRoot, "wt"),
    });

    // Node A writes feature 1 (list filter) in isolated worktree and seals after closure.
    const wtA = await nodeA.prepareIsolatedWorkspace(source, baseVersion, "run_a1", "artoo/req-1/t-1");
    writeFileSync(join(wtA.worktreePath, "filter.ts"), "export const filterByTag = (tag: string) => tag;\n", "utf8");
    const sealedA = await nodeA.sealAndPublishChange(source, wtA, {
      runId: "run_a1",
      closedAt: new Date().toISOString(),
      processTreeGone: true,
    });
    expect(sealedA.sealed_version.kind).toBe("git_commit");
    expect(sealedA.closure_confirmed).toBe(true);

    // Node B fetches exact VersionRef + manifest_digest -> succeeds with identical bytes!
    const fetchedB = await nodeB.fetchAndVerifyVersion(
      source,
      sealedA.sealed_version,
      sealedA.manifest_digest,
      "review_b1",
    );
    expect(readFileSync(join(fetchedB.worktreePath, "filter.ts"), "utf8")).toBe(
      "export const filterByTag = (tag: string) => tag;\n",
    );

    // Node B rejects mismatched manifest_digest fail-closed!
    await expect(
      nodeB.fetchAndVerifyVersion(source, sealedA.sealed_version, `sha256:${"0".repeat(64)}`, "review_b_bad"),
    ).rejects.toThrow(/MANIFEST_DIGEST_MISMATCH/);

    // Node B writes independent feature 2 (detail view) in parallel from same baseVersion.
    const wtB = await nodeB.prepareIsolatedWorkspace(source, baseVersion, "run_b1", "artoo/req-2/t-2");
    writeFileSync(join(wtB.worktreePath, "detail.ts"), "export const renderDetail = (v: string) => v;\n", "utf8");
    const sealedB = await nodeB.sealAndPublishChange(source, wtB, {
      runId: "run_b1",
      closedAt: new Date().toISOString(),
      processTreeGone: true,
    });

    // Clean merge of Node A + Node B into integration branch succeeds and produces structured diff.
    const merged = await nodeB.mergeVersions(
      source,
      baseVersion,
      [sealedA.sealed_version, sealedB.sealed_version],
      "artoo/req-int/integration",
    );
    expect(merged.status).toBe("merged");
    if (merged.status === "merged") {
      const diff = await nodeB.generateDiff(source, baseVersion, merged.merged_version);
      expect(diff.files.map((f) => f.path).sort()).toEqual(["detail.ts", "filter.ts"]);
    }

    // Conflicting parallel edits to README.md produce structured conflict outcome without dirtying repo.
    const wtC1 = await nodeA.prepareIsolatedWorkspace(source, baseVersion, "run_c1", "artoo/conflict/c1");
    writeFileSync(join(wtC1.worktreePath, "README.md"), "# Node A Heading\n", "utf8");
    const sealedC1 = await nodeA.sealAndPublishChange(source, wtC1, {
      runId: "run_c1",
      closedAt: new Date().toISOString(),
      processTreeGone: true,
    });

    const wtC2 = await nodeB.prepareIsolatedWorkspace(source, baseVersion, "run_c2", "artoo/conflict/c2");
    writeFileSync(join(wtC2.worktreePath, "README.md"), "# Node B Heading\n", "utf8");
    const sealedC2 = await nodeB.sealAndPublishChange(source, wtC2, {
      runId: "run_c2",
      closedAt: new Date().toISOString(),
      processTreeGone: true,
    });

    const conflict = await nodeA.mergeVersions(
      source,
      baseVersion,
      [sealedC1.sealed_version, sealedC2.sealed_version],
      "artoo/conflict/integration",
    );
    expect(conflict.status).toBe("conflict");
    if (conflict.status === "conflict") {
      expect(conflict.conflict_paths).toContain("README.md");
    }
  });
});
