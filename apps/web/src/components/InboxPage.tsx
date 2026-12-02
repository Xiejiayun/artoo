import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Inbox as InboxIcon, ShieldAlert } from "lucide-react";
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
            <InboxIcon size={14} aria-hidden="true" />
            Inbox · Single Source of Truth
          </span>
          <h1>Needs your attention</h1>
          <p>Decisions waiting on you first, followed by failing checks and verified deliverables ready to accept.</p>
        </div>
      </header>

      <ActionError error={inbox.error ?? accept.error} />

      {data && (
        <div className="linear-summary-strip" role="region" aria-label="Inbox summary counts">
          <span>
            <strong>{data.counts.decision_needed}</strong> decisions needed
          </span>
          <span>
            <strong>{data.counts.verification_failed}</strong> verification failed
          </span>
          <span>
            <strong>{data.counts.ready_for_acceptance}</strong> ready to accept
          </span>
          <span>
            <strong>{data.counts.blocker_open}</strong> open blockers
          </span>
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
        <ul className="linear-list" aria-label="Attention queue">
          {data.items.map((item) => (
            <li key={item.id} className="linear-list__row" data-kind={item.kind}>
              <div className="linear-list__main">
                <div className="linear-list__title-row">
                  {item.kind === "verification_failed" ? (
                    <ShieldAlert size={15} aria-hidden="true" />
                  ) : item.kind === "decision_needed" ? (
                    <AlertTriangle size={15} aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={15} aria-hidden="true" />
                  )}
                  <strong className="linear-list__title">{item.title}</strong>
                  <Badge
                    tone={
                      item.kind === "verification_failed"
                        ? "danger"
                        : item.kind === "decision_needed" || item.kind === "blocker_open"
                          ? "warning"
                          : "success"
                    }
                  >
                    {item.kind === "verification_failed"
                      ? `FAILED ${item.verification ? `${item.verification.passed}/${item.verification.total}` : ""}`
                      : item.kind === "ready_for_acceptance"
                        ? `PASSED ${item.verification ? `${item.verification.passed}/${item.verification.total}` : ""}`
                        : item.kind === "decision_needed"
                          ? "DECISION NEEDED"
                          : "BLOCKED"}
                  </Badge>
                </div>
                <p className="linear-list__meta">
                  {item.project_name}
                  {item.affected_code ? ` · ${item.affected_code}` : ""} · {item.reason}
                </p>
              </div>
              <div className="action-row">
                {item.kind === "decision_needed" && (
                  <Link className="os-secondary-link" to="/ideas">
                    Decide in Ideas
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
      )}
    </section>
  );
}
