/**
 * Core entity schemas — API snapshot shapes mirroring the v0.1 columns in
 * design.md §3.7. Statuses reuse the state-machine enums so there is one source
 * of truth. Optional/nullable columns use `.nullish()`.
 */
import { z } from "zod";
import { NativeSkillInventoryV1Schema } from "./native-skills.js";
import { ResourceLifecycleSchema } from "./resource-lifecycle.js";

import { CapabilitySchema } from "./capabilities.js";
import { BlockerRecordSchema, DecisionRecordSchema, HandoffRecordSchema } from "./collaboration.js";
import { EventEnvelopeSchema } from "./events.js";
import { ArtifactTypeSchema } from "./node-payloads.js";
import { RuntimeExecutionConfigV1Schema } from "./runtime-execution.js";
import { ApprovalStatusSchema, RunStatusSchema, TaskStatusSchema } from "./state.js";
import { WorkspaceRetentionProjectionSchema } from "./workspace-retention.js";
import { WorkspaceAllocationRecordSchema } from "./workspace-allocation.js";

export const PrioritySchema = z.enum(["p0", "p1", "p2", "p3"]);
export const PRIORITIES = PrioritySchema.options;
export type Priority = z.infer<typeof PrioritySchema>;

export const EffortSchema = z.enum(["low", "medium", "high", "max"]);
export type Effort = z.infer<typeof EffortSchema>;

export const AssigneeTypeSchema = z.enum(["user", "agent", "agent_team"]);
export const CreatedByTypeSchema = z.enum(["user", "agent", "system"]);
export const DependencyTypeSchema = z.enum([
  "blocks",
  "artifact_required",
  "contract_required",
  "review_required",
  "soft_context",
]);
export const DEPENDENCY_TYPES = DependencyTypeSchema.options;
export type DependencyType = z.infer<typeof DependencyTypeSchema>;

/** A file lease is a read- or write-scoped claim over a workspace path (#12). */
export const LeaseModeSchema = z.enum(["read", "write"]);
export type LeaseMode = z.infer<typeof LeaseModeSchema>;
export const LeaseStatusSchema = z.enum(["held", "released", "expired"]);
export type LeaseStatus = z.infer<typeof LeaseStatusSchema>;
/** Who owns a lease. Defaults to run/task; agent/system reserved for Phase B. */
export const LeaseHolderTypeSchema = z.enum(["run", "task", "agent", "system"]);
export type LeaseHolderType = z.infer<typeof LeaseHolderTypeSchema>;
export const IntegrationQueueStatusSchema = z.enum(["queued", "integrating", "done", "failed"]);
export type IntegrationQueueStatus = z.infer<typeof IntegrationQueueStatusSchema>;

export const RiskSchema = z.enum(["low", "medium", "high"]);
export const RoomTypeSchema = z.enum(["dm", "project", "sprint", "task", "agent_team", "incident", "goal"]);

export const AgentKindSchema = z.enum(["coding", "reviewer", "planner", "integrator", "qa", "memory_curator", "mock"]);
export const AgentStatusSchema = z.enum([
  "offline",
  "idle",
  "queued",
  "running",
  "awaiting_approval",
  "blocked",
  "failed",
]);
export const ComputerStatusSchema = z.enum(["enrolling", "online", "offline", "disabled"]);
export const AgentInstanceStatusSchema = z.enum(["idle", "queued", "running", "stopping", "failed", "disabled"]);
export const CostTierSchema = z.enum(["low", "medium", "high", "premium"]);
export const LatencyTierSchema = z.enum(["fast", "normal", "slow"]);

export const AgentSchema = z.object({
  lifecycle: ResourceLifecycleSchema.optional(),
  id: z.string(),
  organization_id: z.string(),
  display_name: z.string(),
  kind: AgentKindSchema,
  status: AgentStatusSchema,
  capabilities: z.array(CapabilitySchema).default([]),
  created_at: z.string(),
});
export type Agent = z.infer<typeof AgentSchema>;

export const ComputerSchema = z.object({
  lifecycle: ResourceLifecycleSchema.optional(),
  id: z.string(),
  organization_id: z.string(),
  display_name: z.string(),
  hostname: z.string(),
  os: z.string(),
  arch: z.string(),
  status: ComputerStatusSchema,
  last_heartbeat_at: z.string().nullish(),
  resources: z.record(z.string(), z.unknown()).default({}),
  capabilities: z.array(CapabilitySchema).default([]),
  execution_features: z.array(z.string()).optional(),
  created_at: z.string(),
});
export type Computer = z.infer<typeof ComputerSchema>;

