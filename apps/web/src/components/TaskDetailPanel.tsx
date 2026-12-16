import type { Run } from "@artoo/domain";
import { useQuery } from "@tanstack/react-query";
import { Activity, Circle, Cpu, ListChecks } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import type { RunOutputChunk } from "../app/runOutputs.js";
import { Button, ErrorState, PriorityBadge, Skeleton, StatusBadge } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import { ApprovalInbox } from "./ApprovalInbox.js";
import { ArtifactReview } from "./ArtifactReview.js";
import { CancelRun } from "./CancelRun.js";
import { RunTimeline } from "./RunTimeline.js";
import { RunUsageSummary } from "./RunUsageSummary.js";
import { TaskActions } from "./TaskActions.js";
import { TaskAgentReviews } from "./TaskAgentReviews.js";
import { TaskDelegationPanel } from "./TaskDelegationPanel.js";
import { TaskDependencies } from "./TaskDependencies.js";
import { CAPABILITY_LABELS, shortTaskRef, taskAssigneeName, taskUpdatedLabel } from "./taskPresentation.js";
import "../ui/work-management.css";

function DetailSkeleton(): React.ReactNode {
  return (
    <>
      <span className="detail-loading-label" role="status" aria-label="Loading detail">
        Loading detail...
      </span>
      <div className="task-detail work-task-detail" aria-hidden="true">
        <div className="u-inline-between">
          <Skeleton height={14} width={72} />
          <Skeleton height={18} width={54} radius="var(--radius-xs)" />
        </div>
        <Skeleton height={22} width="76%" />
        <div className="task-detail__meta">
          <Skeleton height={16} width="52%" />
          <Skeleton height={16} width="44%" />
          <Skeleton height={16} width="60%" />
        </div>
        <Skeleton height={68} radius="var(--radius-md)" />
      </div>
    </>
  );
}

/**
 * Right pane task detail (#72): title + status, lifecycle actions, metadata,
 * and acceptance/review information. Shares the `task:` query cache with
 * TaskRoom (same key), so selecting a task triggers one snapshot fetch.
 * Implements docs/production-ui-gate.md §3, §8 and docs/ui-system-spec.md §4–5.
 */
