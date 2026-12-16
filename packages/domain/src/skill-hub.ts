import { z } from "zod";

export const SkillRuntimeSchema = z.enum(["codex", "claude-code"]);
export type SkillRuntime = z.infer<typeof SkillRuntimeSchema>;
export const SKILL_MAX_FILES = 192;
export const SKILL_MAX_FILE_BYTES = 512 * 1024;
export const SKILL_MAX_BYTES = 1024 * 1024;
export const SkillDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const SkillSourceSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/);
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
export const OnlineSkillIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((name) => !reserved.test(name));
export const SkillRefSchema = z.object({ source: SkillSourceSchema, skill_id: OnlineSkillIdSchema }).strict();
export type SkillRef = z.infer<typeof SkillRefSchema>;
export const SkillSearchSchema = z
  .object({
    q: z
      .string()
      .trim()
      .min(2)
      .max(100)
      .regex(/^[^\p{Cc}]+$/u),
  })
  .strict();
export interface SkillSearchHit extends SkillRef {
  name: string;
  installs: number;
}

export const SkillFilePathSchema = z
  .string()
  .min(1)
  .max(220)
  .refine((path) => {
    const parts = path.split("/");
    return (
      parts.length <= 10 &&
      parts.every(
        (part) => /^[a-zA-Z0-9_-][a-zA-Z0-9._+ ()-]{0,99}$/.test(part) && !/[. ]$/.test(part) && !reserved.test(part),
      )
    );
  });

export const SkillBundleV1Schema = SkillRefSchema.extend({
  version: z.literal(1),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  directory: z
    .string()
    .max(384)
    .regex(/^(?:[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*)?$/)
    .refine((directory) => !directory.split("/").some((part) => part === "." || part === "..")),
  files: z
    .array(
      z
        .object({
          path: SkillFilePathSchema,
          base64: z
            .string()
            .max(Math.ceil(SKILL_MAX_FILE_BYTES / 3) * 4)
            .regex(/^[A-Za-z0-9+/]*={0,2}$/),
        })
        .strict(),
    )
    .min(1)
    .max(SKILL_MAX_FILES),
})
  .strict()
  .superRefine((bundle, context) => {
    const paths = new Set<string>();
    let total = 0;
    for (const file of bundle.files) {
      const path = file.path.toLowerCase();
      const bytes = (file.base64.length * 3) / 4 - (file.base64.endsWith("==") ? 2 : file.base64.endsWith("=") ? 1 : 0);
      total += bytes;
      if (
        file.base64.length % 4 ||
        bytes > SKILL_MAX_FILE_BYTES ||
        paths.has(path) ||
        path.endsWith("/skill.md") ||
        (path === "skill.md" && file.path !== "SKILL.md")
      ) {
        context.addIssue({ code: "custom", message: "Invalid or conflicting skill file" });
      }
      paths.add(path);
    }
    if (
      !paths.has("skill.md") ||
      total > SKILL_MAX_BYTES ||
      [...paths].some((path) =>
        path.split("/").some((_, index, parts) => index > 0 && paths.has(parts.slice(0, index).join("/"))),
      )
    ) {
      context.addIssue({ code: "custom", message: "Invalid skill bundle" });
    }
  });
export type SkillBundleV1 = z.infer<typeof SkillBundleV1Schema>;

export function skillBundleIdentity(bundle: SkillBundleV1): string {
  return JSON.stringify([
    bundle.version,
    bundle.source,
    bundle.skill_id,
    bundle.revision,
    bundle.directory,
    bundle.files.map((file) => [file.path, file.base64]),
  ]);
}

export interface SkillPreview extends SkillRef {
  version: 1;
  revision: string;
  directory: string;
  sha256: string;
  description: string;
  manifest: string;
  files: { path: string; bytes: number }[];
}

export const CreateSkillRolloutSchema = z
  .object({
    version: z.literal(1),
    sha256: SkillDigestSchema,
    runtime: SkillRuntimeSchema,
    computer_ids: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(256)
      .refine((ids) => new Set(ids).size === ids.length),
    reviewed: z.literal(true),
  })
  .strict();
export type CreateSkillRollout = z.infer<typeof CreateSkillRolloutSchema>;
export const SkillInstallOutcomeSchema = z.enum([
  "installed",
  "unchanged",
  "conflict",
  "not_enabled",
  "runtime_unavailable",
  "invalid_bundle",
  "write_failed",
]);
export type SkillInstallOutcome = z.infer<typeof SkillInstallOutcomeSchema>;
export type SkillTargetStatus =
  | SkillInstallOutcome
  | "queued"
  | "installing"
  | "expired"
  | "cancelled"
  | "not_authorized"
  | "unconfirmed";
export interface SkillMachine {
  computer_id: string;
  name: string;
  state: "ready" | "offline" | "disabled" | "not_paired" | "not_enabled" | "unsupported";
  runtimes: SkillRuntime[];
}
export interface SkillRollout extends SkillRef {
  id: string;
  revision: string;
  sha256: string;
  runtime: SkillRuntime;
  requested_by: string;
  created_at: string;
  expires_at: string;
  targets: { computer_id: string; name: string; status: SkillTargetStatus; updated_at: string }[];
}
