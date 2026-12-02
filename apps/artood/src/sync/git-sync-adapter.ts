import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  MergeOutcomeV1Schema,
  SealedChangeManifestV1Schema,
  StructuredDiffV1Schema,
  type MergeOutcomeV1,
  type SealedChangeManifestV1,
  type StructuredDiffEntryV1,
  type StructuredDiffV1,
  type VersionRefV1,
  type WorkspaceSourceV1,
} from "@artoo/domain";
import type { PreparedIsolatedWorkspace, RunClosureProof, WorkspaceSyncAdapter } from "./workspace-sync-adapter.js";

export type GitRemoteSourceV1 = Extract<WorkspaceSourceV1, { kind: "git_remote" }>;

const ALLOWED_BRANCH_RE = /^artoo\/[A-Za-z0-9._/-]{1,180}$/;

export function assertAllowedArtooBranch(branch: string): string {
  const normalized = branch.replace(/^refs\/heads\//, "");
  if (
    !ALLOWED_BRANCH_RE.test(normalized) ||
    normalized.includes("..") ||
    normalized.endsWith("/") ||
    normalized.endsWith(".lock")
  ) {
    throw new Error(`Push/branch ref '${branch}' rejected: only isolated refs/heads/artoo/* branches are permitted`);
  }
  return normalized;
}

export function computeWorktreeManifestDigest(worktreePath: string): {
  manifestDigest: string;
  filesCount: number;
  totalBytes: number;
} {
  const hash = createHash("sha256");
  let filesCount = 0;
  let totalBytes = 0;

  const entries: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".git") continue;
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to seal symbolic link in isolated worktree: ${relative(worktreePath, full)}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        entries.push(full);
      }
    }
  };
  walk(worktreePath);
  entries.sort((a, b) => relative(worktreePath, a).localeCompare(relative(worktreePath, b)));

  for (const full of entries) {
    const rel = relative(worktreePath, full).split(sep).join("/");
    const bytes = readFileSync(full);
    const fileSha = createHash("sha256").update(bytes).digest("hex");
    hash.update(`${rel}\0${bytes.length}\0${fileSha}\n`);
    filesCount += 1;
    totalBytes += bytes.length;
  }

  return {
    manifestDigest: `sha256:${hash.digest("hex")}`,
    filesCount,
    totalBytes,
  };
}

export interface GitSyncAdapterOptions {
  readonly cacheRoot: string;
  readonly worktreeRoot: string;
  readonly gitExecutable?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  /**
   * Optional node-local protected credential provider invoked ONLY for remote fetch/push.
   * Never persisted to .git/config or passed to model child processes.
   */
  readonly remoteEnvProvider?: (source: GitRemoteSourceV1) => Record<string, string>;
}

function repoCacheKey(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 24);
}

