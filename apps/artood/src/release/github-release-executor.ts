import { createHash } from "node:crypto";
import type { DeliveryExecutor, FetchLike } from "./delivery-executor.js";

const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ReleaseArtifactInput {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface Sha256SumsResult {
  readonly filename: "SHA256SUMS.txt";
  readonly content: string;
  readonly contentDigest: string;
  readonly entries: ReadonlyArray<{ name: string; sha256: string; size: number }>;
}

/** Generate deterministic SHA256SUMS.txt sorted by filename. */
export function generateSha256Sums(artifacts: readonly ReleaseArtifactInput[]): Sha256SumsResult {
  if (artifacts.length === 0) throw new Error("At least one release artifact is required to build SHA256SUMS.txt");
  const sorted = [...artifacts].sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set<string>();
  const entries: Array<{ name: string; sha256: string; size: number }> = [];
  const lines: string[] = [];
  for (const item of sorted) {
    if (!item.name || item.name.includes("/") || item.name.includes("\\") || item.name === "SHA256SUMS.txt") {
      throw new Error(`Invalid release artifact filename: '${item.name}'`);
    }
    if (seen.has(item.name)) throw new Error(`Duplicate release artifact filename: '${item.name}'`);
    seen.add(item.name);
    const sha256 = createHash("sha256").update(item.bytes).digest("hex");
    entries.push({ name: item.name, sha256, size: item.bytes.length });
    lines.push(`${sha256}  ${item.name}`);
  }
  const content = `${lines.join("\n")}\n`;
  const contentDigest = `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
  return { filename: "SHA256SUMS.txt", content, contentDigest, entries };
}

export interface GithubReleasePublishRequest {
  readonly owner: string;
  readonly repo: string;
  readonly tag: string;
  readonly targetCommitSha: string;
  readonly title: string;
  readonly notes: string;
  readonly artifacts: readonly ReleaseArtifactInput[];
}

export interface GithubReleasePublishReceipt {
  readonly releaseId: number;
  readonly tag: string;
  readonly releaseUrl: string;
  readonly targetCommitSha: string;
  readonly checksums: Sha256SumsResult;
  readonly verifiedAssets: ReadonlyArray<{ name: string; size: number; sha256: string }>;
}

export interface GithubReleaseExecutor extends DeliveryExecutor<"github_release"> {
  publishRelease(req: GithubReleasePublishRequest): Promise<GithubReleasePublishReceipt>;
  markPrereleaseRollback(
    owner: string,
    repo: string,
    releaseId: number,
  ): Promise<{ releaseId: number; prerelease: true; liveEnvironmentChanged: false }>;
}

export function createGithubReleaseExecutor(options: {
  apiBaseUrl?: string;
  tokenProvider: () => string;
  fetchImpl?: FetchLike;
}): GithubReleaseExecutor {
  const apiBase = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const fetchFn: FetchLike =
    options.fetchImpl ??
    ((url, init) =>
      fetch(url, init) as unknown as Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>);

  async function requestJson(
    url: string,
    method: string,
    body?: unknown,
    contentType = "application/json",
  ): Promise<unknown> {
    const token = options.tokenProvider();
    if (!token) throw new Error("GitHub release token is unavailable on this node");
    const response = await fetchFn(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": contentType,
        "x-github-api-version": "2022-11-28",
      },
      ...(body !== undefined
        ? { body: typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body) }
        : {}),
    });
    if (!response.ok) throw new Error(`GitHub Release API ${method} ${url} failed with HTTP ${response.status}`);
    return response.json();
  }

  return {
    kind: "github_release",

    async publishRelease(req: GithubReleasePublishRequest): Promise<GithubReleasePublishReceipt> {
      if (!SAFE_TAG_RE.test(req.tag)) throw new Error(`Invalid immutable release tag: '${req.tag}'`);
      if (!/^[a-f0-9]{40}$/.test(req.targetCommitSha)) throw new Error("targetCommitSha must be a 40-char git SHA");

      const checksums = generateSha256Sums(req.artifacts);
      const created = (await requestJson(
        `${apiBase}/repos/${encodeURIComponent(req.owner)}/${encodeURIComponent(req.repo)}/releases`,
        "POST",
        {
          tag_name: req.tag,
          target_commitish: req.targetCommitSha,
          name: req.title,
          body: req.notes,
          draft: false,
          prerelease: false,
        },
      )) as { id: number; html_url: string; upload_url?: string };

      const uploadBase = (
        created.upload_url ?? `${apiBase}/repos/${req.owner}/${req.repo}/releases/${created.id}/assets`
      ).replace(/\{[^}]*\}$/, "");

      const allUploads: Array<{ name: string; bytes: Buffer; sha256: string }> = [
        ...req.artifacts.map((a) => ({
          name: a.name,
          bytes: a.bytes,
          sha256: createHash("sha256").update(a.bytes).digest("hex"),
        })),
        {
          name: checksums.filename,
          bytes: Buffer.from(checksums.content, "utf8"),
          sha256: checksums.contentDigest.replace(/^sha256:/, ""),
        },
      ];

      const verifiedAssets: Array<{ name: string; size: number; sha256: string }> = [];
      for (const asset of allUploads) {
        const uploaded = (await requestJson(
          `${uploadBase}?name=${encodeURIComponent(asset.name)}`,
          "POST",
          asset.bytes,
          "application/octet-stream",
        )) as { name: string; size: number };
        if (uploaded.size !== asset.bytes.length) {
          throw new Error(
            `ASSET_SIZE_MISMATCH: uploaded '${asset.name}' size ${uploaded.size} != local ${asset.bytes.length}`,
          );
        }
        verifiedAssets.push({ name: asset.name, size: uploaded.size, sha256: asset.sha256 });
      }

      return {
        releaseId: created.id,
        tag: req.tag,
        releaseUrl: created.html_url,
        targetCommitSha: req.targetCommitSha,
        checksums,
        verifiedAssets,
      };
    },

    async markPrereleaseRollback(owner: string, repo: string, releaseId: number) {
      await requestJson(
        `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/${releaseId}`,
        "PATCH",
        { prerelease: true, make_latest: "false" },
      );
      return { releaseId, prerelease: true as const, liveEnvironmentChanged: false as const };
    },
  };
}
