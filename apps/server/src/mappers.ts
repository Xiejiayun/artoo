import { REMOVED_MESSAGE } from "./config/content-rules.js";
import {
  agentInstances,
  agentRuntimes,
  agents,
  artifacts,
  approvals,
  computers,
  effortProfiles,
  eventLog,
  fileLeases,
  memories,
  messages,
  modelProfiles,
  rooms,
  runs,
  schedulerDecisions,
  skillInstalls,
  taskDependencies,
  tasks,
} from "@artoo/db";
import {
  AgentInstanceSchema,
  AgentRuntimeSchema,
  AgentSchema,
  AuditEventSchema,
  ApprovalSchema,
  ArtifactSchema,
  ComputerSchema,
  EffortProfileSchema,
  FileLeaseSchema,
  MemorySchema,
  MessageSchema,
  ModelProfileSchema,
  RoomSchema,
  RunSchema,
  SchedulerDecisionSchema,
  SkillInstallSchema,
  TaskDependencySchema,
  TaskSchema,
  extractInstanceExecutionConfig,
  RuntimeExecutionConfigV1Schema,
  type Agent,
  type AgentInstance,
  type AgentRuntime,
  type AuditEvent,
  type Approval,
  type Artifact,
  type Computer,
  type EffortProfile,
  type FileLease,
  type Memory,
  type Message,
  type ModelProfile,
  type Room,
  type Run,
  type SchedulerDecision,
  type SkillInstall,
  type Task,
  type TaskDependency,
} from "@artoo/domain";

/**
 * Map drizzle rows (camelCase, snapshot of design.md §3.7 columns) to the
 * domain API entities (snake_case). Parsing through the domain Zod schema both
 * validates the mapping and coerces jsonb columns to their typed shapes — this
 * is the single seam where db rows become API snapshots.
 */

export function mapTask(row: typeof tasks.$inferSelect): Task {
  return TaskSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    parent_task_id: row.parentTaskId,
    goal_id: row.goalId,
    source_plan_id: row.sourcePlanId,
    requirement_id: row.requirementId,
    room_id: row.roomId,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignee_type: row.assigneeType,
    assignee_id: row.assigneeId,
    required_capabilities: row.requiredCapabilities,
    preferred_model_profile_id: row.preferredModelProfileId,
    preferred_effort: row.preferredEffort,
    acceptance_criteria: row.acceptanceCriteria,
    created_by_type: row.createdByType,
    created_by_id: row.createdById,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

export function mapAgent(row: typeof agents.$inferSelect): Agent {
  return AgentSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    display_name: row.displayName,
    kind: row.kind,
    status: row.status,
    capabilities: row.capabilities,
    created_at: row.createdAt,
  });
}

export function mapComputer(row: typeof computers.$inferSelect): Computer {
  return ComputerSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    display_name: row.displayName,
    hostname: row.hostname,
    os: row.os,
    arch: row.arch,
    status: row.status,
    last_heartbeat_at: row.lastHeartbeatAt,
    resources: row.resources,
    capabilities: row.capabilities,
    created_at: row.createdAt,
  });
}

export function mapModelProfile(row: typeof modelProfiles.$inferSelect): ModelProfile {
  return ModelProfileSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    name: row.name,
    provider: row.provider,
    model: row.model,
    context_window: row.contextWindow,
    cost_tier: row.costTier,
    latency_tier: row.latencyTier,
    capability_tags: row.capabilityTags,
    config: row.config,
    enabled: row.enabled,
    created_at: row.createdAt,
  });
}

export function mapEffortProfile(row: typeof effortProfiles.$inferSelect): EffortProfile {
  return EffortProfileSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    name: row.name,
    effort: row.effort,
    max_runtime_minutes: row.maxRuntimeMinutes,
    max_cost_usd: row.maxCostUsd === null ? null : Number(row.maxCostUsd),
    max_tool_calls: row.maxToolCalls,
    retry_budget: row.retryBudget,
    description: row.description,
    config: row.config,
    enabled: row.enabled,
    created_at: row.createdAt,
  });
}

export function mapAgentInstance(row: typeof agentInstances.$inferSelect): AgentInstance {
  const executionConfig = extractInstanceExecutionConfig(row.config as Record<string, unknown> | null);
  return AgentInstanceSchema.parse({
    id: row.id,
    project_id: row.projectId,
    organization_id: row.organizationId,
    computer_id: row.computerId,
    agent_id: row.agentId,
    runtime: row.runtime,
    model_profile_id: row.modelProfileId,
    effort_profile_id: row.effortProfileId,
    status: row.status,
    workspace_root: row.workspaceRoot,
    ...(row.memoryScope ? { memory_scope: row.memoryScope } : {}),
    ...(executionConfig ? { execution_config: executionConfig } : {}),
    config: row.config,
    created_at: row.createdAt,
  });
}

export function mapRoom(row: typeof rooms.$inferSelect): Room {
  return RoomSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    goal_id: row.goalId,
    type: row.type,
    name: row.name,
    created_at: row.createdAt,
  });
}

export function mapRun(row: typeof runs.$inferSelect): Run {
  return RunSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    task_id: row.taskId,
    computer_id: row.computerId,
    agent_instance_id: row.agentInstanceId,
    runtime_id: row.runtimeId,
    scheduler_decision_id: row.schedulerDecisionId,
    model_profile_id: row.modelProfileId,
    effort_profile_id: row.effortProfileId,
    status: row.status,
    context_pack_id: row.contextPackId,
    started_at: row.startedAt,
    ended_at: row.endedAt,
    failure_reason: row.failureReason,
    sequence: row.sequence,
    workspace_root: row.workspaceRoot,
    workspace_branch: row.workspaceBranch,
    ...(row.workspaceAllocation != null ? { workspace_allocation: row.workspaceAllocation } : {}),
    ...(row.executionConfig != null
      ? { execution_config: RuntimeExecutionConfigV1Schema.parse(row.executionConfig) }
      : {}),
    created_at: row.createdAt,
  });
}

