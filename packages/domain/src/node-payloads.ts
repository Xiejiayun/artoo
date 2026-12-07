/**
 * Node command/event PAYLOAD shapes (design.md §4.5, §4.6, §5.6).
 *
 * Boundary (agreed with @claude_sde): `@artoo/domain` owns "what is in the
 * message" (these payloads); `@artoo/protocol` owns "how the message is framed
 * on the wire" (node.hello/heartbeat/command/command.ack/run.event envelopes
 * with node_id/sequence/ack). Protocol imports these payloads — neither side
 * redefines them, so run.start / run.event have a single source of truth.
 */
import { z } from "zod";
import { RunActivityPayloadSchema } from "./run-activity.js";

import { ContextPackSchema } from "./context-pack.js";
import { WorkspaceAllocationRecordSchema } from "./workspace-allocation.js";
import { VerificationRequirementSchema } from "./autonomy.js";
import { RuntimeExecutionConfigV1Schema } from "./runtime-execution.js";

export const ArtifactTypeSchema = z.enum([
  "patch",
  "pull_request",
  "file",
  "screenshot",
  "report",
  "log_bundle",
  "url",
  "test_result",
  "contract",
]);
export const ARTIFACT_TYPES = ArtifactTypeSchema.options;
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;

export const PolicySnapshotSchema = z.object({
  filesystem_write_scope: z.array(z.string()),
  requires_approval: z.array(z.string()),
});
export type PolicySnapshot = z.infer<typeof PolicySnapshotSchema>;

export const RunStartPayloadSchema = z.object({
  run_id: z.string().min(1),
  task_id: z.string().min(1),
  agent_instance_id: z.string().min(1),
  runtime: z.string().min(1),
  workspace: z.object({
    root: z.string().min(1),
    branch: z.string().nullish(),
  }),
  /** Structural snapshot only; execution support and coherence must be checked before writes. */
  workspace_allocation: WorkspaceAllocationRecordSchema.optional(),
  /** Server support advertisement; unknown versions retain legacy behavior. */
  workspace_retention_reporting: z.string().min(1).max(64).optional(),
  /** Opt-in node-owned verification; unsupported nodes must not claim evidence. */
  verification: VerificationRequirementSchema.optional(),
  /** Optional versioned model, thinking effort, and workspace access overrides. */
  execution_config: RuntimeExecutionConfigV1Schema.optional(),
  context_pack: z
    .object({
      id: z.string().min(1),
      // Round 13: context_pack is `id + inline payload OR local URI`.
      uri: z.string().min(1).optional(),
      payload: ContextPackSchema.optional(),
    })
    .refine((pack) => pack.uri !== undefined || pack.payload !== undefined, {
      message: "context_pack requires either a 'uri' or an inline 'payload'",
    }),
  policy_snapshot: PolicySnapshotSchema,
  artifact_rules: z.object({
    paths: z.array(z.string().min(1)),
  }),
});
export type RunStartPayload = z.infer<typeof RunStartPayloadSchema>;

export const RunStopPayloadSchema = z.object({
  run_id: z.string(),
  reason: z.string(),
});
export type RunStopPayload = z.infer<typeof RunStopPayloadSchema>;

export const RunOutputPayloadSchema = z.object({
  stream: z.enum(["stdout", "stderr"]),
  text: z.string(),
  activity: RunActivityPayloadSchema.optional(),
});
export type RunOutputPayload = z.infer<typeof RunOutputPayloadSchema>;

/** User-facing final answer, separated from audit stdout/tool output. */
export const RunAnswerPayloadSchema = z.object({ text: z.string().min(1).max(200_000) });
export type RunAnswerPayload = z.infer<typeof RunAnswerPayloadSchema>;

/**
 * Legacy runtime usage snapshot; omitted fields are unknown, not zero.
 * Cost may be a client estimate or include earlier provider-session activity.
 * This payload declares neither authoritative billing nor incremental Run cost.
 */
export const RunUsagePayloadSchema = z.object({
  input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  output_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  cached_input_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  cost_usd: z.number().finite().nonnegative().optional(),
  currency: z.literal("USD").optional(),
  provider_session_id: z.string().min(1).max(500).optional(),
});
export type RunUsagePayload = z.infer<typeof RunUsagePayloadSchema>;

export const RunLifecyclePayloadSchema = z.object({
  phase: z.enum(["started", "completed", "failed", "cancelled", "paused", "resumed"]),
  reason: z.string().nullish(),
});
export type RunLifecyclePayload = z.infer<typeof RunLifecyclePayloadSchema>;

export const ArtifactPayloadSchema = z.object({
  type: ArtifactTypeSchema,
  uri: z.string(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  checksum: z.string().nullish(),
});
export type ArtifactPayload = z.infer<typeof ArtifactPayloadSchema>;
