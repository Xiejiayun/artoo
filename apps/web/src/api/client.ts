import { isRemovedMessage, removedMessage } from "./messageModeration.js";
import {
  MessageReconciliationV1Schema,
  ProjectControlViewV1Schema,
  LogicalAgentConfigurationRecordV1Schema,
  ProjectSquadV1Schema,
  TaskAgentReviewV1Schema,
  TaskAgentReviewViewV1Schema,
  ComputerAdmissionV1Schema,
  type Agent,
  type CreateSkillRollout,
  type SkillMachine,
  type SkillPreview,
  type SkillRef,
  type SkillRollout,
  type SkillSearchHit,
  type LogicalAgentConfigurationV1,
  type LogicalAgentConfigurationRecordV1,
  type CreateProjectIdeaRequest,
  type IdeaDisagreementV1,
  type IdeaMessageV1,
  type InboxResponseV1,
  type MaterializeIdeaRequest,
  type ProjectAuthorizationV1,
  type ProjectDecisionV1,
  type ProjectIdeaV1,
  type ProjectRequirementV1,
  type ProjectSquadV1,
  type RecordProjectDecisionRequest,
  type RequirementWithVerificationV1,
  type ResolveIdeaDisagreementRequest,
  type UpdateProjectAuthorizationRequest,
  type ComputerAdmissionV1,
  TaskDelegationTreeV1Schema,
  type MessageReconciliationV1,
  type ProjectControlViewOptions,
  type ProjectControlViewV1,
  type TaskDelegationTreeV1,
  type TaskAgentReviewV1,
  type TaskAgentReviewViewV1,
  type CreateTaskAgentReviewRequestV1,
  type ApplyTaskAgentReviewRequestV1,
} from "@artoo/domain";
import type { ContentReport, ContentRules, ModerationMember } from "./contentModeration.js";
import type { SchedulingPolicyByKind, SchedulingPolicyKind, SchedulingPolicyResponse } from "./teamResources.js";
/**
 * Typed REST client for the artoo v0.1-core API (design.md §10.6; codex Round
 * 12/15). Request/response types come from `@artoo/domain`; mutating calls take
 * a caller-provided idempotency key and set the `Idempotency-Key` header. Error
 * responses use the fixed `{ error: { code, message, details } }` envelope and
 * are surfaced as {@link ApiClientError}.
 */
import type { AiDataSharingState } from "./aiDataSharing.js";
import type { SchedulerObservationsV1 } from "@artoo/domain";
import type {
  ApiErrorCode,
  AssignRequest,
  CreateTaskRequest,
  ProposeMemoryRequest,
  ResolveApprovalRequest,
  RetryRequest,
  ReviewRequest,
  SendMessageRequest,
  SendAssistantTurnRequest,
  Channel,
  CreateChannelRequest,
  Member,
  Notification,
  Room,
  Discussion,
  StartDiscussionRequest,
  Task,
  Message,
  Approval,
  Goal,
  Plan,
  Checkpoint,
  TaskDependency,
  FileLease,
  Device,
  DevicePlatform,
  PairingCode,
  GoalAutomation,
  CreateAutonomousGoalRequest,
  ProductRelease,
  CreateGoalRequest,
  ProposePlanRequest,
  CreateDependencyRequest,
  InstallSkillRequest,
  SkillInstall,
  DecisionRecord,
  HandoffRecord,
  BlockerRecord,
  CreateDecisionRequest,
  CreateHandoffRequest,
  CreateBlockerRequest,
  UpdateDecisionRequest,
  UpdateHandoffRequest,
  UpdateBlockerRequest,
  AgentInstance,
  WorktreeBaseConfiguration,
  AgentHistoryQuery,
  AgentHistoryEventsQuery,
  AgentHistoryPage,
  AgentHistoryDetail,
  SingleTurnTextRuntimeId,
  CreateComputerInstanceRequest,
  PatchAgentInstanceRequest,
  ProvisionTeamMemberRequest,
  TeamPresetV1,
} from "@artoo/domain";

import type {
  AuditBundleExportResponse,
  ApplicationPublicationView,
  ApprovalsResponse,
  AssignResponse,
  AuditBundleResponse,
  BootstrapResponse,
  CliDiscoveryRefreshResponse,
  CliVerifyConnectionResponse,
  ComputerRuntimesResponse,
  CreateTaskResponse,
  MemoriesResponse,
  MemoryContextResponse,
  MemoryResponse,
  MessagesResponse,
  MessagePageOptions,
  NotificationPageOptions,
  NotificationsResponse,
  AssistantTurn,
  DaemonPresence,
  RetryResponse,
  RunResponse,
  RunUsage,
  SessionResponse,
  SkillInstallsResponse,
  SupersedeMemoryResponse,
  TasksResponse,
  TaskSnapshot,
} from "./types.js";

export type ApiClientErrorCode = ApiErrorCode | "network_error" | "unknown";

