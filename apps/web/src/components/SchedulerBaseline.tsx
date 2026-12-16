import { useQuery } from "@tanstack/react-query";
import { Activity, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useApi } from "../app/ApiContext.js";
import { Button, Icon } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

function duration(value: number | null): string {
  return value === null ? "No samples" : `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} s`;
}

function BaselineData({ projectId }: { projectId: string }): React.ReactNode {
  const api = useApi();
  const query = useQuery({
    queryKey: ["scheduler-observations", projectId],
    queryFn: () => api.getSchedulerObservations(projectId),
  });
  const data = query.data;
  return (
    <div className="settings-section__body scheduler-baseline u-stack">
      <div className="action-row">
        <Button
          size="sm"
          variant="secondary"
          iconLeft={RefreshCw}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh baseline
        </Button>
      </div>
      {query.isPending && <p role="status">Loading scheduler baseline…</p>}
      <ActionError error={query.error} />
      {data && (
        <>
          <p className="t-small t-muted t-tabular">
            Completed measurements from {new Date(data.window.from).toLocaleString()} to{" "}
            {new Date(data.window.to).toLocaleString()}.
          </p>
          <dl className="scheduler-baseline__grid">
            <div>
              <dt>Mean queue time</dt>
              <dd className="t-tabular">
                {duration(data.queue.mean_ms)} · {data.queue.samples} measured / {data.queue.assignments} assignments
              </dd>
            </div>
            <div>
              <dt>Mean execution time</dt>
              <dd className="t-tabular">
                {duration(data.execution.mean_ms)} · {data.execution.samples} samples
              </dd>
            </div>
            <div>
              <dt>Failure rate</dt>
              <dd className="t-tabular">
                {data.failure.rate === null ? "No samples" : `${(data.failure.rate * 100).toFixed(1)}%`} ·{" "}
                {data.failure.failed_runs} failed / {data.failure.terminal_runs} terminal runs
              </dd>
            </div>
            <div>
              <dt>Hanging tasks now</dt>
              <dd className="t-tabular">
                {data.current.hanging_tasks} · active attempts older than {duration(data.hanging_after_ms)}
              </dd>
            </div>
            <div>
              <dt>Disconnected processes awaiting closure</dt>
              <dd className="t-tabular">{data.current.unconfirmed_disconnect_runs}</dd>
            </div>
          </dl>
          <p className="t-caption t-subtle t-tabular">
            Observed at {new Date(data.observed_at).toLocaleString()}. Missing measurements remain unknown. Paused and
            awaiting-input attempts are included in hanging tasks.
          </p>
        </>
      )}
    </div>
  );
}

/** Fetch only when the user opens this project-specific observation panel. */
export function SchedulerBaseline({ projectId }: { projectId: string }): React.ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <details className="settings-section" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="scheduler-baseline__summary">
        <Icon icon={Activity} size={14} />
        Scheduler baseline · last seven days
      </summary>
      {open && <BaselineData key={projectId} projectId={projectId} />}
    </details>
  );
}
