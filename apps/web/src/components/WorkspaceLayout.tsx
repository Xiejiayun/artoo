import { useProject } from "../app/useProject.js";
import { useSubscription } from "../app/RealtimeContext.js";
import { useTaskContext } from "../app/useTaskContext.js";
import { Button, EmptyState, ErrorState, Skeleton } from "../ui/index.js";
import { Icon, ListTodo } from "../ui/Icon.js";
import { LeftRail } from "./LeftRail.js";
import { TaskDetailPanel } from "./TaskDetailPanel.js";
import { TaskRoom } from "./TaskRoom.js";
import "../ui/work-management.css";

/** Left-rail skeleton shown during boot — matches the final rail layout. */
function RailSkeleton(): React.ReactNode {
  return (
    <div className="u-stack" aria-hidden="true">
      <div className="u-inline-between">
        <Skeleton height={18} width="52%" />
        <Skeleton height={18} width={28} radius="var(--radius-pill)" />
      </div>
      <Skeleton height={32} />
      <Skeleton height={32} />
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="u-stack-sm rail-skeleton-item">
          <Skeleton height={13} width="78%" />
          <div className="u-inline">
            <Skeleton height={16} width={56} radius="var(--radius-pill)" />
            <Skeleton height={16} width={28} radius="var(--radius-xs)" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Three-pane workspace shell (#70): left rail (project / tasks / inbox), center
 * (task room / activity), right (task detail + run timeline + approvals +
 * artifacts). Selection is shared via SelectionContext so the Board can
 * deep-link into a task. Loading/error/empty states use the ui primitives.
 * Implements docs/ui-system-spec.md §2, §5 and docs/production-ui-gate.md §2, §6, §9.
 */
export function WorkspaceLayout(): React.ReactNode {
  const { bootstrap, project, projectId } = useProject();
  const {
    taskId: selectedTaskId,
    selectTask: setSelectedTaskId,
    contextLoading,
    contextError,
    retryContext,
  } = useTaskContext();

  const userId = bootstrap.data?.user.id;
  useSubscription([
    ...(userId !== undefined ? [`inbox:${userId}`] : []),
    ...(projectId !== undefined ? [`project:${projectId}`] : []),
    ...(selectedTaskId !== null ? [`task:${selectedTaskId}`] : []),
  ]);

  if (bootstrap.isLoading) {
    return (
      <div className="workspace">
        <span className="workspace-loading-label" role="status" aria-label="Loading workspace">
          Loading workspace...
        </span>
        <aside className="pane pane-left">
          <RailSkeleton />
        </aside>
        <main className="pane pane-center" aria-label="Task room" aria-busy="true" />
        <aside className="pane pane-right" aria-label="Task detail" />
      </div>
    );
  }
  if (bootstrap.isError || bootstrap.data === undefined) {
    return (
      <div className="workspace-state">
        <ErrorState
          title="Failed to load workspace"
          description="The server could not be reached. Check the connection and try again."
          action={
            <Button variant="primary" onClick={() => void bootstrap.refetch()}>
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  if (project === undefined) {
    return (
      <div className="workspace-state">
        <EmptyState
          title={bootstrap.data.projects.length ? "Select a project" : "No projects yet"}
          description={
            bootstrap.data.projects.length
              ? "Choose a project from the sidebar to open its workspace."
              : "Create a project to start tracking agent work."
          }
        />
      </div>
    );
  }

  if (contextLoading)
    return (
      <div className="workspace-state" role="status">
        Opening linked task…
      </div>
    );
  if (contextError)
    return (
      <div className="workspace-state">
        <ErrorState
          title="Task unavailable"
          description={contextError.message}
          action={
            <>
              <Button onClick={retryContext}>Retry linked task</Button>
              <Button onClick={() => setSelectedTaskId(null)}>Close linked task</Button>
            </>
          }
        />
      </div>
    );

  return (
    <div className="workspace">
      <aside className="pane pane-left">
        <LeftRail
          projectId={project.id}
          projectName={project.name}
          selectedTaskId={selectedTaskId}
          onSelectTask={setSelectedTaskId}
        />
      </aside>
      <main className="pane pane-center" aria-label="Task room">
        {selectedTaskId === null ? (
          <div className="pane-placeholder">
            <EmptyState
              icon={ListTodo}
              title="No task selected"
              description="Choose a task from the rail to view its room and activity."
            />
          </div>
        ) : (
          <TaskRoom taskId={selectedTaskId} />
        )}
      </main>
      <aside className="pane pane-right" aria-label="Task detail">
        {selectedTaskId === null ? (
          <div className="pane-placeholder pane-placeholder--inspector">
            <p className="pane-hint">
              <Icon icon={ListTodo} size={14} /> Task details, runs, and approvals appear here.
            </p>
          </div>
        ) : (
          <TaskDetailPanel taskId={selectedTaskId} onSelectTask={setSelectedTaskId} />
        )}
      </aside>
    </div>
  );
}