export class ApiClientError extends Error {
  constructor(
    public readonly code: ApiClientErrorCode,
    message: string,
    public readonly status: number,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export interface ApiClientOptions {
  /** Native shells provide credentials from their secure store; never localStorage. */
  tokenProvider?: () => string | null | undefined | Promise<string | null | undefined>;
  /** Defaults to `/api/v1` (served via the Vite dev proxy / same origin). */
  baseUrl?: string;
  /** Fetch credential mode. Browser web uses cookies; desktop device smoke does not. */
  credentials?: RequestCredentials;
  /** Override for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

interface RequestOptions {
  body?: unknown;
  idempotencyKey?: string;
}

export class ApiClient {
  private consentScope?: { request: () => Promise<boolean>; cancel: () => void; userId?: string };
  private consentEpoch = 0;

  setAIConsentHandler(request: () => Promise<boolean>, cancel: () => void, userId?: string): () => void {
    this.invalidateAIConsent();
    const scope = { request, cancel, userId };
    this.consentScope = scope;
    return () => {
      if (this.consentScope === scope) {
        this.invalidateAIConsent();
        this.consentScope = undefined;
      }
    };
  }
  invalidateAIConsent(): void {
    this.consentEpoch++;
    this.consentScope?.cancel();
  }
  async aiDataSharing(): Promise<AiDataSharingState> {
    const userId = this.consentScope?.userId;
    const state = await this.request<AiDataSharingState>("GET", "/privacy/ai-sharing");
    if (userId && state.user_id !== userId)
      throw new ApiClientError(
        "conflict",
        "Your account changed. Reload this workspace before managing AI permission.",
        409,
      );
    return state;
  }
  allowAIDataSharing(version: string, expectedUserId: string): Promise<AiDataSharingState> {
    return this.request("POST", "/privacy/ai-sharing/consent", {
      body: { policy_version: version, expected_user_id: expectedUserId },
    });
  }
  withdrawAIDataSharing(expectedUserId: string): Promise<AiDataSharingState> {
    return this.request("DELETE", "/privacy/ai-sharing/consent", {
      body: { stop_my_agent_work: true, expected_user_id: expectedUserId },
    });
  }

  private readonly removedMessages = new Map<string, Set<string>>();
  noteMessageRemoved(roomId: string, messageId: string): void {
    const ids = this.removedMessages.get(roomId) ?? new Set<string>();
    ids.add(messageId);
    this.removedMessages.set(roomId, ids);
  }
  messageForDisplay(message: Message): Message {
    if (isRemovedMessage(message)) this.noteMessageRemoved(message.room_id, message.id);
    return this.removedMessages.get(message.room_id)?.has(message.id) ? removedMessage(message) : message;
  }
  async messageVisibility(roomId: string, messageIds: string[]): Promise<string[]> {
    const result = await this.request<{ removed_message_ids: string[] }>(
      "POST",
      `/rooms/${encodeURIComponent(roomId)}/messages/visibility`,
      { body: { message_ids: messageIds } },
    );
    for (const id of result.removed_message_ids) this.noteMessageRemoved(roomId, id);
    return result.removed_message_ids;
  }
  async reconcileMessages(roomId: string, messageIds: string[]): Promise<MessageReconciliationV1> {
    const result = MessageReconciliationV1Schema.safeParse(
      await this.request<unknown>("POST", `/rooms/${encodeURIComponent(roomId)}/messages/reconcile`, {
        body: { version: 1, message_ids: messageIds },
      }),
    );
    const requested = new Set(messageIds);
    if (
      !result.success ||
      result.data.states.length !== requested.size ||
      new Set(result.data.states.map((state) => state.id)).size !== requested.size ||
      result.data.states.some((state) => !requested.has(state.id))
    ) {
      throw new ApiClientError(
        "unknown",
        "Message reconciliation returned an incomplete or invalid response. Retry message sync.",
        502,
      );
    }
    for (const state of result.data.states) if (state.status === "removed") this.noteMessageRemoved(roomId, state.id);
    if (result.data.states.some((state) => state.status === "unavailable")) {
      throw new ApiClientError("not_found", "Some cached messages are unavailable. Retry message sync.", 404);
    }
    return result.data;
  }

  private readonly baseUrl: string;
  /** Origin root for auth endpoints (`/auth/*`), i.e. baseUrl without `/api/v1`. */
  private readonly authBaseUrl: string;
  private readonly credentials: RequestCredentials;
  private readonly fetchOverride?: typeof fetch;
  private readonly tokenProvider?: ApiClientOptions["tokenProvider"];

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "/api/v1").replace(/\/$/, "");
    this.authBaseUrl = this.baseUrl.replace(/\/api\/v1$/, "");
    this.credentials = options.credentials ?? "include";
    this.fetchOverride = options.fetch;
    this.tokenProvider = options.tokenProvider;
  }

  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const scope = this.consentScope;
    const epoch = this.consentEpoch;
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = await this.tokenProvider?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey !== undefined) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    // Resolve the global fetch lazily so test interceptors (MSW) that replace
    // globalThis.fetch after construction are honored.
    const fetchImpl = this.fetchOverride ?? globalThis.fetch;
    const init: RequestInit = {
      method,
      headers,
      credentials: this.credentials,
      redirect: "error",
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    };
    const execute = async (allowConsent: boolean): Promise<T> => {
      let response: Response;
      try {
        response = await fetchImpl(`${this.baseUrl}${path}`, init);
      } catch (cause) {
        throw new ApiClientError("network_error", `Network request failed: ${String(cause)}`, 0);
      }
      const json: unknown = parseResponse(await response.text());
      if (!response.ok) {
        const envelope = (
          json as { error?: { code?: ApiErrorCode; message?: string; details?: Record<string, unknown> } } | undefined
        )?.error;
        if (response.status === 401) this.invalidateAIConsent();
        if (
          allowConsent &&
          response.status === 428 &&
          envelope?.code === "ai_consent_required" &&
          scope &&
          scope === this.consentScope &&
          epoch === this.consentEpoch
        ) {
          const identity = scope.userId ?? (await this.getSession()).user.id;
          if (await scope.request()) {
            // Cookies and native connection tokens may change while a dialog is open.
            const current = await this.getSession();
            if (
              scope !== this.consentScope ||
              epoch !== this.consentEpoch ||
              current.user.id !== identity ||
              token !== (await this.tokenProvider?.())
            ) {
              throw new ApiClientError(
                "conflict",
                "Your account changed. Start this action again in your current workspace.",
                409,
              );
            }
            return execute(false);
          }
        }
        throw new ApiClientError(
          envelope?.code ?? "unknown",
          envelope?.message ?? response.statusText,
          response.status,
          envelope?.details ?? {},
        );
      }
      return json as T;
    };
    return execute(!path.startsWith("/privacy/"));
  }

  reportMessage(messageId: string, reason: string, key: string): Promise<ContentReport> {
    return this.request("POST", `/messages/${encodeURIComponent(messageId)}/report`, {
      body: { reason },
      idempotencyKey: key,
    });
  }
  myContentReports(before?: string): Promise<{ reports: ContentReport[]; next_before?: string | null }> {
    return this.request("GET", `/moderation/my-reports${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  }
  contentReports(before?: string): Promise<{ reports: ContentReport[]; next_before: string | null }> {
    return this.request("GET", `/moderation/reports${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  }
  resolveContentReport(id: string, action: "remove" | "dismiss", note: string, key: string): Promise<ContentReport> {
    return this.request("POST", `/moderation/reports/${encodeURIComponent(id)}/resolve`, {
      body: { action, note },
      idempotencyKey: key,
    });
  }
  contentRules(): Promise<ContentRules> {
    return this.request("GET", "/moderation/rules");
  }
  saveContentRules(blocked_phrases: string[], version: string, key: string): Promise<ContentRules> {
    return this.request("PUT", "/moderation/rules", { body: { blocked_phrases, version }, idempotencyKey: key });
  }
  moderationMembers(): Promise<{ members: ModerationMember[] }> {
    return this.request("GET", "/moderation/members");
  }
  suspendMember(
    id: string,
    suspended: boolean,
    reason: string,
    key: string,
  ): Promise<{ user_id: string; suspended: boolean; execution_notice: string }> {
    return this.request("POST", `/moderation/members/${encodeURIComponent(id)}/suspension`, {
      body: { suspended, reason },
      idempotencyKey: key,
    });
  }

  bootstrap(): Promise<BootstrapResponse> {
    return this.request<BootstrapResponse>("GET", "/bootstrap");
  }

  agentHistory(agentId: string, options: Partial<AgentHistoryQuery> = {}): Promise<AgentHistoryPage> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) if (value !== undefined) query.set(key, String(value));
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/history?${query}`);
  }
  agentHistoryRun(
    agentId: string,
    runId: string,
    options: Partial<AgentHistoryEventsQuery> = {},
  ): Promise<AgentHistoryDetail> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) if (value !== undefined) query.set(key, String(value));
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/history/${encodeURIComponent(runId)}?${query}`);
  }

  /** Non-secret identity for scoping local drafts to this server. */
  getStorageScope(): string {
    return new URL(this.baseUrl, globalThis.location?.href ?? "http://localhost/").href;
  }

  createProject(
    body: { name: string; default_workspace?: string | null },
    key: string,
  ): Promise<{ project: BootstrapResponse["projects"][number] }> {
    return this.request("POST", "/projects", { body, idempotencyKey: key });
  }
  updateProject(
    id: string,
    body: { name?: string; default_workspace?: string | null },
    key: string,
  ): Promise<{ project: BootstrapResponse["projects"][number] }> {
    return this.request("PATCH", `/projects/${encodeURIComponent(id)}`, { body, idempotencyKey: key });
  }
  listGoals(projectId: string): Promise<{ goals: Goal[] }> {
    return this.request("GET", `/goals?project_id=${encodeURIComponent(projectId)}`);
  }
  getGoal(id: string): Promise<{ goal: Goal }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}`);
  }
  createGoal(body: CreateGoalRequest, key: string): Promise<{ goal: Goal }> {
    return this.request("POST", "/goals", { body, idempotencyKey: key });
  }
  createAutonomousGoal(
    body: CreateAutonomousGoalRequest,
    key: string,
  ): Promise<{ goal: Goal; automation: GoalAutomation }> {
    return this.request("POST", "/autonomous-goals", { body, idempotencyKey: key });
  }
  getGoalAutomation(id: string): Promise<{ automation: GoalAutomation | null }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}/automation`);
  }
  getGoalRelease(id: string): Promise<{ release: ProductRelease | null }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}/release`);
  }
  getGoalApplicationPublication(id: string): Promise<{ publication: ApplicationPublicationView | null }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}/application-publication`);
  }
  stopGoalApplicationPublication(id: string, key: string): Promise<{ publication: ApplicationPublicationView | null }> {
    return this.request("POST", `/goals/${encodeURIComponent(id)}/application-publication/stop`, {
      idempotencyKey: key,
    });
  }
  goalAction(id: string, action: "pause" | "resume" | "cancel" | "reconcile", key: string): Promise<unknown> {
    return this.request("POST", `/goals/${encodeURIComponent(id)}/${action}`, { idempotencyKey: key });
  }
  listPlans(id: string): Promise<{ plans: Plan[] }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}/plans`);
  }
  proposePlan(id: string, body: ProposePlanRequest, key: string): Promise<{ plan: Plan }> {
    return this.request("POST", `/goals/${encodeURIComponent(id)}/plans`, { body, idempotencyKey: key });
  }
  planAction(id: string, action: "accept" | "reject", key: string): Promise<{ plan: Plan; task_ids?: string[] }> {
    return this.request("POST", `/plans/${encodeURIComponent(id)}/${action}`, { idempotencyKey: key });
  }
  listCheckpoints(id: string): Promise<{ checkpoints: Checkpoint[] }> {
    return this.request("GET", `/goals/${encodeURIComponent(id)}/checkpoints`);
  }
  goalAuditExport(id: string, signing?: "ed25519-v1"): Promise<{ export: unknown }> {
    return this.request(
      "GET",
      `/goals/${encodeURIComponent(id)}/audit-bundle/export${signing ? "?signing=ed25519-v1" : ""}`,
    );
  }
  listDecisions(roomId: string): Promise<{ decisions: DecisionRecord[] }> {
    return this.request("GET", `/rooms/${encodeURIComponent(roomId)}/decisions`);
  }
  listHandoffs(roomId: string): Promise<{ handoffs: HandoffRecord[] }> {
    return this.request("GET", `/rooms/${encodeURIComponent(roomId)}/handoffs`);
  }
  listBlockers(roomId: string): Promise<{ blockers: BlockerRecord[] }> {
    return this.request("GET", `/rooms/${encodeURIComponent(roomId)}/blockers`);
  }
  createDecision(roomId: string, body: CreateDecisionRequest, key: string): Promise<{ decision: DecisionRecord }> {
    return this.request("POST", `/rooms/${encodeURIComponent(roomId)}/decisions`, { body, idempotencyKey: key });
  }
  createHandoff(roomId: string, body: CreateHandoffRequest, key: string): Promise<{ handoff: HandoffRecord }> {
    return this.request("POST", `/rooms/${encodeURIComponent(roomId)}/handoffs`, { body, idempotencyKey: key });
  }
  createBlocker(roomId: string, body: CreateBlockerRequest, key: string): Promise<{ blocker: BlockerRecord }> {
    return this.request("POST", `/rooms/${encodeURIComponent(roomId)}/blockers`, { body, idempotencyKey: key });
  }
  updateDecision(id: string, body: UpdateDecisionRequest, key: string): Promise<unknown> {
    return this.request("PATCH", `/decisions/${encodeURIComponent(id)}`, { body, idempotencyKey: key });
  }
  updateHandoff(id: string, body: UpdateHandoffRequest, key: string): Promise<unknown> {
    return this.request("PATCH", `/handoffs/${encodeURIComponent(id)}`, { body, idempotencyKey: key });
  }
  updateBlocker(id: string, body: UpdateBlockerRequest, key: string): Promise<unknown> {
    return this.request("PATCH", `/blockers/${encodeURIComponent(id)}`, { body, idempotencyKey: key });
  }
  listDependencies(id: string): Promise<{ dependencies: TaskDependency[] }> {
    return this.request("GET", `/tasks/${encodeURIComponent(id)}/dependencies`);
  }
  createDependency(id: string, body: CreateDependencyRequest, key: string): Promise<unknown> {
    return this.request("POST", `/tasks/${encodeURIComponent(id)}/dependencies`, { body, idempotencyKey: key });
  }
  deleteDependency(id: string, dependencyId: string, key: string): Promise<unknown> {
    return this.request("DELETE", `/tasks/${encodeURIComponent(id)}/dependencies/${encodeURIComponent(dependencyId)}`, {
      idempotencyKey: key,
    });
  }
  listLeases(projectId: string): Promise<{ leases: FileLease[] }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/leases`);
  }
  installSkill(body: InstallSkillRequest, key: string): Promise<{ skill: SkillInstall }> {
    return this.request("POST", "/skills/install", { body, idempotencyKey: key });
  }
  listDevices(): Promise<{ devices: Device[] }> {
    return this.request("GET", "/devices");
  }
  createLogicalAgent(
    configuration: LogicalAgentConfigurationV1,
    requestKey: string,
  ): Promise<{ agent: Agent; configuration: LogicalAgentConfigurationRecordV1 }> {
    return this.request("POST", "/agents", {
      body: { version: 1, request_key: requestKey, configuration },
      idempotencyKey: requestKey,
    });
  }
  async getAgentConfiguration(agentId: string): Promise<{ configuration: LogicalAgentConfigurationRecordV1 }> {
    const result = await this.request<{ configuration: unknown }>(
      "GET",
      `/agents/${encodeURIComponent(agentId)}/configuration`,
    );
    return { configuration: LogicalAgentConfigurationRecordV1Schema.parse(result.configuration) };
  }
  async putAgentConfiguration(
    agentId: string,
    expectedRevision: number,
    configuration: LogicalAgentConfigurationV1,
  ): Promise<{ configuration: LogicalAgentConfigurationRecordV1 }> {
    const result = await this.request<{ configuration: unknown }>(
      "PUT",
      `/agents/${encodeURIComponent(agentId)}/configuration`,
      { body: { version: 1, expected_revision: expectedRevision, configuration } },
    );
    return { configuration: LogicalAgentConfigurationRecordV1Schema.parse(result.configuration) };
  }
  async getProjectSquad(projectId: string): Promise<{ squad: ProjectSquadV1 }> {
    const result = await this.request<{ squad: unknown }>("GET", `/projects/${encodeURIComponent(projectId)}/squad`);
    return { squad: ProjectSquadV1Schema.parse(result.squad) };
  }
  async putProjectSquad(
    projectId: string,
    expectedRevision: number,
    agentIds: string[],
  ): Promise<{ squad: ProjectSquadV1 }> {
    const result = await this.request<{ squad: unknown }>("PUT", `/projects/${encodeURIComponent(projectId)}/squad`, {
      body: { version: 1, expected_revision: expectedRevision, agent_ids: agentIds },
    });
    return { squad: ProjectSquadV1Schema.parse(result.squad) };
  }
  getProjectAuthorization(projectId: string): Promise<{ authorization: ProjectAuthorizationV1 }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/authorization`);
  }
  putProjectAuthorization(
    projectId: string,
    body: UpdateProjectAuthorizationRequest,
  ): Promise<{ authorization: ProjectAuthorizationV1 }> {
    return this.request("PUT", `/projects/${encodeURIComponent(projectId)}/authorization`, { body });
  }
  revokeProjectAuthorization(
    projectId: string,
    expectedVersion: number,
  ): Promise<{ authorization: ProjectAuthorizationV1 }> {
    return this.request("POST", `/projects/${encodeURIComponent(projectId)}/authorization/revoke`, {
      body: { expected_version: expectedVersion },
    });
  }
  listProjectDecisions(projectId: string): Promise<{ decisions: ProjectDecisionV1[] }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/decisions`);
  }
  recordProjectDecision(
    projectId: string,
    body: RecordProjectDecisionRequest,
  ): Promise<{ decision: ProjectDecisionV1; replayed: boolean }> {
    return this.request("POST", `/projects/${encodeURIComponent(projectId)}/decisions`, { body });
  }
  listProjectIdeas(projectId: string): Promise<{ ideas: ProjectIdeaV1[] }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/ideas`);
  }
  createProjectIdea(
    projectId: string,
    body: CreateProjectIdeaRequest,
  ): Promise<{ idea: ProjectIdeaV1; disagreements: IdeaDisagreementV1[]; messages: IdeaMessageV1[] }> {
    return this.request("POST", `/projects/${encodeURIComponent(projectId)}/ideas`, { body });
  }
  getIdeaDetail(ideaId: string): Promise<{
    idea: ProjectIdeaV1;
    disagreements: IdeaDisagreementV1[];
    messages: IdeaMessageV1[];
    requirements: ProjectRequirementV1[];
  }> {
    return this.request("GET", `/ideas/${encodeURIComponent(ideaId)}`);
  }
  postIdeaMessage(
    ideaId: string,
    body: { body: string; advance_round?: boolean },
  ): Promise<{ idea: ProjectIdeaV1; message: IdeaMessageV1 | null; paused_at_max_rounds: boolean }> {
    return this.request("POST", `/ideas/${encodeURIComponent(ideaId)}/messages`, { body });
  }
  pauseIdea(ideaId: string): Promise<{ idea: ProjectIdeaV1 }> {
    return this.request("POST", `/ideas/${encodeURIComponent(ideaId)}/pause`);
  }
  convergeIdea(ideaId: string): Promise<{ idea: ProjectIdeaV1 }> {
    return this.request("POST", `/ideas/${encodeURIComponent(ideaId)}/converge`);
  }
  resolveIdeaDisagreement(
    ideaId: string,
    disagreementId: string,
    body: ResolveIdeaDisagreementRequest,
  ): Promise<{ disagreement: IdeaDisagreementV1; idea: ProjectIdeaV1 }> {
    return this.request(
      "POST",
      `/ideas/${encodeURIComponent(ideaId)}/disagreements/${encodeURIComponent(disagreementId)}/resolve`,
      { body },
    );
  }
  materializeIdea(
    ideaId: string,
    body: MaterializeIdeaRequest = { decider_kind: "user" },
  ): Promise<{ idea: ProjectIdeaV1; requirements: ProjectRequirementV1[]; tasks: Task[]; replayed: boolean }> {
    return this.request("POST", `/ideas/${encodeURIComponent(ideaId)}/materialize`, { body });
  }
  listProjectRequirements(projectId: string): Promise<{ requirements: ProjectRequirementV1[] }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/requirements`);
  }
  getUnifiedInbox(): Promise<InboxResponseV1> {
    return this.request("GET", "/inbox");
  }
  getProjectRequirementsProgress(projectId: string): Promise<{
    project_id: string;
    requirements: RequirementWithVerificationV1[];
    open_disagreements_count: number;
  }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/requirements/progress`);
  }
  acceptRequirement(requirementId: string): Promise<{ requirement: RequirementWithVerificationV1 }> {
    return this.request("POST", `/requirements/${encodeURIComponent(requirementId)}/accept`);
  }
  listLiveDeployments(projectId: string): Promise<{
    deployments: Array<{
      id: string;
      target_environment: string;
      deployed_commit_sha: string;
      expected_release_id: string;
      expected_artifact_digest: string;
      status: "triggered" | "healthy_verified" | "version_mismatch" | "version_unproven" | "failed" | "rolled_back";
      business_acceptance: {
        outcome: "accepted" | "rejected";
        accepted_by_user_id: string;
        accepted_at: string;
      } | null;
      updated_at: string;
    }>;
  }> {
    return this.request("GET", `/projects/${encodeURIComponent(projectId)}/live-deployments`);
  }
  submitLiveBusinessAcceptance(
    projectId: string,
    deploymentId: string,
    body: { outcome: "accepted" | "rejected"; notes?: string; checklist: Array<{ item: string; passed: boolean }> },
  ): Promise<{ deployment: unknown }> {
    return this.request(
      "POST",
      `/projects/${encodeURIComponent(projectId)}/live-deployments/${encodeURIComponent(deploymentId)}/business-acceptance`,
      { body },
    );
  }
  escalateTaskToIdea(
    taskId: string,
    reason: string,
  ): Promise<{ idea: ProjectIdeaV1; disagreement: IdeaDisagreementV1 }> {
    return this.request("POST", `/tasks/${encodeURIComponent(taskId)}/escalate-to-idea`, { body: { reason } });
  }
  escalateRequirementToIdea(
    requirementId: string,
    reason: string,
  ): Promise<{ idea: ProjectIdeaV1; disagreement: IdeaDisagreementV1 }> {
    return this.request("POST", `/requirements/${encodeURIComponent(requirementId)}/escalate-to-idea`, {
      body: { reason },
    });
  }
  async getComputerAdmission(computerId: string): Promise<{ admission: ComputerAdmissionV1 }> {
    const result = await this.request<{ admission: unknown }>(
      "GET",
      `/computers/${encodeURIComponent(computerId)}/admission`,
    );
    return { admission: ComputerAdmissionV1Schema.parse(result.admission) };
  }
  async putComputerAdmission(
    computerId: string,
    expectedRevision: number,
    state: ComputerAdmissionV1["state"],
  ): Promise<{ admission: ComputerAdmissionV1 }> {
    const result = await this.request<{ admission: unknown }>(
      "PUT",
      `/computers/${encodeURIComponent(computerId)}/admission`,
      { body: { version: 1, expected_revision: expectedRevision, state } },
    );
    return { admission: ComputerAdmissionV1Schema.parse(result.admission) };
  }
  getSchedulingPolicy<K extends SchedulingPolicyKind>(kind: K, id: string): Promise<SchedulingPolicyResponse<K>> {
    const resource = { project: "projects", agent: "agents", computer: "computers" }[kind];
    return this.request("GET", `/${resource}/${encodeURIComponent(id)}/scheduling-policy`);
  }
  putSchedulingPolicy<K extends SchedulingPolicyKind>(
    kind: K,
    id: string,
    expectedRevision: number,
    policy: SchedulingPolicyByKind[K],
  ): Promise<SchedulingPolicyResponse<K>> {
    const resource = { project: "projects", agent: "agents", computer: "computers" }[kind];
    return this.request("PUT", `/${resource}/${encodeURIComponent(id)}/scheduling-policy`, {
      body: { version: 1, expected_revision: expectedRevision, policy },
    });
  }
  registerAgent(computerId: string, body: CreateComputerInstanceRequest, key: string): Promise<unknown> {
    return this.request("POST", `/computers/${encodeURIComponent(computerId)}/instances`, {
      body,
      idempotencyKey: key,
    });
  }
  setAgentProject(id: string, projectId: string | null, key: string): Promise<{ agent_instance: AgentInstance }> {
    return this.request("PATCH", `/agent-instances/${encodeURIComponent(id)}/project`, {
      body: { project_id: projectId },
      idempotencyKey: key,
    });
  }
  claimAgentInstance(id: string, projectId: string, key?: string): Promise<{ agent_instance: AgentInstance }> {
    return this.request("POST", `/agent-instances/${encodeURIComponent(id)}/claim`, {
      body: { project_id: projectId },
      ...(key ? { idempotencyKey: key } : {}),
    });
  }
  releaseAgentInstance(id: string, key?: string): Promise<{ agent_instance: AgentInstance }> {
    return this.request("POST", `/agent-instances/${encodeURIComponent(id)}/release`, {
      ...(key ? { idempotencyKey: key } : {}),
    });
  }
  cloneProjectInstance(
    projectId: string,
    body: { source_instance_id: string; workspace_root?: string },
  ): Promise<{ agent_instance: AgentInstance }> {
    return this.request("POST", `/projects/${encodeURIComponent(projectId)}/team/clone-instance`, { body });
  }
  provisionProjectTeam(
    projectId: string,
    members: ProvisionTeamMemberRequest[],
  ): Promise<{ agents: Agent[]; agent_instances: AgentInstance[]; squad?: ProjectSquadV1 }> {
    return this.request("POST", `/projects/${encodeURIComponent(projectId)}/team/provision`, {
      body: { members },
    });
  }
  listTeamPresets(): Promise<{ presets: TeamPresetV1[] }> {
    return this.request("GET", "/team-presets");
  }
  updateAgentInstance(
    id: string,
    body: PatchAgentInstanceRequest,
    key?: string,
  ): Promise<{ agent_instance: AgentInstance }> {
    return this.request("PATCH", `/agent-instances/${encodeURIComponent(id)}`, {
      body,
      ...(key ? { idempotencyKey: key } : {}),
    });
  }
  setAgentEnabled(id: string, enabled: boolean, key: string): Promise<unknown> {
    return this.request("PATCH", `/agent-instances/${encodeURIComponent(id)}`, {
      body: { enabled },
      idempotencyKey: key,
    });
  }
  deleteComputer(id: string, key: string): Promise<{ deleted: boolean; id: string }> {
    return this.request("DELETE", `/computers/${encodeURIComponent(id)}`, { idempotencyKey: key });
  }
  deleteAgent(id: string, key: string): Promise<{ deleted: boolean; id: string }> {
    return this.request("DELETE", `/agents/${encodeURIComponent(id)}`, { idempotencyKey: key });
  }
  deleteAgentInstance(id: string, key: string): Promise<{ deleted: boolean; id: string }> {
    return this.request("DELETE", `/agent-instances/${encodeURIComponent(id)}`, { idempotencyKey: key });
  }
  setAgentWorktreeBase(id: string, body: WorktreeBaseConfiguration): Promise<{ agent_instance: AgentInstance }> {
    return this.request("PATCH", `/agent-instances/${encodeURIComponent(id)}/worktree-workspace-base`, { body });
  }
  clearAgentWorktreeBase(id: string): Promise<{ agent_instance: AgentInstance }> {
    return this.request("DELETE", `/agent-instances/${encodeURIComponent(id)}/worktree-workspace-base`);
  }
  createPairing(
    platform: DevicePlatform,
    key: string,
  ): Promise<{ code: string; pairing: { id?: string; expires_at: string } }> {
    return this.request("POST", "/devices/pairings", { body: { intended_platform: platform }, idempotencyKey: key });
  }
  getPairingStatus(id: string): Promise<{ pairing: PairingCode; device: Device | null }> {
    return this.request("GET", `/devices/pairings/${encodeURIComponent(id)}`);
  }
  revokeDevice(id: string, key: string): Promise<unknown> {
    return this.request("POST", `/devices/${encodeURIComponent(id)}/revoke`, { idempotencyKey: key });
  }
  enrollDevice(id: string, key: string): Promise<{ device_id: string; computer_id: string; created: boolean }> {
    return this.request("POST", `/devices/${encodeURIComponent(id)}/enroll`, { body: {}, idempotencyKey: key });
  }
  async downloadArtifact(id: string): Promise<Blob> {
    const headers: Record<string, string> = {};
    const token = await this.tokenProvider?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await (this.fetchOverride ?? globalThis.fetch)(
      `${this.baseUrl}/artifacts/${encodeURIComponent(id)}/content`,
      { headers, credentials: this.credentials, redirect: "error" },
    );
    if (!response.ok)
      throw new ApiClientError(
        "unknown",
        "Unable to download artifact. It may be unavailable or your session may have expired.",
        response.status,
      );
    return response.blob();
  }

  getSchedulerObservations(projectId: string): Promise<SchedulerObservationsV1> {
    return this.request<SchedulerObservationsV1>(
      "GET",
      `/projects/${encodeURIComponent(projectId)}/scheduler-observations`,
    );
  }

  async getProjectControlView(
    projectId: string,
    options: ProjectControlViewOptions = {},
  ): Promise<ProjectControlViewV1> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.after !== undefined) params.set("after", options.after);
    if (options.capacity !== undefined) params.set("capacity", String(options.capacity));
    const query = params.toString();
    return ProjectControlViewV1Schema.parse(
      await this.request<unknown>(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/control-view${query ? `?${query}` : ""}`,
      ),
    );
  }

  listTasks(projectId: string, options: { q?: string; limit?: number } = {}): Promise<TasksResponse> {
    const params = new URLSearchParams({ project_id: projectId });
    if (options.q !== undefined) params.set("q", options.q);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    return this.request<TasksResponse>("GET", `/tasks?${params}`);
  }

  getTask(taskId: string): Promise<TaskSnapshot> {
    return this.request<TaskSnapshot>("GET", `/tasks/${encodeURIComponent(taskId)}`);
  }

  async getTaskDelegationTree(taskId: string): Promise<TaskDelegationTreeV1> {
    return TaskDelegationTreeV1Schema.parse(
      await this.request<unknown>("GET", `/tasks/${encodeURIComponent(taskId)}/delegation-tree`),
    );
  }

  createTask(body: CreateTaskRequest, idempotencyKey: string): Promise<CreateTaskResponse> {
    return this.request<CreateTaskResponse>("POST", "/tasks", { body, idempotencyKey });
  }

  markReady(taskId: string, idempotencyKey: string): Promise<{ task: Task }> {
    return this.request<{ task: Task }>("POST", `/tasks/${encodeURIComponent(taskId)}/ready`, {
      idempotencyKey,
    });
  }

  assignTask(taskId: string, body: AssignRequest, idempotencyKey: string): Promise<AssignResponse> {
    return this.request<AssignResponse>("POST", `/tasks/${encodeURIComponent(taskId)}/assign`, {
      body,
      idempotencyKey,
    });
  }

  retryTask(taskId: string, body: RetryRequest, idempotencyKey: string): Promise<RetryResponse> {
    return this.request<RetryResponse>("POST", `/tasks/${encodeURIComponent(taskId)}/retry`, {
      body,
      idempotencyKey,
    });
  }

  reviewTask(
    taskId: string,
    body: ReviewRequest & { base_version?: number },
    idempotencyKey: string,
  ): Promise<{ task: Task }> {
    return this.request<{ task: Task }>("POST", `/tasks/${encodeURIComponent(taskId)}/review`, {
      body,
      idempotencyKey,
    });
  }

  async listTaskAgentReviews(taskId: string): Promise<{ reviews: TaskAgentReviewViewV1[] }> {
    const result = await this.request<{ reviews: unknown[] }>(
      "GET",
      `/tasks/${encodeURIComponent(taskId)}/agent-reviews`,
    );
    const reviews = result.reviews.map((review) => TaskAgentReviewViewV1Schema.parse(review));
    if (reviews.some((review) => review.source_task_id !== taskId))
      throw new Error("Agent feedback belongs to another source task.");
    return { reviews };
  }

  async createTaskAgentReview(
    taskId: string,
    body: CreateTaskAgentReviewRequestV1,
    idempotencyKey: string,
  ): Promise<{ review: TaskAgentReviewV1 }> {
    const result = await this.request<{ review: unknown }>(
      "POST",
      `/tasks/${encodeURIComponent(taskId)}/agent-reviews`,
      { body, idempotencyKey },
    );
    const review = TaskAgentReviewV1Schema.parse(result.review);
    if (
      review.source_task_id !== taskId ||
      review.source_run_id !== body.source_run_id ||
      review.reviewer_agent_id !== body.reviewer_agent_id
    )
      throw new Error("Agent feedback does not match the requested source and reviewer.");
    return { review };
  }

  requestTaskAgentReviewChanges(
    taskId: string,
    reviewId: string,
    body: ApplyTaskAgentReviewRequestV1,
    idempotencyKey: string,
  ): Promise<{ task: Task }> {
    return this.request(
      "POST",
      `/tasks/${encodeURIComponent(taskId)}/agent-reviews/${encodeURIComponent(reviewId)}/request-changes`,
      { body, idempotencyKey },
    );
  }

  async listMessages(roomId: string, options: MessagePageOptions = {}): Promise<MessagesResponse> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.before !== undefined) params.set("before", options.before);
    if (options.after !== undefined) params.set("after", options.after);
    if (options.thread_root_id !== undefined) params.set("thread_root_id", options.thread_root_id);
    if (options.q !== undefined) params.set("q", options.q);
    const query = params.toString();
    const response = await this.request<MessagesResponse>(
      "GET",
      `/rooms/${encodeURIComponent(roomId)}/messages${query ? `?${query}` : ""}`,
    );
    return { ...response, messages: response.messages.map((message) => this.messageForDisplay(message)) };
  }

  listChannels(projectId: string): Promise<{ channels: Channel[] }> {
    return this.request("GET", `/channels?project_id=${encodeURIComponent(projectId)}`);
  }
  listDiscussions(goalId: string): Promise<{ discussions: Discussion[] }> {
    return this.request("GET", `/goals/${encodeURIComponent(goalId)}/discussions`);
  }
  startDiscussion(goalId: string, body: StartDiscussionRequest, key: string): Promise<{ discussion: Discussion }> {
    return this.request("POST", `/goals/${encodeURIComponent(goalId)}/discussions`, { body, idempotencyKey: key });
  }
  cancelDiscussion(id: string, key: string): Promise<{ discussion: Discussion }> {
    return this.request("POST", `/discussions/${encodeURIComponent(id)}/cancel`, { idempotencyKey: key });
  }
  proposeDiscussionPlan(id: string, key: string): Promise<{ discussion: Discussion; plan: Plan }> {
    return this.request("POST", `/discussions/${encodeURIComponent(id)}/propose-plan`, { idempotencyKey: key });
  }
  createChannel(body: CreateChannelRequest, key: string): Promise<{ channel: Channel }> {
    return this.request("POST", "/channels", { body, idempotencyKey: key });
  }
  listMembers(): Promise<{ members: Member[] }> {
    return this.request("GET", "/members");
  }
  listNotifications(options: NotificationPageOptions = {}): Promise<NotificationsResponse> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.before !== undefined) params.set("before", options.before);
    return this.request("GET", `/notifications${params.size ? `?${params}` : ""}`);
  }
  readNotification(id: string, key: string): Promise<{ notification: Notification; unread_count?: number }> {
    return this.request("POST", `/notifications/${encodeURIComponent(id)}/read`, { idempotencyKey: key });
  }
  getRoom(roomId: string): Promise<{ room: Room }> {
    return this.request("GET", `/rooms/${encodeURIComponent(roomId)}`);
  }
  async getMessage(roomId: string, messageId: string): Promise<{ message: Message }> {
    const result = await this.request<{ message: Message }>(
      "GET",
      `/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
    );
    return { message: this.messageForDisplay(result.message) };
  }
  listDaemons(): Promise<{ daemons: DaemonPresence[] }> {
    return this.request("GET", "/daemons");
  }

  sendMessage(roomId: string, body: SendMessageRequest, idempotencyKey: string): Promise<{ message: Message }> {
    return this.request<{ message: Message }>("POST", `/rooms/${encodeURIComponent(roomId)}/messages`, {
      body,
      idempotencyKey,
    });
  }

  listAssistantTurns(roomId: string, threadRootId?: string): Promise<{ turns: AssistantTurn[] }> {
    const query = threadRootId ? `?thread_root_id=${encodeURIComponent(threadRootId)}` : "";
    return this.request("GET", `/rooms/${encodeURIComponent(roomId)}/assistant-turns${query}`);
  }

  sendToAssistant(
    roomId: string,
    body: SendAssistantTurnRequest,
    key: string,
  ): Promise<{ turn: AssistantTurn; message: Message }> {
    return this.request("POST", `/rooms/${encodeURIComponent(roomId)}/assistant-turns`, { body, idempotencyKey: key });
  }

  assistantTurnAction(id: string, action: "cancel" | "retry", key: string): Promise<{ turn: AssistantTurn }> {
    return this.request("POST", `/assistant-turns/${encodeURIComponent(id)}/${action}`, { idempotencyKey: key });
  }

  getRun(runId: string): Promise<RunResponse> {
    return this.request<RunResponse>("GET", `/runs/${encodeURIComponent(runId)}`);
  }

  getRunUsage(runId: string): Promise<{ usage: RunUsage | null }> {
    return this.request("GET", `/runs/${encodeURIComponent(runId)}/usage`);
  }

  listComputerRuntimes(computerId: string): Promise<ComputerRuntimesResponse> {
    return this.request<ComputerRuntimesResponse>("GET", `/computers/${encodeURIComponent(computerId)}/runtimes`);
  }

  refreshComputerCliDiscovery(computerId: string): Promise<CliDiscoveryRefreshResponse> {
    return this.request<CliDiscoveryRefreshResponse>(
      "POST",
      `/computers/${encodeURIComponent(computerId)}/cli-discovery/refresh`,
    );
  }

  verifyComputerCliConnection(
    computerId: string,
    runtime: SingleTurnTextRuntimeId,
  ): Promise<CliVerifyConnectionResponse> {
    return this.request<CliVerifyConnectionResponse>(
      "POST",
      `/computers/${encodeURIComponent(computerId)}/cli-discovery/verify`,
      { body: { runtime } },
    );
  }

  listSkillInstalls(): Promise<SkillInstallsResponse> {
    return this.request<SkillInstallsResponse>("GET", "/skills");
  }

  searchOnlineSkills(query: string): Promise<{ skills: SkillSearchHit[] }> {
    return this.request("GET", `/skills/online?${new URLSearchParams({ q: query })}`);
  }

  previewSkill({ source, skill_id }: SkillRef): Promise<{ preview: SkillPreview }> {
    return this.request("GET", `/skills/online/preview?${new URLSearchParams({ source, skill_id })}`);
  }

  skillMachines(): Promise<{ machines: SkillMachine[] }> {
    return this.request("GET", "/skills/machines");
  }

  installOnlineSkill(body: CreateSkillRollout, key: string): Promise<{ rollout_id: string }> {
    return this.request("POST", "/skills/rollouts", { body, idempotencyKey: key });
  }

  skillRollouts(): Promise<{ rollouts: SkillRollout[] }> {
    return this.request("GET", "/skills/rollouts");
  }

  cancelSkillRollout(id: string, key: string): Promise<{ cancelled: number }> {
    return this.request("POST", `/skills/rollouts/${encodeURIComponent(id)}/cancel`, { body: {}, idempotencyKey: key });
  }

  cancelRun(runId: string, idempotencyKey: string): Promise<RunResponse> {
    return this.request<RunResponse>("POST", `/runs/${encodeURIComponent(runId)}/cancel`, {
      idempotencyKey,
    });
  }

  listApprovals(status = "pending"): Promise<ApprovalsResponse> {
    return this.request<ApprovalsResponse>("GET", `/approvals?status=${encodeURIComponent(status)}`);
  }

  requestExecutionApproval(
    taskId: string,
    body: { summary: string; risk: "low" | "medium" | "high" },
    key: string,
  ): Promise<{ approval: Approval }> {
    return this.request("POST", `/tasks/${encodeURIComponent(taskId)}/execution-approval`, {
      body,
      idempotencyKey: key,
    });
  }

  resolveApproval(
    approvalId: string,
    body: ResolveApprovalRequest,
    idempotencyKey: string,
  ): Promise<{ approval: Approval }> {
    return this.request<{ approval: Approval }>("POST", `/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      body,
      idempotencyKey,
    });
  }

  // Memory (#22): list/filter, detail, curation actions, and the accepted-only
  // context preview that surfaces ContextPack source-memory evidence.
  listMemories(filters: MemoryFilters = {}): Promise<MemoriesResponse> {
    const params = new URLSearchParams();
    if (filters.status) params.set("status", filters.status);
    if (filters.scope) params.set("scope", filters.scope);
    if (filters.tag) params.set("tag", filters.tag);
    if (filters.projectId) params.set("project_id", filters.projectId);
    if (filters.taskId) params.set("task_id", filters.taskId);
    if (filters.q !== undefined) params.set("q", filters.q);
    if (filters.limit !== undefined) params.set("limit", String(filters.limit));
    const qs = params.toString();
    return this.request<MemoriesResponse>("GET", `/memories${qs ? `?${qs}` : ""}`);
  }

  getMemory(memoryId: string): Promise<MemoryResponse> {
    return this.request<MemoryResponse>("GET", `/memories/${encodeURIComponent(memoryId)}`);
  }

  acceptMemory(memoryId: string, idempotencyKey: string): Promise<MemoryResponse> {
    return this.request<MemoryResponse>("POST", `/memories/${encodeURIComponent(memoryId)}/accept`, {
      idempotencyKey,
    });
  }

  rejectMemory(memoryId: string, idempotencyKey: string): Promise<MemoryResponse> {
    return this.request<MemoryResponse>("POST", `/memories/${encodeURIComponent(memoryId)}/reject`, {
      idempotencyKey,
    });
  }

  supersedeMemory(
    memoryId: string,
    body: ProposeMemoryRequest,
    idempotencyKey: string,
  ): Promise<SupersedeMemoryResponse> {
    return this.request<SupersedeMemoryResponse>("POST", `/memories/${encodeURIComponent(memoryId)}/supersede`, {
      body,
      idempotencyKey,
    });
  }

  getMemoryContext(projectId: string, taskId?: string): Promise<MemoryContextResponse> {
    const params = new URLSearchParams({ project_id: projectId });
    if (taskId) params.set("task_id", taskId);
    return this.request<MemoryContextResponse>("GET", `/memories/context?${params.toString()}`);
  }

  // Runs & Audit (#16): deterministic read-only task evidence bundle.
  getTaskAuditBundle(taskId: string): Promise<AuditBundleResponse> {
    return this.request<AuditBundleResponse>("GET", `/tasks/${encodeURIComponent(taskId)}/audit-bundle`);
  }

  getTaskAuditBundleExport(taskId: string, signing?: "ed25519-v1"): Promise<AuditBundleExportResponse> {
    return this.request<AuditBundleExportResponse>(
      "GET",
      `/tasks/${encodeURIComponent(taskId)}/audit-bundle/export${signing ? "?signing=ed25519-v1" : ""}`,
    );
  }

  // Auth (#34): session + logout hit `/auth/*` at the server origin root (NOT
  // `/api/v1`). The OAuth start/callback are browser navigations, not fetches
  // (see LoginPage). getSession throws ApiClientError(401) when unauthenticated.
  getSession(): Promise<SessionResponse> {
    return this.authRequest<SessionResponse>("GET", "/auth/session");
  }

  async logout(): Promise<void> {
    this.invalidateAIConsent();
    await this.authRequest<unknown>("POST", "/auth/logout");
  }

  private async authRequest<T>(method: string, path: string): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = await this.tokenProvider?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    const fetchImpl = this.fetchOverride ?? globalThis.fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${this.authBaseUrl}${path}`, {
        method,
        headers,
        credentials: this.credentials,
        redirect: "error",
      });
    } catch (cause) {
      throw new ApiClientError("network_error", `Network request failed: ${String(cause)}`, 0);
    }
    const text = await response.text();
    const json: unknown = parseResponse(text);
    if (!response.ok) {
      if (response.status === 401) this.invalidateAIConsent();
      const envelope = (json as { error?: { code?: ApiErrorCode; message?: string } } | undefined)?.error;
      throw new ApiClientError(envelope?.code ?? "unknown", envelope?.message ?? response.statusText, response.status);
    }
    return json as T;
  }
}

function parseResponse(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiClientError(
      "unknown",
      "The server returned an invalid response. Check the server address and try again.",
      0,
    );
  }
}

/** Filters for {@link ApiClient.listMemories}. */
export interface MemoryFilters {
  status?: string;
  scope?: string;
  tag?: string;
  projectId?: string;
  taskId?: string;
  q?: string;
  limit?: number;
}
