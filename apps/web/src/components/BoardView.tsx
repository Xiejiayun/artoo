import type { TaskStatus } from "@artoo/domain";
import { useQuery } from "@tanstack/react-query";
import { GitFork, LayoutGrid, ListChecks, Plus, UserRound } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { useSubscription } from "../app/RealtimeContext.js";
import { useGoalContext } from "../app/useGoalContext.js";
import { useProject } from "../app/useProject.js";
import { useProjectControlView } from "../app/useProjectControlView.js";
import { useTaskContext } from "../app/useTaskContext.js";
import {
  Button,
  EmptyState,
  ErrorState,
  PriorityBadge,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
} from "../ui/index.js";
import { BoardDelegationView } from "./BoardDelegationView.js";
import { ControlTaskFacts } from "./ControlTaskFacts.js";
import { CreateTaskModal } from "./CreateTaskModal.js";
import { TaskDrawer } from "./TaskDrawer.js";
import { PRIORITY_LABELS, shortTaskRef, taskAssigneeName } from "./taskPresentation.js";
import "../ui/work-management.css";

// GitHub Projects / Linear stage grouping; each card preserves its exact status.
const COLUMNS: { key: string; statuses: TaskStatus[]; label: string; empty: string }[] = [
  { key: "backlog", statuses: ["backlog", "ready"], label: "Backlog", empty: "New and ready tasks appear here" },
  { key: "assigned", statuses: ["assigned"], label: "Assigned", empty: "Assigned work is preparing to start" },
  { key: "running", statuses: ["running"], label: "Running", empty: "Running tasks appear here" },
  {
    key: "blocked",
    statuses: ["awaiting_approval", "blocked"],
    label: "Needs attention",
    empty: "No work waiting on you",
  },
  { key: "review", statuses: ["review"], label: "Review", empty: "Results ready for review appear here" },
  { key: "done", statuses: ["done", "cancelled"], label: "Closed", empty: "Completed and cancelled tasks appear here" },
];

const PRIORITIES = ["all", "p0", "p1", "p2", "p3"] as const;

