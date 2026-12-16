import { expect, it } from "vitest";
import {
  CreateSkillRolloutSchema,
  SKILL_MAX_FILE_BYTES,
  SkillBundleV1Schema,
  SkillRefSchema,
  skillBundleIdentity,
} from "./skill-hub.js";

const manifest = { path: "SKILL.md", base64: "ZA==" };
const bundle = {
  version: 1 as const,
  source: "owner/repo",
  revision: "a".repeat(40),
  directory: "skills/test",
  skill_id: "test",
  files: [manifest],
};

it("keeps identity stable across JSONB key reordering, binding ref, revision and exact file bytes", () => {
  expect(SkillBundleV1Schema.parse(bundle)).toEqual(bundle);
  expect(skillBundleIdentity({ ...bundle, files: [{ base64: "ZA==", path: "SKILL.md" }] })).toBe(
    skillBundleIdentity(bundle),
  );
  for (const patch of [
    { source: "new/repo" },
    { revision: "f".repeat(40) },
    { files: [{ ...manifest, base64: "ZQ==" }] },
  ]) {
    expect(skillBundleIdentity({ ...bundle, ...patch })).not.toBe(skillBundleIdentity(bundle));
  }
});

it("rejects ambiguous paths, oversized files and unsupported public references", () => {
  for (const path of [
    "../file",
    "/file",
    "C:\\file",
    "a/./b",
    "a//b",
    ".git/config",
    "x/Nul.txt",
    "LPT2",
    "refs/file.",
    "skill.MD",
    "child/SKILL.md",
    "SKILL.md/a",
    "a:b",
    "a\\b",
  ]) {
    expect(SkillBundleV1Schema.safeParse({ ...bundle, files: [manifest, { ...manifest, path }] }).success, path).toBe(
      false,
    );
  }
  const big = Buffer.alloc(SKILL_MAX_FILE_BYTES).toString("base64");
  expect(
    SkillBundleV1Schema.safeParse({
      ...bundle,
      files: [manifest, { path: "a", base64: big }, { path: "b", base64: big }],
    }).success,
  ).toBe(false);
  expect(SkillBundleV1Schema.safeParse({ ...bundle, files: [{ ...manifest, base64: `${big}AAAA` }] }).success).toBe(
    false,
  );
  for (const source of ["https://github.com/a/b", "../repo", "org//repo", "a/b?x"]) {
    expect(SkillRefSchema.safeParse({ source, skill_id: "test" }).success).toBe(false);
  }
});

it("requires reviewed, explicit, distinct targets; never accepts file bytes or arbitrary destinations", () => {
  const request = { version: 1, reviewed: true, sha256: "b".repeat(64), runtime: "codex", computer_ids: ["a"] };
  expect(CreateSkillRolloutSchema.parse(request)).toEqual(request);
  for (const extra of [
    { reviewed: false },
    { computer_ids: ["a", "a"] },
    { computer_ids: [] },
    { all: true },
    { bundle },
    { path: "target" },
  ]) {
    expect(CreateSkillRolloutSchema.safeParse({ ...request, ...extra }).success).toBe(false);
  }
});
