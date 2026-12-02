import { CiCheckSummaryV1Schema, type CiCheckSummaryV1 } from "@artoo/domain";
import { assertAllowedArtooBranch } from "../sync/git-sync-adapter.js";
import type {
  FetchLike,
  GitPrExecutor,
  GitPrMergeObservation,
  GitPrOpenReceipt,
  GitPrOpenRequest,
} from "./delivery-executor.js";

export interface GitPrExecutorOptions {
  readonly apiBaseUrl?: string;
  /** Protected node-local token getter; never serialized or exposed to model children. */
  readonly tokenProvider: () => string;
  readonly fetchImpl?: FetchLike;
}

/**
 * Node-owned GitHub Pull Request delivery executor (PR 14):
 * - Allows only refs/heads/artoo/* head branches.
 * - Opens or updates PRs idempotently (checks open PRs for headBranch first so retries never duplicate PRs).
 * - Reports real GitHub Check Runs status and verifies actual remote merge_commit_sha before reporting merged.
 * - Withdraws unmerged PRs with label 'artoo:rolled-back' without altering any live deployment.
 */
export function createGitPrExecutor(options: GitPrExecutorOptions): GitPrExecutor {
  const apiBase = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const fetchFn: FetchLike =
    options.fetchImpl ??
    ((url, init) =>
      fetch(url, init) as unknown as Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>);

  async function requestJson(path: string, method: string, body?: unknown): Promise<unknown> {
    const token = options.tokenProvider();
    if (!token) throw new Error("GitHub delivery token is unavailable on this node");
    const response = await fetchFn(`${apiBase}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      throw new Error(`GitHub API ${method} ${path} failed with HTTP ${response.status}`);
    }
    return response.json();
  }

  return {
    kind: "git_pr",

    async openOrUpdatePr(req: GitPrOpenRequest): Promise<GitPrOpenReceipt> {
      const head = assertAllowedArtooBranch(req.headBranch);
      const existing = (await requestJson(
        `/repos/${encodeURIComponent(req.owner)}/${encodeURIComponent(req.repo)}/pulls?state=open&head=${encodeURIComponent(`${req.owner}:${head}`)}&base=${encodeURIComponent(req.baseBranch)}`,
        "GET",
      )) as Array<{ number: number; html_url: string; head?: { sha?: string } }>;

      if (Array.isArray(existing) && existing.length > 0) {
        const current = existing[0]!;
        const updated = (await requestJson(
          `/repos/${encodeURIComponent(req.owner)}/${encodeURIComponent(req.repo)}/pulls/${current.number}`,
          "PATCH",
          { title: req.title, body: req.body },
        )) as { number: number; html_url: string; head?: { sha?: string } };
        return {
          prNumber: updated.number,
          prUrl: updated.html_url,
          created: false,
          headSha: updated.head?.sha ?? (req.candidateVersion.kind === "git_commit" ? req.candidateVersion.sha : ""),
        };
      }

      const created = (await requestJson(
        `/repos/${encodeURIComponent(req.owner)}/${encodeURIComponent(req.repo)}/pulls`,
        "POST",
        {
          title: req.title,
          head,
          base: req.baseBranch,
          body: req.body,
        },
      )) as { number: number; html_url: string; head?: { sha?: string } };

      return {
        prNumber: created.number,
        prUrl: created.html_url,
        created: true,
        headSha: created.head?.sha ?? (req.candidateVersion.kind === "git_commit" ? req.candidateVersion.sha : ""),
      };
    },

    async checkCiStatus(owner: string, repo: string, commitSha: string): Promise<CiCheckSummaryV1> {
      const data = (await requestJson(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(commitSha)}/check-runs`,
        "GET",
      )) as { check_runs?: Array<{ name: string; status: string; conclusion: string | null }> };

      const runs = Array.isArray(data.check_runs) ? data.check_runs : [];
      let passed = 0;
      let failed = 0;
      let pending = 0;
      const checks = runs.map((r) => {
        const status: "queued" | "in_progress" | "completed" =
          r.status === "completed" ? "completed" : r.status === "in_progress" ? "in_progress" : "queued";
        if (status !== "completed") {
          pending += 1;
        } else if (r.conclusion === "success" || r.conclusion === "neutral" || r.conclusion === "skipped") {
          passed += 1;
        } else {
          failed += 1;
        }
        return { name: r.name, status, conclusion: r.conclusion ?? null };
      });
      const state: "pending" | "passing" | "failing" =
        failed > 0 ? "failing" : pending > 0 || checks.length === 0 ? "pending" : "passing";
      return CiCheckSummaryV1Schema.parse({
        state,
        passed,
        failed,
        pending,
        checks,
        observed_at: new Date().toISOString(),
      });
    },

    async observeMergeStatus(owner: string, repo: string, prNumber: number): Promise<GitPrMergeObservation> {
      const pr = (await requestJson(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`,
        "GET",
      )) as { merged?: boolean; merge_commit_sha?: string | null; state?: string };
      return {
        merged: Boolean(pr.merged && pr.merge_commit_sha),
        mergeCommitSha: pr.merged && pr.merge_commit_sha ? pr.merge_commit_sha : null,
        state: pr.state === "closed" ? "closed" : "open",
      };
    },

    async withdrawUnmergedPr(
      owner: string,
      repo: string,
      prNumber: number,
    ): Promise<{ closed: boolean; labeled: boolean }> {
      const status = await this.observeMergeStatus(owner, repo, prNumber);
      if (status.merged) {
        throw new Error(`Cannot withdraw PR #${prNumber}: already merged at ${status.mergeCommitSha}`);
      }
      await requestJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}`, "PATCH", {
        state: "closed",
      });
      await requestJson(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${prNumber}/labels`,
        "POST",
        { labels: ["artoo:rolled-back"] },
      );
      return { closed: true, labeled: true };
    },
  };
}
