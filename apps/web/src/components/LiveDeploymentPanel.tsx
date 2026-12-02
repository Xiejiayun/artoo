import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
    mutationFn: (deploymentId: string) =>
      api.submitLiveBusinessAcceptance(projectId, deploymentId, {
        outcome: "accepted",
        checklist: [{ item: "Verified live target URL, release identity, and key product workflow", passed: true }],
      }),
    onSuccess: () => query.invalidateQueries({ queryKey: queryKeys.liveDeployments(projectId) }),
  });

  const list = deployments.data?.deployments ?? [];
  if (list.length === 0 && !deployments.error) return null;

  return (
    <section className="u-stack-sm" aria-label="Target environment deployments">
      <h2>Live Environment &amp; Business Acceptance</h2>
      <ActionError error={deployments.error ?? accept.error} />
      <ul className="linear-list">
        {list.map((dep) => (
          <li key={dep.id} className="linear-list__row">
            <div className="linear-list__main">
              <div className="linear-list__title-row">
                <strong className="linear-list__title">{dep.target_environment}</strong>
                <Badge tone={deploymentBadgeTone(dep.status)}>{deploymentStatusLabel(dep.status)}</Badge>
                {dep.business_acceptance && (
                  <Badge tone={dep.business_acceptance.outcome === "accepted" ? "success" : "danger"}>
                    Business Acceptance: {dep.business_acceptance.outcome.toUpperCase()}
                  </Badge>
                )}
              </div>
              <p className="linear-list__meta">
                Commit <code>{dep.deployed_commit_sha.slice(0, 12)}</code> · Release{" "}
                <code>{dep.expected_release_id}</code> · Digest{" "}
                <code>{dep.expected_artifact_digest.slice(0, 23)}…</code>
              </p>
            </div>
            {dep.status === "healthy_verified" && !dep.business_acceptance && (
              <Button
                size="sm"
                variant="primary"
                loading={accept.isPending && accept.variables === dep.id}
                onClick={() => accept.mutate(dep.id)}
              >
                Confirm business acceptance
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