function BoardSkeleton(): React.ReactNode {
  return (
    <div className="board work-board">
      <p className="board-loading-label" role="status" aria-label="Loading board">
        Loading board...
      </p>
      <div className="board-header">
        <div className="u-stack-sm">
          <Skeleton height={12} width={80} />
          <Skeleton height={22} width={140} />
        </div>
      </div>
      <div className="board-columns" aria-hidden="true">
        {COLUMNS.map(({ key }) => (
          <section key={key} className="board-column">
            <div className="u-inline-between">
              <Skeleton height={14} width="48%" />
              <Skeleton height={18} width={22} radius="var(--radius-sm)" />
            </div>
            <div className="u-stack-sm">
              {Array.from({ length: 2 }).map((_, i) => (
                <Skeleton key={i} height={84} radius="var(--radius-md)" />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/**
 * Board (#75): a read model over the project's tasks (`tasks(project)`),
 * grouped into work stages with title and priority filters. Card click selects the
 * task and opens the Task workspace drawer. Refreshes in realtime via the `project:`
 * subscription. Implements ui-system-spec §2, §4–7 and production-ui-gate §3, §5, §8–9.
 */
export function BoardView(): React.ReactNode {
  const api = useApi();
  const taskContext = useTaskContext();
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>("all");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [layout, setLayout] = useState<"lanes" | "tree">("lanes");
  const [assignee, setAssignee] = useState("all");
  const {
    goals,
    items: goalOptions,
    goal,
    requested,
    selectGoal,
    contextLoading,
    contextError,
    retryContext,
  } = useGoalContext();

  const { bootstrap, projectId } = useProject();
  const control = useProjectControlView(projectId);
  useSubscription(projectId === undefined ? [] : [`project:${projectId}`]);

  const tasks = useQuery({
    queryKey: projectId === undefined ? queryKeys.tasks("pending") : queryKeys.tasks(projectId),
    queryFn: () => api.listTasks(projectId as string),
    enabled: projectId !== undefined,
  });

  if (bootstrap.isLoading || tasks.isLoading || contextLoading) {
    return <BoardSkeleton />;
  }
  if (bootstrap.isError || tasks.isError || tasks.data === undefined) {
    return (
      <div className="board work-board">
        <ErrorState
          title="Failed to load board"
          description="The board could not be reached. Try again."
          action={
            <Button
              onClick={() => {
                void bootstrap.refetch();
                void tasks.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  const loadedTasks = new Map(tasks.data.tasks.map((task) => [task.id, task]));
  for (const entry of control.isError ? [] : control.entries) loadedTasks.set(entry.task.id, entry.task);
  const observations = new Map(control.entries.map((entry) => [entry.task.id, entry]));
  const all = [...loadedTasks.values()].filter(
    (task) =>
      !requested ||
      (!!goal &&
        task.goal_id === goal.id &&
        (includeHistory ||
          !goal.current_plan_id ||
          !task.source_plan_id ||
          task.source_plan_id === goal.current_plan_id)),
  );
  const query = search.trim().toLowerCase();
  const visible = all.filter(
    (task) =>
      (priority === "all" || task.priority === priority) &&
      (assignee === "all" || task.assignee_id === assignee) &&
      (!query || task.title.toLowerCase().includes(query)) &&
      (!attentionOnly || ["awaiting_approval", "blocked", "review"].includes(task.status)),
  );
  const filtering = priority !== "all" || query !== "" || attentionOnly || assignee !== "all";
  const needsAttention = all.filter((task) => ["awaiting_approval", "blocked", "review"].includes(task.status)).length;

  function openTask(taskId: string): void {
    taskContext.selectTask(taskId);
  }

  return (
    <div className="board work-board">
      <header className="board-header">
        <div className="work-board__heading">
          <span className="t-eyebrow work-eyebrow">
            {bootstrap.data?.projects.find((project) => project.id === projectId)?.name ?? "Workspace"}
          </span>
          <h1 className="t-h1">
            Board <span className="work-count">{all.length}</span>
          </h1>
          <p>{goal ? goal.title : "Keep work moving, from the first brief to the final review."}</p>
        </div>
        <div className="work-board__actions action-row">
          <div className="cowork-layout-picker" role="group" aria-label="Board layout">
            <Button
              size="sm"
              variant="ghost"
              iconLeft={LayoutGrid}
              aria-pressed={layout === "lanes"}
              onClick={() => setLayout("lanes")}
            >
              Lanes
            </Button>
            <Button
              size="sm"
              variant="ghost"
              iconLeft={GitFork}
              aria-pressed={layout === "tree"}
              onClick={() => setLayout("tree")}
            >
              Delegation tree
            </Button>
          </div>
          <Link
            className="os-secondary-link work-board__nav-link"
            to={`/agents?project=${encodeURIComponent(projectId ?? "")}`}
          >
            Squad
          </Link>
          <Link
            className="os-secondary-link work-board__nav-link"
            to={goal ? `/?goal=${encodeURIComponent(goal.id)}` : "/"}
          >
            Task list
          </Link>
          {goal ? (
            <Link className="os-secondary-link work-board__nav-link" to={`/goals?goal=${encodeURIComponent(goal.id)}`}>
              Manage plan
            </Link>
          ) : (
            <Button variant="primary" size="sm" iconLeft={Plus} disabled={!projectId} onClick={() => setCreating(true)}>
              Create task
            </Button>
          )}
        </div>
      </header>

      <div className="work-board__controls">
        <div className="work-board__toolbar">
          <Select
            label="Goal scope"
            className="board-filter board-filter--goal"
            value={requested ?? ""}
            onChange={(event) => {
              selectGoal(event.target.value || null);
              setIncludeHistory(false);
            }}
          >
            <option value="">All project work</option>
            {requested && !goal && <option value={requested}>Goal unavailable</option>}
            {goalOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </Select>
          <SearchInput
            aria-label="Search board"
            placeholder="Search tasks…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch("")}
          />
          <Select
            label="Priority"
            className="board-filter"
            value={priority}
            onChange={(event) => setPriority(event.target.value as (typeof PRIORITIES)[number])}
          >
            {PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? "All priorities" : `${value.toUpperCase()} · ${PRIORITY_LABELS[value]}`}
              </option>
            ))}
          </Select>
          <Select
            label="Assignee"
            className="board-filter"
            value={assignee}
            onChange={(event) => setAssignee(event.target.value)}
          >
            <option value="all">All assignees</option>
            {bootstrap.data?.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.display_name}
              </option>
            ))}
            {bootstrap.data?.user && <option value={bootstrap.data.user.id}>{bootstrap.data.user.display_name}</option>}
          </Select>
          <Button
            size="sm"
            variant="ghost"
            className="os-attention-filter"
            aria-pressed={attentionOnly}
            onClick={() => setAttentionOnly(!attentionOnly)}
          >
            Needs attention
            <span className="work-count" aria-hidden="true">
              {needsAttention}
            </span>
          </Button>
          {filtering ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearch("");
                setPriority("all");
                setAttentionOnly(false);
                setAssignee("all");
              }}
            >
              Clear filters
            </Button>
          ) : null}
          <span className="work-board__summary t-tabular">
            {filtering
              ? `${visible.length} of ${all.length} tasks`
              : needsAttention > 0
                ? `${needsAttention} ${needsAttention === 1 ? "task needs" : "tasks need"} attention`
                : "No reviews or blockers"}
          </span>
        </div>

        <div className="cowork-board-observation">
          <span className="cowork-board-observation__status">
            {control.isError
              ? "Execution observations unavailable; task list remains available."
              : control.view
                ? `${control.view.summary.total_tasks} project tasks · ${control.entries.length} execution observations loaded · observed ${new Date(control.view.observed_at).toLocaleTimeString()}`
                : "Loading execution observations…"}
          </span>
          {goal?.current_plan_id ? (
            <label className="delivery-board-history">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(event) => setIncludeHistory(event.target.checked)}
              />{" "}
              Include work from earlier plans
            </label>
          ) : null}
          {control.isError && (
            <Button size="sm" variant="ghost" onClick={() => void control.refetch()}>
              Retry observations
            </Button>
          )}
          {control.hasNextPage && (
            <Button
              size="sm"
              variant="ghost"
              loading={control.isFetchingNextPage}
              onClick={() => void control.fetchNextPage()}
            >
              Load more tasks
            </Button>
          )}
        </div>
      </div>

      {requested && goals.isLoading ? (
        <p role="status">Loading this goal…</p>
      ) : requested && (goals.error || !goal) ? (
        <ErrorState
          title="Goal unavailable"
          description={contextError?.message ?? "Choose a goal in this project or view all project work."}
          action={
            <>
              <Button onClick={() => selectGoal(null)}>Show all project work</Button>
              {contextError && <Button onClick={retryContext}>Retry opening goal</Button>}
            </>
          }
        />
      ) : all.length === 0 && goal ? (
        <EmptyState
          icon={ListChecks}
          title="This goal has no linked tasks yet"
          description="Accept a plan to create work. Current tasks and independent reviews will appear here."
          action={
            <Link className="os-secondary-link work-board__nav-link" to={`/goals?goal=${encodeURIComponent(goal.id)}`}>
              Open plan
            </Link>
          }
        />
      ) : all.length === 0 ? (
        <div className="board-empty">
          <EmptyState
            icon={ListChecks}
            title="No tasks yet"
            description="Give your team a clear outcome, then assign the work to an agent."
            action={
              <Button variant="primary" iconLeft={Plus} onClick={() => setCreating(true)}>
                Create your first task
              </Button>
            }
          />
        </div>
      ) : visible.length === 0 ? (
        <div className="board-empty">
          <EmptyState
            title="No matching tasks"
            description="Try a different title or priority to find the work you need."
          />
        </div>
      ) : layout === "tree" ? (
        <BoardDelegationView tasks={visible} projectId={projectId!} onSelectTask={openTask} />
      ) : (
        <div className="board-columns">
          {COLUMNS.map(({ key, statuses, label, empty }) => {
            const items = visible.filter((task) => statuses.includes(task.status));
            return (
              <section key={key} className="board-column" data-status={key} aria-label={label}>
                <h2 className="board-column__title">
                  <span className="work-board__status-dot" aria-hidden="true" />
                  <span className="board-column__label">{label}</span>
                  <span className="work-count count">{items.length}</span>
                </h2>
                {items.length === 0 ? (
                  <p className="board-column__empty">{empty}</p>
                ) : (
                  <ul className="board-column__list">
                    {items.map((task) => {
                      const assigneeLabel = taskAssigneeName(task, bootstrap.data);
                      return (
                        <li key={task.id}>
                          <button
                            type="button"
                            className="board-card"
                            data-status={task.status}
                            onClick={() => openTask(task.id)}
                          >
                            <span className="work-board-card__top">
                              <span className="work-board-card__badges">
                                <StatusBadge status={task.status} />
                                <PriorityBadge priority={task.priority} />
                              </span>
                              <span className="ui-code-chip cowork-task-reference" title={task.id}>
                                {shortTaskRef(task.id)}
                              </span>
                            </span>
                            <span className="board-card__title" title={task.title}>
                              {task.title}
                            </span>
                            {!control.isError && observations.has(task.id) && (
                              <ControlTaskFacts entry={observations.get(task.id)!} bootstrap={bootstrap.data} />
                            )}
                            {task.description ? (
                              <span className="work-board-card__description" title={task.description}>
                                {task.description}
                              </span>
                            ) : null}
                            <span className="board-card__meta">
                              <span className="board-card__assignee" title={assigneeLabel}>
                                <UserRound size={12} aria-hidden="true" />
                                <span className="u-truncate">{assigneeLabel}</span>
                              </span>
                              {task.acceptance_criteria.length > 0 ? (
                                <span
                                  className="work-board-card__criteria t-tabular"
                                  title={`${task.acceptance_criteria.length} acceptance criteria`}
                                >
                                  <ListChecks size={13} aria-hidden="true" />
                                  {task.acceptance_criteria.length}
                                </span>
                              ) : null}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      {creating && projectId ? (
        <CreateTaskModal projectId={projectId} onClose={() => setCreating(false)} onCreated={openTask} />
      ) : null}
      {taskContext.requested && taskContext.contextLoading && <p role="status">Opening linked task…</p>}
      {taskContext.contextError && (
        <ErrorState
          title="Task unavailable"
          description={taskContext.contextError.message}
          action={
            <>
              <Button onClick={taskContext.retryContext}>Retry linked task</Button>
              <Button onClick={() => taskContext.selectTask(null)}>Close linked task</Button>
            </>
          }
        />
      )}
      {taskContext.requested &&
        taskContext.taskId &&
        projectId &&
        !taskContext.contextLoading &&
        !taskContext.contextError && (
          <TaskDrawer
            taskId={taskContext.taskId}
            projectId={projectId}
            onClose={() => taskContext.selectTask(null)}
            onSelectTask={openTask}
          />
        )}
    </div>
  );
}