export const ModelProfileSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  name: z.string(),
  provider: z.string(),
  model: z.string(),
  context_window: z.number().int().nullish(),
  cost_tier: CostTierSchema,
  latency_tier: LatencyTierSchema,
  capability_tags: z.array(CapabilitySchema).default([]),
  config: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean(),
  created_at: z.string(),
});
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

export const EffortProfileSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  name: z.string(),
  effort: EffortSchema,
  max_runtime_minutes: z.number().int(),
  max_cost_usd: z.number().nullish(),
  max_tool_calls: z.number().int().nullish(),
  retry_budget: z.number().int(),
  description: z.string().default(""),
  config: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean(),
  created_at: z.string(),
});
export type EffortProfile = z.infer<typeof EffortProfileSchema>;

export const AgentInstanceSchema = z.object({
  // Absent on older servers; null means the instance is not assigned to a squad.
  project_id: z.string().nullish(),
  lifecycle: ResourceLifecycleSchema.optional(),
  id: z.string(),
  organization_id: z.string(),
  computer_id: z.string(),
  agent_id: z.string(),
  runtime: z.string(),
  model_profile_id: z.string().nullish(),
  effort_profile_id: z.string().nullish(),
  status: AgentInstanceStatusSchema,
  workspace_root: z.string().nullish(),
  memory_scope: z.string().optional(),
  execution_config: RuntimeExecutionConfigV1Schema.nullish(),
  config: z.record(z.string(), z.unknown()).default({}),
  created_at: z.string(),
});
export type AgentInstance = z.infer<typeof AgentInstanceSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  project_id: z.string(),
  parent_task_id: z.string().nullish(),
  // Optional linkage keeps older clients/payloads compatible with goal-scoped views.
  goal_id: z.string().nullish(),
  source_plan_id: z.string().nullish(),
  requirement_id: z.string().nullish(),
  room_id: z.string().nullish(),
  title: z.string(),
  description: z.string().default(""),
  status: TaskStatusSchema,
  priority: PrioritySchema.default("p2"),
  assignee_type: AssigneeTypeSchema.nullish(),
  assignee_id: z.string().nullish(),
  required_capabilities: z.array(CapabilitySchema).default([]),
  preferred_model_profile_id: z.string().nullish(),
  preferred_effort: EffortSchema.nullish(),
  acceptance_criteria: z.array(z.string()).default([]),
  created_by_type: CreatedByTypeSchema,
  created_by_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskDependencySchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  from_task_id: z.string(),
  to_task_id: z.string(),
  type: DependencyTypeSchema,
  created_at: z.string(),
});
export type TaskDependency = z.infer<typeof TaskDependencySchema>;

export const FileLeaseSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  project_id: z.string(),
  task_id: z.string(),
  run_id: z.string().nullish(),
  holder_type: LeaseHolderTypeSchema,
  holder_id: z.string(),
  path: z.string(),
  mode: LeaseModeSchema,
  status: LeaseStatusSchema,
  acquired_at: z.string(),
  expires_at: z.string().nullish(),
  released_at: z.string().nullish(),
  created_at: z.string(),
});
export type FileLease = z.infer<typeof FileLeaseSchema>;

export const IntegrationQueueEntrySchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  project_id: z.string(),
  task_id: z.string(),
  run_id: z.string().nullish(),
  status: IntegrationQueueStatusSchema,
  sequence: z.number().int(),
  artifact_ref: z.string().nullish(),
  enqueued_at: z.string(),
  started_at: z.string().nullish(),
  ended_at: z.string().nullish(),
  created_at: z.string(),
});
export type IntegrationQueueEntry = z.infer<typeof IntegrationQueueEntrySchema>;

/** A runtime advertised by a computer's node heartbeat (#15 Part 2). */
export const AgentRuntimeStatusSchema = z.enum(["detected", "available", "missing", "disabled"]);
export type AgentRuntimeStatus = z.infer<typeof AgentRuntimeStatusSchema>;
export const AgentRuntimeSchema = z.object({
  native_skills: NativeSkillInventoryV1Schema.optional(),
  id: z.string(),
  organization_id: z.string(),
  computer_id: z.string(),
  runtime: z.string(),
  version: z.string().nullish(),
  status: AgentRuntimeStatusSchema,
  capabilities: z.array(z.string()).default([]),
  last_seen_at: z.string().nullish(),
});
export type AgentRuntime = z.infer<typeof AgentRuntimeSchema>;