export function TaskDetailPanel({
  taskId,
  onSelectTask,
}: {
  taskId: string;
  onSelectTask?: (id: string) => void;
}): React.ReactNode {
  const api = useApi();
  const [delegationExpanded, setDelegationExpanded] = useState(false);
  const bootstrap = useQuery({ queryKey: queryKeys.bootstrap, queryFn: () => api.bootstrap() });
  const snapshot = useQuery({
    queryKey: queryKeys.task(taskId),
    queryFn: () => api.getTask(taskId),
  });
  const outputs = useQuery<RunOutputChunk[]>({
    queryKey: queryKeys.runOutputs(taskId),
    queryFn: async () => [],
    enabled: false,
  });
  const outputsByRun = useMemo(() => {
    const grouped: Record<string, string[]> = {};
    for (const chunk of outputs.data ?? []) (grouped[chunk.runId] ??= []).push(chunk.text);
    return grouped;
  }, [outputs.data]);
  const renderRunUsage = useCallback((run: Run) => <RunUsageSummary run={run} />, []);

  if (snapshot.isLoading) {
    return <DetailSkeleton />;
  }
  if (snapshot.data === undefined) {
    return (
      <ErrorState
        title="Failed to load detail"
        action={
          <Button size="sm" onClick={() => void snapshot.refetch()}>
            Retry
          </Button>
        }
      />
    );
  }

  const { task, runs, approvals, artifacts } = snapshot.data;
  const assignee = taskAssigneeName(task, bootstrap.data);
  const latestRun = runs.reduce<(typeof runs)[number] | undefined>(
    (latest, run) => (latest === undefined || run.created_at > latest.created_at ? run : latest),
    undefined,
  );
  const computer = bootstrap.data?.computers.find((item) => item.id === latestRun?.computer_id);

  return (
    <div className="task-detail work-task-detail">
      <header className="task-detail__header">
        <div className="task-detail__eyebrow-row">
          <span className="t-eyebrow work-eyebrow">Task inspector</span>
          <span className="ui-code-chip" title={task.id}>
            {shortTaskRef(task.id)}
          </span>
        </div>
        <h2 className="t-h1">{task.title}</h2>
      </header>
      {snapshot.isError && (
        <div className="u-stack-sm">
          <ActionError error={snapshot.error} />
          <Button size="sm" onClick={() => void snapshot.refetch()}>
            Retry loading task details
          </Button>
        </div>
      )}

      <dl className="task-detail__meta">
        <div className="task-detail__meta-row">
          <dt>Status</dt>
          <dd>
            <StatusBadge status={task.status} />
          </dd>
        </div>
        <div className="task-detail__meta-row">
          <dt>Priority</dt>
          <dd>
            <PriorityBadge priority={task.priority} />
          </dd>
        </div>
        <div className="task-detail__meta-row">
          <dt>Assignee</dt>
          <dd className="work-task-detail__assignee" title={task.assignee_id ?? undefined}>
            <span className="work-avatar" aria-hidden="true">
              {task.assignee_id ? assignee.slice(0, 1).toUpperCase() : "–"}
            </span>
            <span className="u-truncate">{assignee}</span>
          </dd>
        </div>
        {computer ? (
          <div className="task-detail__meta-row">
            <dt>Computer</dt>
            <dd className="work-task-detail__computer">
              <Cpu size={13} aria-hidden="true" />
              <span className="u-truncate">{computer.display_name}</span>
            </dd>
          </div>
        ) : null}
        <div className="task-detail__meta-row">
          <dt>Updated</dt>
          <dd>
            <time className="t-tabular" dateTime={task.updated_at} title={new Date(task.updated_at).toLocaleString()}>
              {taskUpdatedLabel(task.updated_at)}
            </time>
          </dd>
        </div>
      </dl>

      <TaskActions key={`actions:${task.id}`} task={task} approvals={approvals} />
      <CancelRun key={`cancel:${task.id}`} runs={runs} taskId={task.id} projectId={task.project_id} />
      <ApprovalInbox taskId={task.id} taskStatus={task.status} approvals={approvals} />

      {task.description ? (
        <section className="task-detail__section" aria-label="Description">
          <h3 className="task-detail__section-title">Description</h3>
          <p className="work-task-detail__description">{task.description}</p>
        </section>
      ) : null}
      {task.acceptance_criteria.length > 0 ? (
        <section className="task-detail__section" aria-label="Acceptance criteria">
          <h3 className="task-detail__section-title">
            <ListChecks size={14} aria-hidden="true" />
            Acceptance criteria <span className="work-count">{task.acceptance_criteria.length}</span>
          </h3>
          <ul className="task-detail__criteria">
            {task.acceptance_criteria.map((criterion, index) => (
              <li key={`${index}-${criterion}`}>
                <Circle size={13} aria-hidden="true" />
                <span>{criterion}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {task.required_capabilities.length > 0 ? (
        <section className="task-detail__section" aria-label="Required capabilities">
          <h3 className="task-detail__section-title">Required capabilities</h3>
          <div className="work-task-detail__capabilities">
            {task.required_capabilities.map((capability) => (
              <span key={capability} title={capability}>
                {CAPABILITY_LABELS[capability]}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      <TaskDelegationPanel
        task={task}
        expanded={delegationExpanded}
        onExpandedChange={setDelegationExpanded}
        onSelectTask={onSelectTask}
      />

      <section className="task-detail__section" aria-label="Runs">
        <h3 className="task-detail__section-title">
          <Activity size={14} aria-hidden="true" />
          Runs <span className="work-count">{runs.length}</span>
        </h3>
        <RunTimeline
          runs={runs}
          computers={bootstrap.data?.computers}
          outputsByRun={outputsByRun}
          renderUsage={renderRunUsage}
        />
      </section>
      <ArtifactReview
        key={`review:${task.id}`}
        task={task}
        artifacts={artifacts}
        reviews={snapshot.data.reviews}
        versionCursor={snapshot.data.version_cursor}
      />
      <TaskAgentReviews key={`agent-feedback:${task.id}`} task={task} runs={runs} artifacts={artifacts} />
      <TaskDependencies key={task.id} task={task} />
    </div>
  );
}