export function mapApproval(row: typeof approvals.$inferSelect): Approval {
  return ApprovalSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    task_id: row.taskId,
    run_id: row.runId,
    requested_by_type: row.requestedByType,
    requested_by_id: row.requestedById,
    action: row.action,
    risk: row.risk,
    summary: row.summary,
    payload_ref: row.payloadRef,
    status: row.status,
    resolved_by: row.resolvedBy,
    resolved_at: row.resolvedAt,
    expires_at: row.expiresAt,
    created_at: row.createdAt,
  });
}

export function mapArtifact(row: typeof artifacts.$inferSelect): Artifact {
  return ArtifactSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    task_id: row.taskId,
    run_id: row.runId,
    type: row.type,
    uri: row.uri,
    metadata: row.metadata,
    checksum: row.checksum,
    created_at: row.createdAt,
  });
}

export function mapMessage(row: typeof messages.$inferSelect): Message {
  const moderated = !!row.moderatedAt && !!row.moderatedByUserId;
  const payload = { ...MessageSchema.shape.payload.parse(row.payload) };
  delete payload.moderation;
  return MessageSchema.parse({
    id: row.id,
    sequence: row.position,
    organization_id: row.organizationId,
    room_id: row.roomId,
    thread_root_id: row.threadRootId,
    reply_count: row.replyCount,
    task_id: row.taskId,
    run_id: row.runId,
    actor_type: row.actorType,
    actor_id: row.actorId,
    kind: row.kind,
    body: moderated ? REMOVED_MESSAGE : row.body,
    payload: moderated
      ? {
          moderation: "removed",
          ...(typeof payload.discussion_id === "string" ? { discussion_id: payload.discussion_id } : {}),
        }
      : payload,
    created_at: row.createdAt,
  });
}

export function mapDependency(row: typeof taskDependencies.$inferSelect): TaskDependency {
  return TaskDependencySchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    from_task_id: row.fromTaskId,
    to_task_id: row.toTaskId,
    type: row.type,
    created_at: row.createdAt,
  });
}

export function mapFileLease(row: typeof fileLeases.$inferSelect): FileLease {
  return FileLeaseSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    run_id: row.runId,
    holder_type: row.holderType,
    holder_id: row.holderId,
    path: row.path,
    mode: row.mode,
    status: row.status,
    acquired_at: row.acquiredAt,
    expires_at: row.expiresAt,
    released_at: row.releasedAt,
    created_at: row.createdAt,
  });
}

export function mapAgentRuntime(row: typeof agentRuntimes.$inferSelect): AgentRuntime {
  return AgentRuntimeSchema.parse({
    native_skills: (row.metadata as Record<string, unknown> | null)?.native_skills,
    id: row.id,
    organization_id: row.organizationId,
    computer_id: row.computerId,
    runtime: row.runtime,
    version: row.version,
    status: row.status,
    capabilities: row.capabilities ?? [],
    last_seen_at: row.lastSeenAt,
  });
}

export function mapSkillInstall(row: typeof skillInstalls.$inferSelect): SkillInstall {
  return SkillInstallSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    skill_id: row.skillId,
    name: row.name,
    version: row.version,
    enabled: row.enabled,
    manifest: row.manifest,
    capabilities: row.capabilities,
    compatible_runtimes: row.compatibleRuntimes,
    permission_summary: row.permissionSummary,
    installed_by_type: row.installedByType,
    installed_by_id: row.installedById,
    installed_at: row.installedAt,
    updated_at: row.updatedAt,
  });
}

export function mapSchedulerDecision(row: typeof schedulerDecisions.$inferSelect): SchedulerDecision {
  return SchedulerDecisionSchema.parse({
    id: row.id,
    organization_id: row.organizationId,
    task_id: row.taskId,
    selected_computer_id: row.selectedComputerId,
    selected_agent_instance_id: row.selectedAgentInstanceId,
    selected_model_profile_id: row.selectedModelProfileId,
    selected_effort_profile_id: row.selectedEffortProfileId,
    mode: row.mode,
    score: row.score,
    reason: row.reason,
    candidates: row.candidates,
    created_at: row.createdAt,
  });
}

export function mapAuditEvent(row: typeof eventLog.$inferSelect): AuditEvent {
  return AuditEventSchema.parse({
    position: row.position,
    id: row.id,
    type: row.type,
    schema_version: row.schemaVersion,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    room_id: row.roomId,
    run_id: row.runId,
    actor: { type: row.actorType, id: row.actorId },
    occurred_at: row.occurredAt,
    correlation_id: row.correlationId,
    idempotency_key: row.idempotencyKey,
    sequence: row.sequence,
    payload: row.payload,
  });
}

export function mapMemory(row: typeof memories.$inferSelect): Memory {
  return MemorySchema.parse({
    id: row.id,
    status: row.status,
    scope: row.scope,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    source_task_id: row.sourceTaskId,
    source_run_id: row.sourceRunId,
    source_message_id: row.sourceMessageId,
    source_artifact_id: row.sourceArtifactId,
    author_type: row.authorType,
    author_id: row.authorId,
    // numeric columns come back as strings from drizzle; coerce to the
    // domain's number.
    confidence: row.confidence === null ? undefined : Number(row.confidence),
    text: row.text,
    payload: row.payload,
    tags: row.tags,
    supersedes_id: row.supersedesId,
    superseded_by_id: row.supersededById,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}
