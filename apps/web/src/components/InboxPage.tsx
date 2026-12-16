import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Inbox as InboxIcon, OctagonAlert, ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { Badge, Button, EmptyState } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import "../ui/linear-workbench.css";

/**
 * Cross-project Needs My Attention Inbox:
 * Reads the exact same node-owned verification SSOT as Progress, Tasks, and Review.
 */
export function InboxPage(): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const poll5s = usePollMs(5000);
  const inbox = useQuery({
    queryKey: queryKeys.unifiedInbox,
    queryFn: () => api.getUnifiedInbox(),
    refetchInterval: poll5s,
  });

  const accept = useMutation({
    mutationFn: (reqId: string) => api.acceptRequirement(reqId),
    onSuccess: async () => {
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.unifiedInbox }),
        query.invalidateQueries({ queryKey: queryKeys.projectRequirements() }),
      ]);
    },
  });

  const data = inbox.data;

  return (
    <section className="product-page linear-workbench u-stack" aria-label="Needs my attention inbox">
      <header className="os-page-heading">
        <div>
          <span className="os-eyebrow">
            <InboxIcon size={13} aria-hidden="true" />
            Inbox · Single Source of Truth
          </span>
          <h1>Needs your attention</h1>
          <p>Decisions waiting on you first, followed by failing checks and verified deliverables ready to accept.</p>
        </div>
      </header>

      <ActionError error={inbox.error ?? accept.error} />

      {inbox.isLoading && (
        <p className="t-small t-muted" role="status">
          Loading attention queue…
        </p>
      )}

      {data && (
        <div className="linear-summary-strip" role="region" aria-label="Inbox summary counts">
          <div className="linear-summary-cell" data-active={data.counts.decision_needed > 0} data-tone="warning">
            <span className="linear-summary-cell__label">Decisions needed</span>
            <strong className="t-tabular">{data.counts.decision_needed}</strong>
          </div>
          <div className="linear-summary-cell" data-active={data.counts.verification_failed > 0} data-tone="danger">
            <span className="linear-summary-cell__label">Verification failed</span>
            <strong className="t-tabular">{data.counts.verification_failed}</strong>
          </div>
          <div className="linear-summary-cell" data-active={data.counts.ready_for_acceptance > 0} data-tone="success">
            <span className="linear-summary-cell__label">Ready to accept</span>
            <strong className="t-tabular">{data.counts.ready_for_acceptance}</strong>
          </div>
          <div className="linear-summary-cell" data-active={data.counts.blocker_open > 0} data-tone="danger">
            <span className="linear-summary-cell__label">Open blockers</span>
            <strong className="t-tabular">{data.counts.blocker_open}</strong>
          </div>
        </div>
      )}

      {data && data.items.length === 0 && (
        <EmptyState
          icon={CheckCircle2}
          title="Nothing waiting on you"
          description="Your team is executing within your authorization scope. Check Ideas or Overview to inspect live progress."
          action={
            <Link className="os-primary-link" to="/ideas">
              Open Ideas
            </Link>
          }
        />
      )}

      {data && data.items.length > 0 && (
        <div className="ui-panel linear-list-panel">
          <ul className="linear-list" aria-label="Attention queue">
            {data.items.map((item) => (
              <li key={item.id} className="linear-list__row" data-kind={item.kind}>
                <div className="linear-list__main">
                  <div className="linear-list__title-row">
                    <span className="linear-list__kind-icon" data-kind={item.kind} aria-hidden="true">
                      {item.kind === "verification_failed" ? (
                        <ShieldAlert size={14} />
                      ) : item.kind === "decision_needed" ? (
                        <AlertTriangle size={14} />
                      ) : item.kind === "blocker_open" ? (
                        <OctagonAlert size={14} />
                      ) : (
                        <CheckCircle2 size={14} />
                      )}
                    </span>
                    <strong className="linear-list__title">{item.title}</strong>
                    <Badge
                      tone={
                        item.kind === "verification_failed" || item.kind === "blocker_open"
                          ? "danger"
                          : item.kind === "decision_needed"
                            ? "warning"
                            : "success"
                      }
                    >
                      {item.kind === "verification_failed"
                        ? `FAILED ${item.verification ? `${item.verification.passed}/${item.verification.total}` : ""}`.trim()
                        : item.kind === "ready_for_acceptance"
                          ? `PASSED ${item.verification ? `${item.verification.passed}/${item.verification.total}` : ""}`.trim()
                          : item.kind === "decision_needed"
                            ? "DECISION NEEDED"
                            : "BLOCKED"}
                    </Badge>
                  </div>
                  <div className="linear-list__meta">
                    <span className="ui-code-chip">{item.project_name}</span>
                    {item.affected_code && <code className="ui-code-chip">{item.affected_code}</code>}
                    <span className="linear-list__reason">{item.reason}</span>
                  </div>
                </div>
                <div className="action-row linear-list__actions">
                  {item.kind === "decision_needed" && (
                    <Link className="os-secondary-link" to="/ideas">
                      Decide in Ideas
                    </Link>
                  )}
                  {item.kind === "verification_failed" && (
                    <Link className="os-secondary-link" to="/review">
                      Inspect failure
                    </Link>
                  )}
                  {item.kind === "blocker_open" && (
                    <Link className="os-secondary-link" to="/board">
                      Open board
                    </Link>
                  )}
                  {item.kind === "ready_for_acceptance" && (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={accept.isPending && accept.variables === item.entity_id}
                      onClick={() => accept.mutate(item.entity_id)}
                    >
                      Accept deliverable
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
