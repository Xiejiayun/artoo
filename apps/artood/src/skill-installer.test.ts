import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillBundleIdentity, type SkillRuntime } from "@artoo/domain";
import type { SkillInstallCommand } from "@artoo/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createNativeSkillSampler } from "./native-skills.js";
import { createNativeSkillInstaller } from "./skill-installer.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(await realpath(tmpdir()), "artoo-install-test-"));
});
afterEach(async () => {
  await rm(home, { force: true, recursive: true });
});

function command(runtime: SkillRuntime = "codex", name = "test"): SkillInstallCommand {
  const id = randomUUID();
  const bundle = {
    version: 1 as const,
    source: "org/repo",
    skill_id: "test",
    directory: "skills/test",
    revision: "a".repeat(40),
    files: [
      {
        path: "SKILL.md",
        base64: Buffer.from(`---\nname: ${name}\ndescription: test skill\n---\nBody`).toString("base64"),
      },
      { path: "references/notes.txt", base64: Buffer.from("example").toString("base64") },
    ],
  };
  return {
    kind: "command",
    type: "skill.install.v1",
    id,
    idempotency_key: "rollout:node",
    deadline_at: new Date(Date.now() + 30000).toISOString(),
    payload: {
      version: 1,
      node_id: "node",
      runtime,
      request_id: id,
      rollout_id: "rollout",
      bundle,
      sha256: createHash("sha256").update(skillBundleIdentity(bundle)).digest("hex"),
    },
  };
}

function local(available = true) {
  const sampler = createNativeSkillSampler({ home, env: {}, workspaceRoots: [] });
  return {
    sampler,
    install: createNativeSkillInstaller({
      home,
      env: {},
      nodeId: "node",
      available: () => available,
      invalidate: sampler.invalidate,
    }),
  };
}

it.each(["codex", "claude-code"] as const)(
  "publishes exact files once and protects local modifications for %s",
  async (runtime) => {
    const { sampler, install } = local();
    expect(sampler(runtime)?.skills).toEqual([]);
    expect(await install(command(runtime))).toBe("installed");
    const skills = sampler(runtime)?.skills;
    expect(skills).toHaveLength(1);
    expect(JSON.stringify(skills)).not.toContain("Body");
    expect(await install(command(runtime))).toBe("unchanged");
    const folder = join(home, runtime === "codex" ? ".codex" : ".claude", "skills", "test");
    const file = join(folder, "references", "notes.txt");
    expect(await readFile(file, "utf8")).toBe("example");
    await writeFile(file, "local changes");
    expect(await install(command(runtime))).toBe("conflict");
    expect(await readFile(file, "utf8")).toBe("local changes");
  },
);

it("rejects stale, mismatched and invalid commands before publication and cleans staging", async () => {
  const { install } = local();
  const request = command();
  expect(await local(false).install(request)).toBe("runtime_unavailable");
  expect(await install({ ...request, id: randomUUID() })).toBe("invalid_bundle");
  expect(await install({ ...request, deadline_at: new Date(0).toISOString() })).toBe("invalid_bundle");
  for (const patch of [{ node_id: "other" }, { sha256: "0".repeat(64) }, { argv: ["test"] }]) {
    expect(await install({ ...request, payload: { ...request.payload, ...patch } })).toBe("invalid_bundle");
  }
  expect(await readdir(home)).toEqual([]);
  expect(await install(command("codex", "wrong-name"))).toBe("invalid_bundle");
  expect(await readdir(join(home, ".codex", "skills"))).toEqual([]);
});

it("does not publish through a redirected local directory", async () => {
  const destination = join(home, "redirect");
  await mkdir(destination);
  await symlink(destination, join(home, ".codex"), process.platform === "win32" ? "junction" : "dir");
  expect(await local().install(command())).toBe("write_failed");
  expect(await readdir(destination)).toEqual([]);
});
