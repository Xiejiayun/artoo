import { useMutation, useQueryClient } from "@tanstack/react-query";
import { OctagonX } from "lucide-react";
import { useEffect, useState } from "react";
import type { Run } from "@artoo/domain";
import { useApi } from "../app/ApiContext.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { queryKeys } from "../app/queryKeys.js";
import { Button } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export function CancelRun({
  runs,
  taskId,
  projectId,
}: {
  runs: Run[];
  taskId: string;
  projectId: string;
}): React.ReactNode {
  const api = useApi();
  const queryClient = useQueryClient();
  const active = runs.find((run) => ["queued", "starting", "running", "awaiting_input", "paused"].includes(run.status));
  const [confirmedRunId, setConfirmedRunId] = useState<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  // A task can finish one execution and start another while this control stays
  // mounted. A confirmation belongs only to the execution the user selected.
  useEffect(() => {
    setConfirmedRunId(null);
  }, [active?.id]);
  const mutation = useMutation({
    mutationFn: (runId: string) => api.cancelRun(runId, newIdempotencyKey()),
    onSuccess: async (result, runId) => {
      setConfirmedRunId(null);
      if ("stop_requested" in result && result.stop_requested === true) setStoppingRunId(runId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.tasks(projectId) }),
      ]);
    },
  });
  if (!active) return null;
  const stopping = stoppingRunId === active.id;
  return (
    <section className="cancel-run-panel u-stack-sm" aria-label="Run control">
      <ActionError error={mutation.error} />
      {stopping && (
        <p className="cancel-run-panel__status" role="status">
          Stop requested. Waiting for the node to confirm the process has closed. Its capacity remains occupied until
          closure is confirmed.
        </p>
      )}
      {confirmedRunId === active.id ? (
        <div className="cancel-run-panel__confirm u-stack-sm" role="group" aria-label="Confirm cancellation">
          <p>Stop this run and cancel its task? Work already written to the workspace is retained.</p>
          <p className="run-id">
            Run <span className="ui-code-chip">{confirmedRunId}</span>
          </p>
          <div className="action-row">
            <Button
              size="sm"
              variant="danger"
              loading={mutation.isPending}
              onClick={() => mutation.mutate(confirmedRunId)}
            >
              Confirm stop
            </Button>
            <Button size="sm" disabled={mutation.isPending} onClick={() => setConfirmedRunId(null)}>
              Keep running
            </Button>
          </div>
        </div>
      ) : (
        <div className="action-row">
          <Button
            size="sm"
            variant="danger"
            iconLeft={OctagonX}
            disabled={mutation.isPending || stopping}
            onClick={() => setConfirmedRunId(active.id)}
          >
            Stop run
          </Button>
        </div>
      )}
    </section>
  );
}