export function createGitSyncAdapter(options: GitSyncAdapterOptions): WorkspaceSyncAdapter<GitRemoteSourceV1> {
  const gitBin = options.gitExecutable ?? "git";
  const authorName = options.authorName ?? "Artoo Node";
  const authorEmail = options.authorEmail ?? "artoo-node@local.invalid";

  mkdirSync(options.cacheRoot, { recursive: true });
  mkdirSync(options.worktreeRoot, { recursive: true });

  const runGit = (
    cwd: string,
    args: string[],
    extraEnv: Record<string, string> = {},
    allowFailure = false,
  ): { status: number; stdout: string; stderr: string } => {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
      ...extraEnv,
    };
    const safeArgs = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=", ...args];
    try {
      const stdout = execFileSync(gitBin, safeArgs, {
        cwd,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      return { status: 0, stdout, stderr: "" };
    } catch (error) {
      const err = error as { status?: number; stdout?: string; stderr?: string; message?: string };
      if (allowFailure) {
        return {
          status: typeof err.status === "number" ? err.status : 1,
          stdout: String(err.stdout ?? ""),
          stderr: String(err.stderr ?? err.message ?? ""),
        };
      }
      throw new Error(`git ${args[0]} failed: ${String(err.stderr || err.message || "unknown error").trim()}`);
    }
  };

  const ensureMirror = (source: GitRemoteSourceV1): string => {
    const mirrorPath = join(options.cacheRoot, `${repoCacheKey(source.url)}.git`);
    const remoteEnv = options.remoteEnvProvider?.(source) ?? {};
    if (!existsSync(mirrorPath)) {
      runGit(options.cacheRoot, ["init", "--bare", mirrorPath]);
      runGit(mirrorPath, ["remote", "add", "origin", source.url]);
    }
    runGit(mirrorPath, ["fetch", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"], remoteEnv);
    return mirrorPath;
  };

  const requireGitCommit = (version: VersionRefV1, label: string): string => {
    if (version.kind !== "git_commit") {
      throw new Error(`GitSyncAdapter requires git_commit VersionRef for ${label}, got '${version.kind}'`);
    }
    return version.sha;
  };

  return {
    kind: "git_remote",

    async prepareIsolatedWorkspace(source, baseVersion, runId, requestedBranch) {
      const baseSha = requireGitCommit(baseVersion, "baseVersion");
      const branchName = assertAllowedArtooBranch(requestedBranch ?? `artoo/run/${runId}`);
      const mirrorPath = ensureMirror(source);
      const worktreePath = join(options.worktreeRoot, `wt-${runId.replace(/[^A-Za-z0-9._-]/g, "_")}`);
      if (existsSync(worktreePath)) {
        runGit(mirrorPath, ["worktree", "remove", "--force", worktreePath], {}, true);
        rmSync(worktreePath, { recursive: true, force: true });
      }
      runGit(mirrorPath, ["worktree", "add", "--detach", worktreePath, baseSha]);
      return { runId, worktreePath, baseVersion, branchName };
    },

    async sealAndPublishChange(source, workspace, closureProof: RunClosureProof): Promise<SealedChangeManifestV1> {
      if (!closureProof.processTreeGone || closureProof.runId !== workspace.runId) {
        throw new Error("Cannot seal workspace without confirmed process-tree closure matching this run");
      }
      const branchName = assertAllowedArtooBranch(workspace.branchName);
      const mirrorPath = ensureMirror(source);
      const remoteEnv = options.remoteEnvProvider?.(source) ?? {};

      // Stage and commit inside isolated worktree onto the allowed artoo/* branch.
      runGit(workspace.worktreePath, ["checkout", "-B", branchName]);
      runGit(workspace.worktreePath, ["add", "-A"]);
      const statusOut = runGit(workspace.worktreePath, ["status", "--porcelain"]).stdout.trim();
      if (statusOut.length > 0) {
        runGit(workspace.worktreePath, ["commit", "-m", `artoo: seal run ${workspace.runId}`]);
      }
      const sha = runGit(workspace.worktreePath, ["rev-parse", "HEAD"]).stdout.trim();
      const treeSha = runGit(workspace.worktreePath, ["rev-parse", "HEAD^{tree}"]).stdout.trim();
      const manifest = computeWorktreeManifestDigest(workspace.worktreePath);

      // Push ONLY to refs/heads/artoo/*; never touch main/master or tags.
      runGit(
        workspace.worktreePath,
        ["push", "--force-with-lease", source.url, `HEAD:refs/heads/${branchName}`],
        remoteEnv,
      );
      // Refresh mirror cache so subsequent local operations see the sealed ref.
      runGit(mirrorPath, ["fetch", "origin", `+refs/heads/${branchName}:refs/remotes/origin/${branchName}`], remoteEnv);

      return SealedChangeManifestV1Schema.parse({
        version: 1,
        run_id: workspace.runId,
        workspace_source: source,
        base_version: workspace.baseVersion,
        sealed_version: {
          kind: "git_commit",
          sha,
          ref: `refs/heads/${branchName}`,
          tree_sha: treeSha,
        },
        manifest_digest: manifest.manifestDigest,
        files_count: manifest.filesCount,
        total_bytes: manifest.totalBytes,
        closure_confirmed: true,
        sealed_at: new Date().toISOString(),
      });
    },

    async fetchAndVerifyVersion(source, version, expectedManifestDigest, runId): Promise<PreparedIsolatedWorkspace> {
      const targetSha = requireGitCommit(version, "targetVersion");
      const mirrorPath = ensureMirror(source);
      const remoteEnv = options.remoteEnvProvider?.(source) ?? {};
      if (version.kind === "git_commit" && version.ref) {
        runGit(mirrorPath, ["fetch", "origin", `+${version.ref}:${version.ref}`], remoteEnv, true);
      }
      const worktreePath = join(options.worktreeRoot, `verify-${runId.replace(/[^A-Za-z0-9._-]/g, "_")}`);
      if (existsSync(worktreePath)) {
        runGit(mirrorPath, ["worktree", "remove", "--force", worktreePath], {}, true);
        rmSync(worktreePath, { recursive: true, force: true });
      }
      runGit(mirrorPath, ["worktree", "add", "--detach", worktreePath, targetSha]);
      const actual = computeWorktreeManifestDigest(worktreePath);
      if (actual.manifestDigest !== expectedManifestDigest) {
        runGit(mirrorPath, ["worktree", "remove", "--force", worktreePath], {}, true);
        rmSync(worktreePath, { recursive: true, force: true });
        throw new Error(
          `MANIFEST_DIGEST_MISMATCH: expected ${expectedManifestDigest} for ${targetSha}, got ${actual.manifestDigest}`,
        );
      }
      return {
        runId,
        worktreePath,
        baseVersion: version,
        branchName: version.kind === "git_commit" && version.ref ? version.ref : `artoo/verify/${runId}`,
      };
    },

    async mergeVersions(source, baseVersion, inputs, integrationBranch): Promise<MergeOutcomeV1> {
      const baseSha = requireGitCommit(baseVersion, "baseVersion");
      if (inputs.length < 2) throw new Error("mergeVersions requires at least two input VersionRefs");
      const branchName = assertAllowedArtooBranch(integrationBranch);
      const mirrorPath = ensureMirror(source);
      const remoteEnv = options.remoteEnvProvider?.(source) ?? {};
      const mergeWorktree = join(options.worktreeRoot, `merge-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
      runGit(mirrorPath, ["worktree", "add", "--detach", mergeWorktree, baseSha]);
      try {
        runGit(mergeWorktree, ["checkout", "-B", branchName]);
        for (const input of inputs) {
          const sha = requireGitCommit(input, "mergeInput");
          const mergeRes = runGit(mergeWorktree, ["merge", "--no-ff", "--no-edit", sha], {}, true);
          if (mergeRes.status !== 0) {
            const conflicts = runGit(mergeWorktree, ["diff", "--name-only", "--diff-filter=U"], {}, true)
              .stdout.split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);
            runGit(mergeWorktree, ["merge", "--abort"], {}, true);
            return MergeOutcomeV1Schema.parse({
              status: "conflict",
              base_version: baseVersion,
              inputs: [...inputs],
              conflict_paths: conflicts.length > 0 ? conflicts : ["<unknown-conflict>"],
              summary: `Merge conflict while integrating ${sha} into ${branchName}`,
            });
          }
        }
        const mergedSha = runGit(mergeWorktree, ["rev-parse", "HEAD"]).stdout.trim();
        const treeSha = runGit(mergeWorktree, ["rev-parse", "HEAD^{tree}"]).stdout.trim();
        const manifest = computeWorktreeManifestDigest(mergeWorktree);
        runGit(mergeWorktree, ["push", "--force-with-lease", source.url, `HEAD:refs/heads/${branchName}`], remoteEnv);
        return MergeOutcomeV1Schema.parse({
          status: "merged",
          merged_version: {
            kind: "git_commit",
            sha: mergedSha,
            ref: `refs/heads/${branchName}`,
            tree_sha: treeSha,
          },
          manifest_digest: manifest.manifestDigest,
          parents: [...inputs],
        });
      } finally {
        runGit(mirrorPath, ["worktree", "remove", "--force", mergeWorktree], {}, true);
        rmSync(mergeWorktree, { recursive: true, force: true });
      }
    },

    async generateDiff(source, baseVersion, targetVersion): Promise<StructuredDiffV1> {
      const baseSha = requireGitCommit(baseVersion, "baseVersion");
      const targetSha = requireGitCommit(targetVersion, "targetVersion");
      const mirrorPath = ensureMirror(source);
      const statusLines = runGit(mirrorPath, ["diff", "--name-status", baseSha, targetSha])
        .stdout.split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const numstatLines = runGit(mirrorPath, ["diff", "--numstat", baseSha, targetSha])
        .stdout.split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const countsByPath = new Map<string, { additions: number; deletions: number }>();
      for (const line of numstatLines) {
        const [addStr, delStr, ...rest] = line.split("\t");
        const filePath = rest.join("\t");
        countsByPath.set(filePath, {
          additions: Number.isFinite(Number(addStr)) ? Number(addStr) : 0,
          deletions: Number.isFinite(Number(delStr)) ? Number(delStr) : 0,
        });
      }
      const files: StructuredDiffEntryV1[] = [];
      for (const line of statusLines.slice(0, 200)) {
        const parts = line.split("\t");
        const code = parts[0] ?? "M";
        const path = parts[parts.length - 1] ?? "";
        if (!path) continue;
        const status: StructuredDiffEntryV1["status"] = code.startsWith("A")
          ? "added"
          : code.startsWith("D")
            ? "deleted"
            : code.startsWith("R")
              ? "renamed"
              : "modified";
        const counts = countsByPath.get(path) ?? { additions: 0, deletions: 0 };
        files.push({ path, status, additions: counts.additions, deletions: counts.deletions });
      }
      return StructuredDiffV1Schema.parse({
        version: 1,
        base_version: baseVersion,
        target_version: targetVersion,
        files,
        truncated: statusLines.length > 200,
      });
    },
  };
}
