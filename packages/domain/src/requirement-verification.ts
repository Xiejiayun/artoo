import { z } from "zod";
import { ProjectRequirementV1Schema } from "./ideas.js";
import { VersionRefV1Schema } from "./workspace-source.js";

export const RequirementVerificationStateSchema = z.enum(["pending", "passed", "failed"]);
export type RequirementVerificationState = z.infer<typeof RequirementVerificationStateSchema>;

export const RequirementVerificationV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    project_id: z.string().min(1),
    requirement_id: z.string().min(1),
    version_ref: VersionRefV1Schema,
    manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    profile_id: z.string().min(1).max(128),
    state: RequirementVerificationStateSchema,
    passed: z.number().int().min(0),
    total: z.number().int().min(0),
    repair_attempt: z.number().int().min(0),
    failing_log_excerpt: z.string().max(8000).nullable(),
    recorded_by_computer_id: z.string().nullable(),
    verified_at: z.string(),
    created_at: z.string(),
  })
  .strict();
export type RequirementVerificationV1 = z.infer<typeof RequirementVerificationV1Schema>;

export const RequirementWithVerificationV1Schema = ProjectRequirementV1Schema.extend({
  verification: RequirementVerificationV1Schema.nullable(),
});
export type RequirementWithVerificationV1 = z.infer<typeof RequirementWithVerificationV1Schema>;

export const InboxItemKindSchema = z.enum([
  "decision_needed",
  "verification_failed",
  "ready_for_acceptance",
  "blocker_open",
]);
export type InboxItemKind = z.infer<typeof InboxItemKindSchema>;

export const InboxItemV1Schema = z
  .object({
    id: z.string().min(1),
    kind: InboxItemKindSchema,
    urgency: z.number().int().min(1).max(4),
    project_id: z.string().min(1),
    project_name: z.string().min(1),
    title: z.string().min(1),
    reason: z.string().min(1),
    affected_code: z.string().nullable(),
    entity_id: z.string().min(1),
    verification: RequirementVerificationV1Schema.nullable(),
    created_at: z.string(),
  })
  .strict();
export type InboxItemV1 = z.infer<typeof InboxItemV1Schema>;

export const InboxResponseV1Schema = z
  .object({
    version: z.literal(1),
    items: z.array(InboxItemV1Schema),
    counts: z.object({
      decision_needed: z.number().int().min(0),
      verification_failed: z.number().int().min(0),
      ready_for_acceptance: z.number().int().min(0),
      blocker_open: z.number().int().min(0),
    }),
  })
  .strict();
export type InboxResponseV1 = z.infer<typeof InboxResponseV1Schema>;
