import { z } from "zod";

export const IdeaStatusSchema = z.enum(["discussing", "paused", "ready_to_split", "materialized"]);
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;

export const IdeaDiscussionModeSchema = z.enum(["auto", "step"]);
export type IdeaDiscussionMode = z.infer<typeof IdeaDiscussionModeSchema>;

export const RequirementStageSchema = z.enum([
  "planned",
  "dev",
  "review",
  "ready_to_ship",
  "pr_open",
  "merged",
  "released",
]);
export type RequirementStage = z.infer<typeof RequirementStageSchema>;

export const RequirementPrioritySchema = z.enum(["p0", "p1", "p2", "p3"]);
export type RequirementPriority = z.infer<typeof RequirementPrioritySchema>;

export const RequirementDraftItemSchema = z
  .object({
    key: z.string().min(1).max(64),
    code: z.string().min(1).max(32).optional(),
    title: z.string().min(1).max(200),
    description: z.string().max(4000).default(""),
    priority: RequirementPrioritySchema.default("p2"),
    owner_role: z.string().min(1).max(64).default("coding"),
    acceptance_criteria: z.array(z.string().min(1).max(500)).min(1).max(20),
    depends_on_keys: z.array(z.string().min(1).max(64)).max(20).default([]),
    required_capabilities: z.array(z.string().min(1).max(64)).max(16).default([]),
  })
  .strict();
export type RequirementDraftItem = z.infer<typeof RequirementDraftItemSchema>;

export const ProjectIdeaV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    project_id: z.string().min(1),
    title: z.string().min(1).max(200),
    prompt: z.string().min(1).max(8000),
    status: IdeaStatusSchema,
    discussion_mode: IdeaDiscussionModeSchema,
    current_round: z.number().int().min(0),
    max_rounds: z.number().int().min(1).max(20),
    proposal_summary: z.string().max(8000).nullable(),
    split_draft: z.array(RequirementDraftItemSchema),
    revision: z.number().int().min(1),
    source_task_id: z.string().nullable(),
    source_requirement_id: z.string().nullable(),
    created_by_user_id: z.string().min(1),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type ProjectIdeaV1 = z.infer<typeof ProjectIdeaV1Schema>;

export const IdeaDisagreementStatusSchema = z.enum(["open", "resolved"]);
export type IdeaDisagreementStatus = z.infer<typeof IdeaDisagreementStatusSchema>;

export const IdeaDisagreementV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    idea_id: z.string().min(1),
    idea_revision: z.number().int().min(1),
    question: z.string().min(1).max(1000),
    positions_summary: z.string().max(4000).default(""),
    options: z.array(z.string().min(1).max(500)).min(1).max(10),
    status: IdeaDisagreementStatusSchema,
    resolution_text: z.string().nullable(),
    resolution_decision_id: z.string().nullable(),
    resolved_by_user_id: z.string().nullable(),
    resolved_by_agent_id: z.string().nullable(),
    resolved_at: z.string().nullable(),
    created_at: z.string(),
  })
  .strict();
export type IdeaDisagreementV1 = z.infer<typeof IdeaDisagreementV1Schema>;

export const IdeaMessageV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    idea_id: z.string().min(1),
    actor_type: z.enum(["user", "agent", "system"]),
    actor_id: z.string().min(1),
    round: z.number().int().min(0),
    body: z.string().min(1).max(8000),
    created_at: z.string(),
  })
  .strict();
export type IdeaMessageV1 = z.infer<typeof IdeaMessageV1Schema>;

export const ProjectRequirementV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    project_id: z.string().min(1),
    source_idea_id: z.string().nullable(),
    code: z.string().min(1).max(32),
    title: z.string().min(1).max(200),
    description: z.string().max(4000),
    acceptance_criteria: z.array(z.string()),
    priority: RequirementPrioritySchema,
    owner_role: z.string().min(1).max(64),
    stage: RequirementStageSchema,
    latest_verification_id: z.string().nullable(),
    delivery_ref: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type ProjectRequirementV1 = z.infer<typeof ProjectRequirementV1Schema>;

export const CreateProjectIdeaRequestSchema = z
  .object({
    title: z.string().min(1).max(200),
    prompt: z.string().min(1).max(8000),
    discussion_mode: IdeaDiscussionModeSchema.default("auto"),
    max_rounds: z.number().int().min(1).max(20).default(5),
    split_draft: z.array(RequirementDraftItemSchema).max(32).optional(),
    disagreements: z
      .array(
        z
          .object({
            question: z.string().min(1).max(1000),
            positions_summary: z.string().max(4000).default(""),
            options: z.array(z.string().min(1).max(500)).min(1).max(10),
          })
          .strict(),
      )
      .max(16)
      .optional(),
  })
  .strict();
export type CreateProjectIdeaRequest = z.infer<typeof CreateProjectIdeaRequestSchema>;

export const ResolveIdeaDisagreementRequestSchema = z
  .object({
    resolution_text: z.string().min(1).max(4000),
    authorization_version: z.number().int().min(0).optional(),
    decider_kind: z.enum(["user", "decision_maker_agent"]).default("user"),
    decider_agent_id: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();
export type ResolveIdeaDisagreementRequest = z.infer<typeof ResolveIdeaDisagreementRequestSchema>;

export const MaterializeIdeaRequestSchema = z
  .object({
    selected_keys: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    authorization_version: z.number().int().min(0).optional(),
    decider_kind: z.enum(["user", "decision_maker_agent"]).default("user"),
    decider_agent_id: z.string().min(1).max(128).nullable().optional(),
  })
  .strict();
export type MaterializeIdeaRequest = z.infer<typeof MaterializeIdeaRequestSchema>;
