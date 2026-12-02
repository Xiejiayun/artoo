import { z } from "zod";

export const ProjectAuthorizationModeSchema = z.enum(["key_checkpoints", "delegated_team"]);
export type ProjectAuthorizationMode = z.infer<typeof ProjectAuthorizationModeSchema>;

export const ProjectAuthorizationStatusSchema = z.enum(["active", "revoked"]);
export type ProjectAuthorizationStatus = z.infer<typeof ProjectAuthorizationStatusSchema>;

export const DeployTriggerModeSchema = z.enum(["unconfigured", "deploy_on_merge", "post_merge_manual"]);
export type DeployTriggerMode = z.infer<typeof DeployTriggerModeSchema>;

export const RollbackPolicySchema = z.enum(["manual_only", "auto_last_healthy"]);
export type RollbackPolicy = z.infer<typeof RollbackPolicySchema>;

export const ProjectAuthorizationScopeV1Schema = z
  .object({
    version: z.literal(1).default(1),
    allowed_agent_ids: z.array(z.string().min(1).max(128)).max(64).default([]),
    allow_auto_merge: z.boolean().default(false),
    allow_auto_deploy: z.boolean().default(false),
    deploy_trigger: DeployTriggerModeSchema.default("unconfigured"),
    target_environment: z.string().min(1).max(256).nullable().default(null),
    rollback_policy: RollbackPolicySchema.default("manual_only"),
    max_concurrent_runs: z.number().int().min(1).max(16).default(1),
    max_auto_repairs: z.number().int().min(0).max(10).default(3),
    max_elapsed_ms: z
      .number()
      .int()
      .min(60_000)
      .max(24 * 60 * 60 * 1000)
      .default(8 * 60 * 60 * 1000),
    ai_data_sharing_policy_version: z.string().min(1).max(128).nullable().default(null),
  })
  .strict();
export type ProjectAuthorizationScopeV1 = z.infer<typeof ProjectAuthorizationScopeV1Schema>;

export const ProjectAuthorizationV1Schema = z
  .object({
    project_id: z.string().min(1),
    organization_id: z.string().min(1),
    version: z.number().int().min(0),
    mode: ProjectAuthorizationModeSchema,
    status: ProjectAuthorizationStatusSchema,
    decision_maker_agent_id: z.string().min(1).nullable(),
    authorized_by_user_id: z.string().min(1).nullable(),
    scope: ProjectAuthorizationScopeV1Schema,
    revoked_at: z.string().nullable(),
    revoked_by_user_id: z.string().nullable(),
    created_at: z.string().nullable(),
    updated_at: z.string().nullable(),
  })
  .strict();
export type ProjectAuthorizationV1 = z.infer<typeof ProjectAuthorizationV1Schema>;

export const UpdateProjectAuthorizationRequestSchema = z
  .object({
    expected_version: z.number().int().min(0),
    mode: ProjectAuthorizationModeSchema,
    decision_maker_agent_id: z.string().min(1).max(128).nullable(),
    scope: ProjectAuthorizationScopeV1Schema.optional(),
  })
  .strict();
export type UpdateProjectAuthorizationRequest = z.infer<typeof UpdateProjectAuthorizationRequestSchema>;

export const ProjectDecisionSubjectKindSchema = z.enum([
  "disagreement",
  "plan_split",
  "auto_repair",
  "release_gate",
  "escalation",
]);
export type ProjectDecisionSubjectKind = z.infer<typeof ProjectDecisionSubjectKindSchema>;

export const ProjectDecisionOutcomeSchema = z.enum(["approved", "rejected", "resolved", "escalated"]);
export type ProjectDecisionOutcome = z.infer<typeof ProjectDecisionOutcomeSchema>;

export const ProjectDecisionDeciderKindSchema = z.enum(["user", "decision_maker_agent"]);
export type ProjectDecisionDeciderKind = z.infer<typeof ProjectDecisionDeciderKindSchema>;

export const ProjectDecisionV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    project_id: z.string().min(1),
    authorization_version: z.number().int().min(0),
    authorized_by_user_id: z.string().min(1),
    decider_kind: ProjectDecisionDeciderKindSchema,
    decider_user_id: z.string().min(1).nullable(),
    decider_agent_id: z.string().min(1).nullable(),
    subject_kind: ProjectDecisionSubjectKindSchema,
    subject_id: z.string().min(1).max(128),
    subject_revision: z.number().int().min(1),
    outcome: ProjectDecisionOutcomeSchema,
    rationale: z.string().min(1).max(4000),
    created_at: z.string(),
  })
  .strict();
export type ProjectDecisionV1 = z.infer<typeof ProjectDecisionV1Schema>;

export const RecordProjectDecisionRequestSchema = z
  .object({
    authorization_version: z.number().int().min(0),
    decider_kind: ProjectDecisionDeciderKindSchema.default("user"),
    decider_agent_id: z.string().min(1).max(128).nullable().optional(),
    subject_kind: ProjectDecisionSubjectKindSchema,
    subject_id: z.string().min(1).max(128),
    subject_revision: z.number().int().min(1).default(1),
    outcome: ProjectDecisionOutcomeSchema,
    rationale: z.string().min(1).max(4000),
    requires_human_approval: z.boolean().optional(),
  })
  .strict();
export type RecordProjectDecisionRequest = z.infer<typeof RecordProjectDecisionRequestSchema>;
