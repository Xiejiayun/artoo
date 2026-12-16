import { SkillBundleV1Schema, SkillDigestSchema, SkillInstallOutcomeSchema, SkillRuntimeSchema } from "@artoo/domain";
import { z } from "zod";

const installation = z
  .object({
    version: z.literal(1),
    node_id: z.string().min(1).max(128),
    rollout_id: z.string().min(1).max(128),
    request_id: z.string().uuid(),
    sha256: SkillDigestSchema,
    runtime: SkillRuntimeSchema,
  })
  .strict();

export const skillInstallCommandSchema = z
  .object({
    kind: z.literal("command"),
    type: z.literal("skill.install.v1"),
    id: z.string().uuid(),
    idempotency_key: z.string().min(1).max(256),
    deadline_at: z.string().datetime(),
    payload: installation.extend({ bundle: SkillBundleV1Schema }).strict(),
  })
  .strict();
export type SkillInstallCommand = z.infer<typeof skillInstallCommandSchema>;

export const skillInstallResultSchema = installation
  .extend({
    kind: z.literal("skill.install.result.v1"),
    outcome: SkillInstallOutcomeSchema,
  })
  .strict();
export type SkillInstallResult = z.infer<typeof skillInstallResultSchema>;
