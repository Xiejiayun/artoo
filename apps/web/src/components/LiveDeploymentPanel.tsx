import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Globe, RotateCcw, ShieldAlert } from "lucide-react";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { Badge, Button } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

function deploymentBadgeTone(status: string): "success" | "danger" | "warning" | "neutral" {
  if (status === "healthy_verified") return "success";
  if (status === "version_mismatch" || status === "failed") return "danger";
  if (status === "version_unproven" || status === "rolled_back") return "warning";
  return "neutral";
}

function deploymentStatusLabel(status: string): string {
  switch (status) {
    case "healthy_verified":
      return "LIVE VERSION VERIFIED";
    case "version_mismatch":
      return "VERSION MISMATCH (BLOCKED)";
    case "version_unproven":
      return "VERSION UNPROVEN";
    case "failed":
      return "PROBE FAILED";
    case "rolled_back":
      return "ROLLED BACK (NOT DELIVERED)";
    default:
      return "DEPLOY TRIGGERED";
  }
}

export function LiveDeploymentPanel({ projectId }: { projectId: string }): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const poll5s = usePollMs(5000);
  const deployments = useQuery({
    queryKey: queryKeys.liveDeployments(projectId),
    queryFn: () => api.listLiveDeployments(projectId),
    refetchInterval: poll5s,
  });

  const accept = useMutation({
    mutationFn: ({ deploymentId, outcome }: { deploymentId: string; outcome: "accepted" | "rejected" }) =>
      api.submitLiveBusinessAcceptance(projectId, deploymentId, {
        outcome,
        checklist: [
          {
            item: "Verified live target URL, release identity, and key product workflow",
            passed: outcome === "accepted",
          },
        ],
      }),
    onSuccess: () => query.invalidateQueries({ queryKey: queryKeys.liveDeployments(projectId) }),
  });

  const list = deployments.data?.deployments ?? [];
  if (list.length === 0 && !deployments.error) return null;

  return (
    <section className="os-card os-live-deployments u-stack-sm" aria-label="Target environment deployments">
      <header className="os-live-deployments__head">
        <div className="u-inline">
          <Globe size={16} aria-hidden="true" />
          <h2>Live Environment &amp; Business Acceptance</h2>
        </div>
        <Badge tone="neutral">{list.length} active</Badge>
      </header>
      <ActionError error={deployments.error ?? accept.error} />
      <ul className="linear-list os-live-deployment-list">
        {list.map((dep) => {
          const isHealthy = dep.status === "healthy_verified";
          const isRolledBack = dep.status === "rolled_back";
          return (
            <li key={dep.id} className="linear-list__row os-live-deployment-row" data-status={dep.status}>
              <div className="linear-list__main u-stack-sm">
                <div className="linear-list__title-row">
                  <strong className="linear-list__title">{dep.target_environment}</strong>
                  <Badge tone={deploymentBadgeTone(dep.status)} pulse={isHealthy}>
                    {deploymentStatusLabel(dep.status)}
                  </Badge>
                  {dep.business_acceptance && (
                    <Badge tone={dep.business_acceptance.outcome === "accepted" ? "success" : "danger"}>
                      Business Acceptance: {dep.business_acceptance.outcome.toUpperCase()}
                    </Badge>
                  )}
                </div>
                <div className="os-live-deployment-chips">
                  <span>
                    <span className="t-subtle">Commit</span>{" "}
                    <code className="ui-code-chip">{dep.deployed_commit_sha.slice(0, 12)}</code>
                  </span>
                  <span>
                    <span className="t-subtle">Release</span>{" "}
                    <code className="ui-code-chip">{dep.expected_release_id}</code>
                  </span>
                  <span>
                    <span className="t-subtle">Digest</span>{" "}
                    <code className="ui-code-chip">{dep.expected_artifact_digest.slice(0, 23)}…</code>
                  </span>
                </div>
                {isRolledBack && (
                  <p className="os-live-deployment-note">
                    <RotateCcw size={12} aria-hidden="true" /> Rolled back to last healthy release; delivery is withheld
                    until a verified probe succeeds.
                  </p>
                )}
                {dep.status === "version_mismatch" && (
                  <p className="os-live-deployment-note os-live-deployment-note--danger">
                    <ShieldAlert size={12} aria-hidden="true" /> Live target SHA/digest does not match expected verified
                    release. Business acceptance is blocked.
                  </p>
                )}
              </div>
              {isHealthy && !dep.business_acceptance && (
                <div className="os-live-deployment-actions">
                  <Button
                    size="sm"
                    variant="primary"
                    iconLeft={CheckCircle2}
                    loading={
                      accept.isPending &&
                      accept.variables?.deploymentId === dep.id &&
                      accept.variables?.outcome === "accepted"
                    }
                    disabled={accept.isPending}
                    onClick={() => accept.mutate({ deploymentId: dep.id, outcome: "accepted" })}
                  >
                    Confirm business acceptance
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={
                      accept.isPending &&
                      accept.variables?.deploymentId === dep.id &&
                      accept.variables?.outcome === "rejected"
                    }
                    disabled={accept.isPending}
                    onClick={() => accept.mutate({ deploymentId: dep.id, outcome: "rejected" })}
                  >
                    Reject live build
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
