import { describe, expect, it } from "vitest";
import { createGithubReleaseExecutor, generateSha256Sums } from "./github-release-executor.js";

describe("createGithubReleaseExecutor & SHA256SUMS (PR 15)", () => {
  it("generates deterministic SHA256SUMS, verifies uploaded asset byte lengths, and marks prerelease rollback", async () => {
    const sums = generateSha256Sums([
      { name: "app.js", bytes: Buffer.from("console.log('changelog');") },
      { name: "index.html", bytes: Buffer.from("<h1>Changelog</h1>") },
    ]);
    expect(sums.entries.map((e) => e.name)).toEqual(["app.js", "index.html"]);
    expect(sums.content).toContain("  app.js\n");
    expect(sums.content).toContain("  index.html\n");

    const uploadedAssets: Array<{ name: string; size: number }> = [];
    let releasePatched = false;
    const executor = createGithubReleaseExecutor({
      tokenProvider: () => "ghp_fixture_release_token",
      fetchImpl: async (url, init) => {
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/releases")) {
          return {
            ok: true,
            status: 201,
            json: async () => ({
              id: 777,
              html_url: "https://github.com/org/changelog/releases/tag/v1.0.0",
              upload_url: "https://uploads.github.com/repos/org/changelog/releases/777/assets{?name,label}",
            }),
          };
        }
        if (method === "POST" && url.includes("/assets?name=")) {
          const name = decodeURIComponent(new URL(url).searchParams.get("name") ?? "");
          const size =
            init?.body instanceof Uint8Array ? init.body.byteLength : Buffer.byteLength(String(init?.body ?? ""));
          uploadedAssets.push({ name, size });
          return { ok: true, status: 201, json: async () => ({ name, size }) };
        }
        if (method === "PATCH" && url.endsWith("/releases/777")) {
          releasePatched = true;
          return { ok: true, status: 200, json: async () => ({ id: 777, prerelease: true }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    const receipt = await executor.publishRelease({
      owner: "org",
      repo: "changelog",
      tag: "v1.0.0",
      targetCommitSha: "d".repeat(40),
      title: "Release v1.0.0",
      notes: "Includes CL-01, CL-02",
      artifacts: [
        { name: "index.html", bytes: Buffer.from("<h1>Changelog</h1>") },
        { name: "app.js", bytes: Buffer.from("console.log('changelog');") },
      ],
    });
    expect(receipt.releaseId).toBe(777);
    expect(receipt.verifiedAssets.map((a) => a.name)).toContain("SHA256SUMS.txt");
    expect(uploadedAssets).toHaveLength(3);

    const rolled = await executor.markPrereleaseRollback("org", "changelog", 777);
    expect(rolled).toEqual({ releaseId: 777, prerelease: true, liveEnvironmentChanged: false });
    expect(releasePatched).toBe(true);
  });
});