export const RunSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  task_id: z.string(),
  computer_id: z.string(),
  agent_instance_id: z.string(),
  runtime_id: z.string(),
  scheduler_decision_id: z.string().nullish(),
  model_profile_id: z.string().nullish(),
  effort_profile_id: z.string().nullish(),
  status: RunStatusSchema,
  context_pack_id: z.string().nullish(),
  started_at: z.string().nullish(),
  ended_at: z.string().nullish(),
  failure_reason: z.string().nullish(),
  sequence: z.number().refine(Number.isInteger, "Expected an integer").default(0),
  /** Allocated workspace (#20). Real FS/git paths — source-case preserved. */
  workspace_root: z.string().nullish(),
  workspace_branch: z.string().nullish(),
  /** Persisted assignment snapshot; null/omission preserves ordinary and legacy rows. */
  workspace_allocation: WorkspaceAllocationRecordSchema.nullish(),
  /** Latest validated worker report; absence says nothing about current disk state. */
  workspace_retention: WorkspaceRetentionProjectionSchema.nullish(),
  /** Immutable execution config snapshot (model, thinking effort, workspace access). */
  execution_config: RuntimeExecutionConfigV1Schema.nullish(),
  created_at: z.string(),
});
export type Run = z.infer<typeof RunSchema>;

export const ApprovalSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  task_id: z.string(),
  run_id: z.string().nullish(),
  requested_by_type: z.enum(["user", "agent", "system"]),
  requested_by_id: z.string(),
  action: z.string(),
  risk: RiskSchema,
  summary: z.string(),
  payload_ref: z.string().nullish(),
  status: ApprovalStatusSchema,
  resolved_by: z.string().nullish(),
  resolved_at: z.string().nullish(),
  expires_at: z.string().nullish(),
  created_at: z.string(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const RoomSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  project_id: z.string().nullish(),
  task_id: z.string().nullish(),
  goal_id: z.string().nullish(),
  type: RoomTypeSchema,
  name: z.string(),
  created_at: z.string(),
});
export type Room = z.infer<typeof RoomSchema>;

export const MessageSchema = z.object({
  id: z.string(),
  sequence: z.number().refine(Number.isInteger, "Expected an integer").positive().optional(),
  organization_id: z.string(),
  room_id: z.string(),
  thread_root_id: z.string().nullable().optional(),
  reply_count: z.number().int().nonnegative().optional(),
  task_id: z.string().nullish(),
  run_id: z.string().nullish(),
  actor_type: z.enum(["user", "agent", "system", "bridge"]),
  actor_id: z.string(),
  // Free-form for forward-compat; render via normalizeMessageKind.
  kind: z.string(),
  body: z.string().default(""),
  payload: z.record(z.string(), z.unknown()).default({}),
  created_at: z.string(),
});
export type Message = z.infer<typeof MessageSchema>;

export const ArtifactSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  task_id: z.string(),
  run_id: z.string().nullish(),
  type: ArtifactTypeSchema,
  uri: z.string(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  checksum: z.string().nullish(),
  created_at: z.string(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const SchedulerDecisionSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  task_id: z.string(),
  selected_computer_id: z.string(),
  selected_agent_instance_id: z.string(),
  selected_model_profile_id: z.string().nullish(),
  selected_effort_profile_id: z.string().nullish(),
  mode: z.enum(["auto", "manual"]),
  score: z.number().int(),
  reason: z.string(),
  candidates: z.array(z.record(z.string(), z.unknown())).default([]),
  created_at: z.string(),
});
export type SchedulerDecision = z.infer<typeof SchedulerDecisionSchema>;

export const AuditEventSchema = EventEnvelopeSchema.extend({
  position: z.number().refine(Number.isInteger, "Expected an integer"),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const TaskAuditBundleSchema = z.object({
  task: TaskSchema,
  room: RoomSchema.nullable(),
  messages: z.array(MessageSchema),
  runs: z.array(RunSchema),
  artifacts: z.array(ArtifactSchema),
  approvals: z.array(ApprovalSchema),
  scheduler_decisions: z.array(SchedulerDecisionSchema),
  events: z.array(AuditEventSchema),
  // V3 #114 — team discussion records linked to this task (default [] keeps the
  // bundle backward-compatible for pre-#114 callers/fixtures).
  decisions: z.array(DecisionRecordSchema).default([]),
  handoffs: z.array(HandoffRecordSchema).default([]),
  blockers: z.array(BlockerRecordSchema).default([]),
});
export type TaskAuditBundle = z.infer<typeof TaskAuditBundleSchema>;

export const AuditBundleExportSchema = z.object({
  schema_version: z.literal("v1alpha1"),
  exported_at: z.string(),
  bundle_sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  bundle: TaskAuditBundleSchema,
  signature: z.null(),
  signing: z.object({
    status: z.literal("deferred"),
    reason: z.literal("v1 does not manage signing keys yet"),
  }),
});
export type AuditBundleExport = z.infer<typeof AuditBundleExportSchema>;
