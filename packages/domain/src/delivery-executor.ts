import { z } from "zod";

export const DeliveryExecutorKindSchema = z.enum(["git_pr", "github_release", "live_deploy"]);
export type DeliveryExecutorKind = z.infer<typeof DeliveryExecutorKindSchema>;

export const DeliveryStateSchema = z.enum(["queued", "pr_open", "merged", "released", "withdrawn", "failed"]);
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

export const CiCheckEntryV1Schema = z
  .object({
    name: z.string().min(1).max(256),
    status: z.enum(["queued", "in_progress", "completed"]),
    conclusion: z.string().nullable(),
  })
  .strict();
export type CiCheckEntryV1 = z.infer<typeof CiCheckEntryV1Schema>;

export const CiCheckSummaryV1Schema = z
  .object({
    state: z.enum(["pending", "passing", "failing"]),
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
    pending: z.number().int().min(0),
    checks: z.array(CiCheckEntryV1Schema).max(200),
    observed_at: z.string(),
  })
  .strict();
export type CiCheckSummaryV1 = z.infer<typeof CiCheckSummaryV1Schema>;

export const DeliveryBatchV1Schema = z
  .object({
    id: z.string().min(1),
    organization_id: z.string().min(1),
    project_id: z.string().min(1),
    executor_kind: DeliveryExecutorKindSchema,
    state: DeliveryStateSchema,
    idempotency_key: z.string().min(1).max(128),
    requirement_ids: z.array(z.string().min(1)),
    head_branch: z.string().min(1).max(256),
    base_branch: z.string().min(1).max(256),
    candidate_sha: z.string().regex(/^[a-f0-9]{40}$/),
    candidate_manifest_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    executor_computer_id: z.string().min(1),
    pr_number: z.number().int().min(1).nullable(),
    pr_url: z.string().nullable(),
    ci_summary: CiCheckSummaryV1Schema.nullable(),
    merge_commit_sha: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .nullable(),
    release_tag: z.string().nullable(),
    release_url: z.string().nullable(),
    checksums_sha256: z.string().nullable(),
    created_by_user_id: z.string().min(1),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type DeliveryBatchV1 = z.infer<typeof DeliveryBatchV1Schema>;
