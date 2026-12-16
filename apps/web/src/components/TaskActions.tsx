import {
  isDispatchableWorkspaceCli,
  isSingleTurnTextRuntime,
  RuntimeModelIdSchema,
  type Approval,
  type Task,
  type ThinkingEffort,
} from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Bot, Monitor, RotateCcw, ShieldCheck, SlidersHorizontal, Sparkles } from "lucide-react";
import { useId, useState } from "react";

import { newIdempotencyKey } from "../api/idempotency.js";
import type { DaemonPresence } from "../api/types.js";
import { useApi, useCommands } from "../app/ApiContext.js";
import {
  formatExecutionSummary,
  instanceExecutionConfig,
  isRestrictedSingleTurnRuntime,
  modelGuideForRuntime,
} from "../app/agentPresets.js";
import { queryKeys } from "../app/queryKeys.js";
import { useDaemons } from "../app/useDaemons.js";
import { useProjectSquad } from "../app/useProjectSquad.js";
import { Button, Input, PresenceBadge, Select, Textarea } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import "../ui/work-management.css";

function isInstanceSingleTurn(
  instance: { runtime: string; computer_id: string },
  daemons: readonly DaemonPresence[] | undefined,
): boolean {
  const daemon = daemons?.find((item) => item.computer_id === instance.computer_id);
  const discoveryEntry = daemon?.cli_discovery?.entries.find((item) => item.id === instance.runtime);
  const advertisedRuntime = daemon?.runtimes.find((item) => item.runtime === instance.runtime);
  return isRestrictedSingleTurnRuntime(instance.runtime, { advertisedRuntime, discoveryEntry });
}

function runtimeUnavailableReason(
  instance: { runtime: string; computer_id: string },
  computers: readonly { id: string; status: string }[] | undefined,
  daemons: readonly DaemonPresence[] | undefined,
): string | undefined {
  if (instance.runtime !== "grok" && !isInstanceSingleTurn(instance, daemons)) return undefined;
  if (daemons) {
    const daemon = daemons.find((item) => item.computer_id === instance.computer_id);
    if (!daemon || !daemon.connected || daemon.status !== "online") {
      return "node offline";
    }
    const entry = daemon.cli_discovery?.entries.find((item) => item.id === instance.runtime);
    if (instance.runtime === "grok") {
      const available = daemon.runtimes.some(
        (item) => item.runtime === instance.runtime && item.status === "available",
      );
      return available && isDispatchableWorkspaceCli(entry) ? undefined : "Grok Build not ready on this node";
    }
    if (!entry || !entry.can_dispatch) {
      return "unverified or dispatch eligibility lost";
    }
    return undefined;
  }
  const computer = computers?.find((item) => item.id === instance.computer_id);
  if (computer && computer.status !== "online") {
    return "node offline";
  }
  if (instance.runtime === "grok") return "waiting for Grok Build status";
  return undefined;
}

function executionApprovalBlockReason(taskId: string, approvals: readonly Approval[]): string | undefined {
  // Match assertExecutionApprovalGranted: history without exactly one current
  // gate stays blocked, and only its approved, unconsumed request permits work.
  const gates = approvals.filter((approval) => approval.task_id === taskId && approval.action === "execution.start");
  if (gates.length === 0) return undefined;
  const current = gates.filter((approval) => approval.payload_ref !== "execution-gate/superseded");
  const gate = current[0];
  const unverified =
    "Execution approval could not be verified. Request a new execution review before assigning this task.";
  if (current.length !== 1 || gate?.payload_ref !== "execution-gate/current") return unverified;
  if (gate.run_id != null)
    return "The execution approval was used by a previous run. Request and approve a new execution review before assigning this task again.";
  if (gate.run_id !== null) return unverified;
  switch (gate.status) {
    case "approved":
      return undefined;
    case "pending":
      return "Execution approval is pending. Approve the current request before assigning this task.";
    case "needs_more_info":
      return "Execution approval needs more information. Update the request and obtain approval before assigning this task.";
    case "rejected":
      return "Execution approval was rejected. Request and approve a new execution review before assigning this task.";
    case "expired":
      return "Execution approval has expired. Request and approve a new execution review before assigning this task.";
    default:
      return unverified;
  }
}

