import { describe, expect, it } from "vitest";
import { createGitPrExecutor } from "./git-pr-executor.js";

describe("createGitPrExecutor (PR 14)", () => {
  it("opens PR idempotently, reports CI check runs, confirms remote merge SHA, and withdraws unmerged PRs", async () => {
    const prs = new Map<
      number,
      {
        number: number;
        html_url: string;
        head: string;
        state: string;
        merged: boolean;
        merge_commit_sha: string | null;
        labels: string[];
      }
    >();
    let nextNum = 42;

    const executor = createGitPrExecutor({
      tokenProvider: () => "ghp_controlled_fixture_token",
      fetchImpl: async (url, init) => {
        const method = init?.method ?? "GET";
        if (url.includes("/pulls?state=open")) {
          const openList = [...prs.values()].filter((p) => p.state === "open");
          return { ok: true, status: 200, json: async () => openList };
        }
        if (method === "POST" && url.endsWith("/pulls")) {
          const body = JSON.parse(String(init?.body)) as { head: string };
          const num = nextNum++;
          const pr = {
            number: num,
            html_url: `https://github.com/org/changelog/pull/${num}`,
            head: body.head,
            state: "open",
            merged: false,
            merge_commit_sha: null,
            labels: [],
          };
          prs.set(num, pr);
          return { ok: true, status: 201, json: async () => pr };
        }
        const prMatch = url.match(/\/pulls\/(\d+)$/);
        if (prMatch) {
          const num = Number(prMatch[1]);
          const pr = prs.get(num)!;
          if (method === "PATCH") {
            const body = JSON.parse(String(init?.body)) as { state?: string };
            if (body.state) pr.state = body.state;
          }
          return { ok: true, status: 200, json: async () => pr };
        }
        if (url.includes("/check-runs")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              check_runs: [
                { name: "typecheck", status: "completed", conclusion: "success" },
                { name: "e2e", status: "completed", conclusion: "success" },
              ],
            }),
          };
        }
        if (url.includes("/labels")) {
          return { ok: true, status: 200, json: async () => [{ name: "artoo:rolled-back" }] };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    const sha = "a".repeat(40);
    const req = {
      owner: "org",
      repo: "changelog",
      headBranch: "artoo/req-1/integration",
      baseBranch: "main",
      title: "Deliver changelog filters",
      body: "Verified delivery",
      candidateVersion: { kind: "git_commit" as const, sha },
      manifestDigest: `sha256:${"b".repeat(64)}`,
    };

    // First call creates PR #42; retry updates PR #42 without creating a duplicate!
    const first = await executor.openOrUpdatePr(req);
    expect(first.created).toBe(true);
    expect(first.prNumber).toBe(42);
    const second = await executor.openOrUpdatePr(req);
    expect(second.created).toBe(false);
    expect(second.prNumber).toBe(42);
    expect(prs.size).toBe(1);

    // CI check runs summary
    const ci = await executor.checkCiStatus("org", "changelog", sha);
    expect(ci).toMatchObject({ state: "passing", passed: 2, failed: 0, pending: 0 });

    // Unmerged observation reports merged: false
    expect(await executor.observeMergeStatus("org", "changelog", 42)).toMatchObject({
      merged: false,
      mergeCommitSha: null,
    });

    // Withdraw unmerged PR closes & labels it
    expect(await executor.withdrawUnmergedPr("org", "changelog", 42)).toEqual({ closed: true, labeled: true });
    expect(prs.get(42)?.state).toBe("closed");

    // Non-artoo head branch is rejected fail-closed
    await expect(executor.openOrUpdatePr({ ...req, headBranch: "main" })).rejects.toThrow(/artoo\/\*/);
  });
});
