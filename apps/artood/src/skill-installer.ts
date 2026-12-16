import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, opendir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import {
  NativeSkillSchema,
  skillBundleIdentity,
  type SkillBundleV1,
  type SkillInstallOutcome,
  type SkillRuntime,
} from "@artoo/domain";
import { skillInstallCommandSchema, type SkillInstallCommand } from "@artoo/protocol";
import { readNativeSkillMetadata } from "./native-skills.js";

export type NativeSkillInstaller = (command: SkillInstallCommand) => Promise<SkillInstallOutcome>;

async function statExisting(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function ensureDirectory(path: string): Promise<void> {
  const root = parse(path).root;
  let current = root;
  for (const part of path.slice(root.length).split(sep)) {
    current = join(current, part);
    if (!(await statExisting(current))) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    if (!(await lstat(current)).isDirectory()) throw new Error("Skill directory is not a plain directory");
  }
}

async function sameFiles(directory: string, bundle: SkillBundleV1): Promise<boolean> {
  const files = new Map(bundle.files.map((file) => [file.path, file.base64]));
  const folders = new Set<string>();
  for (const path of files.keys()) {
    const parts = path.split("/");
    while (parts.pop() && parts.length) folders.add(parts.join("/"));
  }
  async function inspect(folder: string, prefix: string): Promise<boolean> {
    if (!(await lstat(folder)).isDirectory()) return false;
    for await (const item of await opendir(folder)) {
      const path = prefix + item.name;
      const fullPath = join(folder, item.name);
      if (item.isDirectory() && folders.delete(path)) {
        if (!(await inspect(fullPath, `${path}/`))) return false;
      } else {
        const expected = files.get(path);
        if (!item.isFile() || expected === undefined) return false;
        const stat = await lstat(fullPath);
        if (
          !stat.isFile() ||
          stat.size !== Buffer.byteLength(expected, "base64") ||
          (await readFile(fullPath, "base64")) !== expected
        )
          return false;
        files.delete(path);
      }
    }
    return true;
  }
  return (await inspect(directory, "")) && files.size === 0 && folders.size === 0;
}

export function createNativeSkillInstaller(options: {
  nodeId: string;
  available: (runtime: SkillRuntime) => boolean;
  invalidate: (runtime: SkillRuntime) => void;
  home?: string;
  env?: NodeJS.ProcessEnv;
}): NativeSkillInstaller {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const bases = {
    codex: env.CODEX_HOME || join(home, ".codex"),
    "claude-code": env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
  };
  return async (input) => {
    const parsed = skillInstallCommandSchema.safeParse(input);
    if (!parsed.success) return "invalid_bundle";
    const { payload, deadline_at, id } = parsed.data;
    const { runtime, bundle } = payload;
    if (
      payload.node_id !== options.nodeId ||
      id !== payload.request_id ||
      Date.parse(deadline_at) <= Date.now() ||
      createHash("sha256").update(skillBundleIdentity(bundle)).digest("hex") !== payload.sha256
    )
      return "invalid_bundle";
    if (!options.available(runtime)) return "runtime_unavailable";
    const base = bases[runtime];
    if (!isAbsolute(base) || (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(base))) return "write_failed";
    const root = resolve(base, "skills");
    const target = join(root, bundle.skill_id);
    try {
      await ensureDirectory(root);
      if (await statExisting(target)) {
        if (!(await sameFiles(target, bundle))) return "conflict";
        options.invalidate(runtime);
        return "unchanged";
      }
      const staging = await mkdtemp(join(root, ".artoo-install-"));
      let published = false;
      try {
        for (const file of bundle.files) {
          const path = join(staging, file.path);
          const bytes = Buffer.from(file.base64, "base64");
          if (bytes.toString("base64") !== file.base64) return "invalid_bundle";
          await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
        }
        const path = join(staging, "SKILL.md");
        const metadata = readNativeSkillMetadata(path);
        if (
          metadata.name !== bundle.skill_id ||
          !NativeSkillSchema.safeParse({ ...metadata, id: bundle.skill_id, path, scope: "user" }).success
        )
          return "invalid_bundle";
        if (!(await sameFiles(staging, bundle)) || Date.parse(deadline_at) <= Date.now()) return "write_failed";
        await ensureDirectory(root);
        if (await statExisting(target)) return "conflict";
        await rename(staging, target);
        published = true;
        options.invalidate(runtime);
        return "installed";
      } finally {
        if (!published && dirname(staging) === root) {
          await ensureDirectory(root);
          await rm(staging, { recursive: true, force: true });
        }
      }
    } catch {
      return "write_failed";
    }
  };
}
