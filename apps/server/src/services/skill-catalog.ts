import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { crc32 } from "node:zlib";
import { parseDocument } from "yaml";
import { fromBufferPromise, type Entry, type ZipFile } from "yauzl";
import {
  SKILL_MAX_BYTES,
  SKILL_MAX_FILES,
  SKILL_MAX_FILE_BYTES,
  SkillBundleV1Schema,
  SkillFilePathSchema,
  SkillRefSchema,
  skillBundleIdentity,
  type SkillBundleV1,
  type SkillPreview,
  type SkillRef,
  type SkillSearchHit,
} from "@artoo/domain";
import { AppError } from "../errors.js";

const archiveLimit = 20 * 1024 * 1024;
const previewLifetime = 10 * 60_000;
const invalidArchive = () =>
  AppError.validation("This repository does not contain a supported, unambiguous skill bundle.");
const unavailable = (service: string) =>
  new AppError("internal_error", `${service} is unavailable or returned an invalid response. Try again later.`, 502);

async function download(url: URL, limit: number, timeout: number): Promise<Buffer> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error", credentials: "omit" });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      if (response.status === 429)
        throw AppError.rateLimited(`${url.host} is rate limiting requests. Try again later.`);
      if (response.status === 404) throw AppError.notFound("The public skill repository is no longer available.");
      if (response.ok) throw AppError.validation("The skill repository exceeds the download limit.");
      throw unavailable(url.host);
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw AppError.validation("The skill repository exceeds the download limit.");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable(url.host);
  }
}

export async function searchOnlineSkills(query: string): Promise<SkillSearchHit[]> {
  const url = new URL("https://skills.sh/api/search");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "24");
  const bytes = await download(url, 256 * 1024, 10_000);
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw unavailable(url.host);
  }
  if (!data || typeof data !== "object" || !("skills" in data) || !Array.isArray(data.skills))
    throw unavailable(url.host);
  const hits = new Map<string, SkillSearchHit>();
  for (const entry of data.skills.slice(0, 24)) {
    const parsed = SkillRefSchema.safeParse({ source: entry?.source, skill_id: entry?.skillId });
    if (
      !parsed.success ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      entry.name.length > 128 ||
      !Number.isSafeInteger(entry.installs) ||
      entry.installs < 0
    )
      continue;
    hits.set(`${parsed.data.source}/${parsed.data.skill_id}`, {
      ...parsed.data,
      name: entry.name,
      installs: entry.installs,
    });
  }
  if (data.skills.length && !hits.size) throw unavailable(url.host);
  return [...hits.values()];
}

async function readEntry(archive: ZipFile, entry: Entry): Promise<Buffer> {
  const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
  if ((mode !== 0 && mode !== 0o100000) || entry.isEncrypted() || entry.uncompressedSize > SKILL_MAX_FILE_BYTES)
    throw invalidArchive();
  const bytes = await buffer(await archive.openReadStreamPromise(entry));
  if (bytes.length !== entry.uncompressedSize || crc32(bytes) !== entry.crc32) throw invalidArchive();
  return bytes;
}

async function locate(archive: ZipFile, entries: Entry[], skillId: string) {
  const manifests = entries.filter((entry) => entry.fileName.endsWith("/SKILL.md"));
  const exact = manifests.filter((entry) => entry.fileName.endsWith(`/${skillId}/SKILL.md`));
  const candidates = exact.length ? exact : manifests;
  if (candidates.length > 128) throw invalidArchive();
  let metadata: { prefix: string; description: string; manifest: string } | undefined;
  let scanned = 0;
  for (const entry of candidates) {
    scanned += entry.uncompressedSize;
    if (scanned > 4 * SKILL_MAX_BYTES) throw invalidArchive();
    const bytes = await readEntry(archive, entry);
    const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
      bytes
        .subarray(0, 32768)
        .toString("utf8")
        .replace(/^\uFEFF/, ""),
    )?.[1];
    if (!header) continue;
    const doc = parseDocument(header, { uniqueKeys: true });
    if (doc.errors.length) continue;
    const value = doc.toJS({ maxAliasCount: 0 }) as Record<string, unknown> | null;
    if (value?.name !== skillId) continue;
    if (
      metadata ||
      typeof value.description !== "string" ||
      !value.description.trim() ||
      value.description.length > 2048
    )
      throw invalidArchive();
    metadata = {
      prefix: entry.fileName.slice(0, -"SKILL.md".length),
      description: value.description,
      manifest: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  }
  if (!metadata) throw invalidArchive();
  return metadata;
}

export async function inspectSkillArchive(
  ref: SkillRef,
  bytes: Buffer,
): Promise<{ preview: SkillPreview; bundle: SkillBundleV1 }> {
  const archive = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true });
  try {
    if (archive.entryCount > 20_000 || !/^[0-9a-f]{40}$/.test(archive.comment)) throw invalidArchive();
    const entries: Entry[] = [];
    for await (const entry of archive.eachEntry()) {
      if (!entry.fileName.endsWith("/")) entries.push(entry);
    }
    const { prefix, description, manifest } = await locate(archive, entries, ref.skill_id);
    const selected = entries
      .filter((entry) => entry.fileName.startsWith(prefix))
      .sort((left, right) => (left.fileName < right.fileName ? -1 : 1));
    if (
      selected.length > SKILL_MAX_FILES ||
      selected.reduce((total, entry) => total + entry.uncompressedSize, 0) > SKILL_MAX_BYTES
    ) {
      throw AppError.validation(`This skill exceeds ${SKILL_MAX_FILES} files or 1 MiB. No files were installed.`);
    }
    const files = [];
    for (const entry of selected) {
      const path = SkillFilePathSchema.parse(entry.fileName.slice(prefix.length));
      files.push({ path, base64: (await readEntry(archive, entry)).toString("base64") });
    }
    const directory = prefix.split("/").slice(1, -1).join("/");
    const bundle = SkillBundleV1Schema.parse({ ...ref, version: 1, revision: archive.comment, directory, files });
    const sha256 = createHash("sha256").update(skillBundleIdentity(bundle)).digest("hex");
    return {
      bundle,
      preview: {
        ...ref,
        version: 1,
        revision: bundle.revision,
        directory,
        sha256,
        description,
        manifest,
        files: files.map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.base64, "base64") })),
      },
    };
  } finally {
    archive.close();
  }
}

export function createSkillCatalog() {
  const reviewed = new Map<string, { bundle: SkillBundleV1; expires: number }>();
  let downloads = 0;
  return {
    async preview(actor: string, ref: SkillRef): Promise<SkillPreview> {
      if (downloads >= 3) throw AppError.rateLimited("Skill previews are busy. Please retry shortly.");
      downloads++;
      try {
        const url = new URL(`https://codeload.github.com/${SkillRefSchema.parse(ref).source}/zip/HEAD`);
        const bytes = await download(url, archiveLimit, 45_000);
        const { preview, bundle } = await inspectSkillArchive(ref, bytes);
        for (const [key, entry] of reviewed) if (entry.expires <= Date.now()) reviewed.delete(key);
        if (reviewed.size >= 24) reviewed.delete(reviewed.keys().next().value!);
        reviewed.set(`${actor}:${preview.sha256}`, { bundle, expires: Date.now() + previewLifetime });
        return preview;
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw invalidArchive();
      } finally {
        downloads--;
      }
    },
    bundle(actor: string, sha256: string): SkillBundleV1 {
      const entry = reviewed.get(`${actor}:${sha256}`);
      if (!entry || entry.expires <= Date.now())
        throw AppError.conflict("Preview expired. Review the current version again before installing.");
      return entry.bundle;
    },
  };
}