/**
 * Status-aware task lifecycle controls. Drives the happy path from the UI:
 * backlog → Mark ready → ready → Assign → running …; blocked → Retry. Each
 * mutation runs through the canonical @artoo/client command queue (#27 dogfood)
 * with a stable idempotency key, so a flaky/offline send is queued and replayed
 * once on reconnect rather than lost or double-applied. Then it refreshes the
 * task snapshot + project list.
 * Disabled approval feedback follows docs/production-ui-gate.md §9.
 */
export function TaskActions({ task, approvals }: { task: Task; approvals: readonly Approval[] }): React.ReactNode {
  const api = useApi();
  const commands = useCommands();
  const queryClient = useQueryClient();
  const [assignee, setAssignee] = useState("");
  const [branchBacked, setBranchBacked] = useState(false);
  const [overrideModel, setOverrideModel] = useState("");
  const [overrideEffort, setOverrideEffort] = useState<ThinkingEffort | "">("");
  const [overrideError, setOverrideError] = useState<Error | null>(null);
  const [assigneeLabel, setAssigneeLabel] = useState("");
  const [approvalSummary, setApprovalSummary] = useState("");
  const [approvalRisk, setApprovalRisk] = useState<"low" | "medium" | "high">("medium");
  const approvalReasonId = useId();
  const worktreeHelpId = useId();
  const availabilityReasonId = useId();
  const runtimeAvailabilityReasonId = useId();
  const overrideModelListId = useId();
  const approvalBlockReason = executionApprovalBlockReason(task.id, approvals);
  const bootstrap = useQuery({
    queryKey: queryKeys.bootstrap,
    queryFn: () => api.bootstrap(),
    enabled: task.status === "ready",
  });
  const squad = useProjectSquad(task.project_id, bootstrap.data);
  const instances = squad.instances.filter(
    (instance) => instance.status !== "disabled" && instance.config.enabled !== false,
  );
  const hasCliRuntimeInstance = instances.some(
    (instance) => isSingleTurnTextRuntime(instance.runtime) || instance.runtime === "grok",
  );
  const daemons = useDaemons({ enabled: task.status === "ready" && hasCliRuntimeInstance });
  const assigneeUnavailable = !!assignee && !!bootstrap.data && !instances.some((instance) => instance.id === assignee);
  const assignmentLabel = (instance: (typeof instances)[number], unavailableReason?: string): string => {
    const computer = bootstrap.data?.computers.find((item) => item.id === instance.computer_id);
    const agent = bootstrap.data?.agents.find((item) => item.id === instance.agent_id);
    const execConfig = instanceExecutionConfig(instance);
    const singleTurn = isInstanceSingleTurn(instance, daemons.data?.daemons);
    const suffix = singleTurn ? " (manual single-turn only)" : "";
    const execBadge =
      execConfig?.model || execConfig?.thinking_effort
        ? ` · ${execConfig.model ?? "CLI default"}${execConfig.thinking_effort ? ` / ${execConfig.thinking_effort}` : ""}`
        : "";
    const unavailableSuffix = unavailableReason ? ` · unavailable (${unavailableReason})` : "";
    return `${agent?.display_name ?? instance.id} · ${computer?.display_name ?? instance.computer_id} · ${instance.runtime}${execBadge}${suffix}${computer ? ` · ${computer.status}` : ""}${unavailableSuffix}`;
  };

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.task(task.id) });
    await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(task.project_id) });
  };

  const ready = useMutation({
    mutationFn: () => {
      const key = newIdempotencyKey();
      return commands.submit(() => api.markReady(task.id, key), { key });
    },
    onSuccess: invalidate,
  });
  const selectedInstance = bootstrap.data?.agent_instances.find((instance) => instance.id === assignee);
  const selectedExecConfig = selectedInstance ? instanceExecutionConfig(selectedInstance) : null;
  const selectedSingleTurn = selectedInstance ? isInstanceSingleTurn(selectedInstance, daemons.data?.daemons) : false;
  const selectedReadOnly = selectedExecConfig?.workspace_access === "readonly";
  const useWorktree = branchBacked && !selectedSingleTurn && !selectedReadOnly;
  const selectedRuntimeUnavailableReason = selectedInstance
    ? runtimeUnavailableReason(selectedInstance, bootstrap.data?.computers, daemons.data?.daemons)
    : undefined;
  const assign = useMutation({
    mutationFn: () => {
      if (assigneeUnavailable || selectedRuntimeUnavailableReason)
        throw new Error("Choose an available agent or Automatic selection before assigning work.");
      const trimmedModel = overrideModel.trim();
      if (trimmedModel && !RuntimeModelIdSchema.safeParse(trimmedModel).success) {
        throw new Error("Override model ID contains unsupported characters or spaces.");
      }
      const key = newIdempotencyKey();
      const body = {
        ...(assignee ? { mode: "manual" as const, agent_instance_id: assignee } : { mode: "auto" as const }),
        ...(useWorktree ? { branch_backed: true } : {}),
        ...(trimmedModel ? { model: trimmedModel } : {}),
        ...(overrideEffort ? { thinking_effort: overrideEffort } : {}),
      };
      return commands.submit(() => api.assignTask(task.id, body, key), { key });
    },
    onSuccess: invalidate,
  });
  const retry = useMutation({
    mutationFn: () => {
      const key = newIdempotencyKey();
      return commands.submit(() => api.retryTask(task.id, {}, key), { key });
    },
    onSuccess: invalidate,
  });

  const requestApproval = useMutation({
    mutationFn: () =>
      api.requestExecutionApproval(
        task.id,
        { summary: approvalSummary.trim(), risk: approvalRisk },
        newIdempotencyKey(),
      ),
    onSuccess: async () => {
      setApprovalSummary("");
      await invalidate();
      await queryClient.invalidateQueries({ queryKey: queryKeys.allApprovals });
    },
  });

  const busy = ready.isPending || assign.isPending || retry.isPending || requestApproval.isPending;
  const selectedAgent = bootstrap.data?.agents.find((agent) => agent.id === selectedInstance?.agent_id);
  const selectedComputer = bootstrap.data?.computers.find((computer) => computer.id === selectedInstance?.computer_id);
  const selectedModelGuide = modelGuideForRuntime(selectedInstance?.runtime ?? "codex");
  const singleTurnTaskBlockedReason =
    selectedSingleTurn && (task.goal_id !== null || task.required_capabilities.length > 0)
      ? "Single-turn text-only CLI runtimes only support standalone tasks without a linked goal or required capabilities."
      : undefined;

  if (task.status !== "backlog" && task.status !== "ready" && task.status !== "blocked") {
    return null;
  }

  return (
    <div className="work-task-actions">
      <ActionError
        error={
          overrideError ??
          ready.error ??
          assign.error ??
          retry.error ??
          requestApproval.error ??
          (task.status === "ready" ? squad.error : null)
        }
      />
      {task.status === "backlog" ? (
        <div className="work-next-step">
          <div className="work-next-step__body">
            <span className="t-eyebrow work-eyebrow">Next step</span>
            <p>Ready to hand off?</p>
            <span>Check the brief and acceptance criteria, then choose an agent.</span>
          </div>
          <Button
            variant="primary"
            size="sm"
            iconRight={ArrowRight}
            loading={ready.isPending}
            disabled={busy}
            onClick={() => ready.mutate()}
          >
            Mark ready
          </Button>
        </div>
      ) : null}
      {task.status === "ready" ? (
        <>
          <div className="work-assignment">
            <div className="work-assignment__heading">
              <Bot size={15} aria-hidden="true" />
              <h3>Assign work</h3>
            </div>
            <Select
              label="Assignment"
              value={assignee}
              onChange={(event) => {
                const selected = instances.find((instance) => instance.id === event.target.value);
                if (selected?.runtime !== selectedInstance?.runtime) {
                  setOverrideModel("");
                  setOverrideEffort("");
                  setOverrideError(null);
                }
                setAssignee(event.target.value);
                setAssigneeLabel(selected ? assignmentLabel(selected) : "");
                if (
                  selected &&
                  (isInstanceSingleTurn(selected, daemons.data?.daemons) ||
                    instanceExecutionConfig(selected)?.workspace_access === "readonly")
                )
                  setBranchBacked(false);
              }}
              disabled={busy}
            >
              <option value="">Automatic selection</option>
              {assigneeUnavailable ? (
                <option value={assignee} disabled>
                  {assigneeLabel || "Selected agent"} · no longer available
                </option>
              ) : null}
              {instances.map((instance) => {
                const unavailableReason = runtimeUnavailableReason(
                  instance,
                  bootstrap.data?.computers,
                  daemons.data?.daemons,
                );
                return (
                  <option key={instance.id} value={instance.id} disabled={!!unavailableReason}>
                    {assignmentLabel(instance, unavailableReason)}
                  </option>
                );
              })}
            </Select>
            <div className="work-assignment__summary">
              {assignee ? (
                <>
                  <Monitor size={15} aria-hidden="true" />
                  <div>
                    <strong>
                      {selectedAgent?.display_name ?? (assigneeUnavailable ? "Selected agent unavailable" : assignee)}
                    </strong>
                    <span>
                      {selectedComputer?.display_name ??
                        selectedInstance?.computer_id ??
                        (assigneeUnavailable ? assigneeLabel : "Computer details unavailable")}
                      {selectedInstance
                        ? ` · ${formatExecutionSummary(selectedInstance.runtime, selectedExecConfig)}`
                        : ""}
                    </span>
                  </div>
                  {selectedComputer ? <PresenceBadge presence={selectedComputer.status} /> : null}
                </>
              ) : (
                <>
                  <Sparkles size={15} aria-hidden="true" />
                  <div>
                    <strong>Let ARTOO choose</strong>
                    <span>Match the task to an eligible agent and computer.</span>
                  </div>
                </>
              )}
            </div>
            {bootstrap.isLoading ? <p className="work-help">Loading agents and computers…</p> : null}
            {bootstrap.isError ? (
              <div className="work-assignment__feedback">
                <p className="work-help">Agent choices could not be loaded. Automatic assignment is still available.</p>
                <Button size="sm" variant="ghost" onClick={() => void bootstrap.refetch()}>
                  Reload agents
                </Button>
              </div>
            ) : null}
            {bootstrap.isSuccess && instances.length === 0 ? (
              <p className="work-help">
                No enabled agents are assigned to this project's squad. Configure its members in the Agent library
                before assigning work.
              </p>
            ) : null}
            {assignee && selectedComputer && selectedComputer.status !== "online" ? (
              <p className="work-help">
                This computer is {selectedComputer.status}. Check its connection before assigning work.
              </p>
            ) : null}
            {assigneeUnavailable ? (
              <p className="work-assignment__approval" id={availabilityReasonId} role="status">
                This agent is no longer available for assignment. Choose another agent or Automatic selection.
              </p>
            ) : null}
            {approvalBlockReason && (
              <p className="work-assignment__approval" id={approvalReasonId} role="status">
                {approvalBlockReason}
              </p>
            )}
            {singleTurnTaskBlockedReason && (
              <p className="work-assignment__approval" role="status">
                {singleTurnTaskBlockedReason}
              </p>
            )}
            {selectedRuntimeUnavailableReason && (
              <p className="work-assignment__approval" id={runtimeAvailabilityReasonId} role="status">
                This {selectedSingleTurn ? "single-turn runtime" : "runtime"} instance is currently unavailable (
                {selectedRuntimeUnavailableReason}). Check the node connection and CLI status, or choose another
                instance.
              </p>
            )}
            <details className="work-disclosure resource-details">
              <summary>
                <SlidersHorizontal size={13} aria-hidden="true" />
                <span>Model & effort override (optional)</span>
              </summary>
              <div className="work-disclosure__body u-stack-sm">
                <Input
                  label="Override model"
                  list={selectedModelGuide.suggestedModels.length > 0 ? overrideModelListId : undefined}
                  placeholder="Use agent's configured model"
                  value={overrideModel}
                  disabled={busy}
                  onChange={(event) => {
                    setOverrideModel(event.target.value);
                    setOverrideError(null);
                  }}
                  helperText="Leave blank to use the agent instance's configured model."
                />
                {selectedModelGuide.suggestedModels.length > 0 && (
                  <datalist id={overrideModelListId}>
                    {selectedModelGuide.suggestedModels.map((candidate) => (
                      <option key={candidate} value={candidate} />
                    ))}
                  </datalist>
                )}
                <Select
                  label="Override thinking effort"
                  value={overrideEffort}
                  disabled={busy}
                  onChange={(event) => setOverrideEffort(event.target.value as ThinkingEffort | "")}
                >
                  <option value="">Use agent's configured effort</option>
                  {selectedModelGuide.supportedEfforts.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </Select>
              </div>
            </details>
            <div className="assignment-worktree u-stack-sm">
              <label>
                <input
                  type="checkbox"
                  checked={useWorktree}
                  onChange={(event) => setBranchBacked(event.target.checked)}
                  disabled={busy || selectedSingleTurn || selectedReadOnly}
                  aria-describedby={worktreeHelpId}
                />{" "}
                Use an isolated Git worktree
              </label>
              <p className="work-help" id={worktreeHelpId}>
                {selectedSingleTurn
                  ? "Single-turn text-only runtimes run without tools in an isolated empty directory and do not support Git worktrees or file edits."
                  : selectedReadOnly
                    ? "Read-only instances use their existing workspace without creating a Git worktree."
                    : "Requires a Git repository configured on the execution computer and an unused workspace path. Completed, failed and stopped work stays there. Use a new workspace for each isolated execution."}
              </p>
              {useWorktree &&
              selectedComputer &&
              !selectedComputer.execution_features?.includes("workspace-allocation.per-run-v1") ? (
                <p className="work-help" role="status">
                  This computer is not currently advertising per-run workspace allocation; isolated execution will use
                  the agent’s configured workspace path unless managed per-run workspaces are enabled on the node.
                </p>
              ) : null}
            </div>
            <Button
              variant="primary"
              className="work-assignment__submit"
              iconRight={ArrowRight}
              loading={assign.isPending}
              disabled={
                busy ||
                !!approvalBlockReason ||
                assigneeUnavailable ||
                !!singleTurnTaskBlockedReason ||
                !!selectedRuntimeUnavailableReason
              }
              aria-describedby={
                [
                  approvalBlockReason ? approvalReasonId : "",
                  assigneeUnavailable ? availabilityReasonId : "",
                  selectedRuntimeUnavailableReason ? runtimeAvailabilityReasonId : "",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onClick={() => {
                const trimmed = overrideModel.trim();
                if (trimmed && !RuntimeModelIdSchema.safeParse(trimmed).success) {
                  setOverrideError(new Error("Override model ID contains unsupported characters or spaces."));
                  return;
                }
                setOverrideError(null);
                assign.mutate();
              }}
            >
              Assign
            </Button>
          </div>
          <details className="work-execution-review">
            <summary>
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Require approval before execution</span>
            </summary>
            <form
              className="u-stack"
              aria-label="Request execution approval"
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && approvalSummary.trim()) requestApproval.mutate();
              }}
            >
              <p className="work-help">Assignment waits until the latest execution approval is approved.</p>
              <Textarea
                label="Execution approval summary"
                placeholder="What should be reviewed before this work starts?"
                value={approvalSummary}
                required
                maxLength={2000}
                disabled={busy}
                onChange={(event) => setApprovalSummary(event.target.value)}
              />
              <Select
                label="Execution approval risk"
                value={approvalRisk}
                disabled={busy}
                onChange={(event) => setApprovalRisk(event.target.value as "low" | "medium" | "high")}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
              <Button
                type="submit"
                size="sm"
                disabled={busy || !approvalSummary.trim()}
                loading={requestApproval.isPending}
              >
                Request execution approval
              </Button>
            </form>
          </details>
        </>
      ) : null}
      {task.status === "blocked" ? (
        <div className="work-next-step work-next-step--blocked">
          <div className="work-next-step__body">
            <span className="t-eyebrow work-eyebrow">Needs attention</span>
            <p>Work is blocked</p>
            <span>Review the run details, resolve the blocker, and try again.</span>
          </div>
          <Button
            variant="primary"
            size="sm"
            iconLeft={RotateCcw}
            loading={retry.isPending}
            disabled={busy}
            onClick={() => retry.mutate()}
          >
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}
