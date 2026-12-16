import type {
  DeployTriggerMode,
  ProjectAuthorizationMode,
  ProjectAuthorizationV1,
  RollbackPolicy,
} from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { BootstrapResponse } from "../api/types.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { Badge, Button, Input, Select } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

function GovernanceForm({
  projectId,
  auth,
  bootstrap,
}: {
  projectId: string;
  auth: ProjectAuthorizationV1;
  bootstrap: BootstrapResponse;
}): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const [mode, setMode] = useState<ProjectAuthorizationMode>(auth.mode);
  const [decisionMakerId, setDecisionMakerId] = useState<string>(auth.decision_maker_agent_id ?? "");
  const [deployTrigger, setDeployTrigger] = useState<DeployTriggerMode>(auth.scope.deploy_trigger);
  const [rollbackPolicy, setRollbackPolicy] = useState<RollbackPolicy>(auth.scope.rollback_policy);
  const [targetEnv, setTargetEnv] = useState<string>(auth.scope.target_environment ?? "");
  const [allowAutoMerge, setAllowAutoMerge] = useState<boolean>(auth.scope.allow_auto_merge);
  const [allowAutoDeploy, setAllowAutoDeploy] = useState<boolean>(auth.scope.allow_auto_deploy);
  const [maxConcurrentRuns, setMaxConcurrentRuns] = useState<number>(auth.scope.max_concurrent_runs);
  const [maxAutoRepairs, setMaxAutoRepairs] = useState<number>(auth.scope.max_auto_repairs);

  const canManage = ["owner", "admin"].includes(bootstrap.user.role);
  const refresh = () =>
    Promise.all([
      query.invalidateQueries({ queryKey: queryKeys.projectAuthorization(projectId) }),
      query.invalidateQueries({ queryKey: queryKeys.projectDecisions(projectId) }),
    ]);

  const save = useMutation({
    mutationFn: () =>
      api.putProjectAuthorization(projectId, {
        expected_version: auth.version,
        mode,
        decision_maker_agent_id: mode === "delegated_team" ? decisionMakerId || null : null,
        scope: {
          ...auth.scope,
          deploy_trigger: deployTrigger,
          rollback_policy: rollbackPolicy,
          target_environment: targetEnv.trim() || null,
          allow_auto_merge: allowAutoMerge,
          allow_auto_deploy: allowAutoDeploy,
          max_concurrent_runs: maxConcurrentRuns,
          max_auto_repairs: maxAutoRepairs,
        },
      }),
    onSuccess: refresh,
  });

  const revoke = useMutation({
    mutationFn: () => api.revokeProjectAuthorization(projectId, auth.version),
    onSuccess: refresh,
  });

  return (
    <form
      className="governance-panel"
      aria-label="Project authorization and decision-maker"
      onSubmit={(e) => {
        e.preventDefault();
        if (!save.isPending) save.mutate();
      }}
    >
      <div className="action-row">
        <Badge tone={auth.status === "active" ? "success" : "warning"}>
          {auth.status === "active" ? `Authorization v${auth.version}` : `Revoked (v${auth.version})`}
        </Badge>
        <Badge>{auth.mode === "delegated_team" ? "Delegated Team (全权托管)" : "Key Checkpoints (关键节点确认)"}</Badge>
      </div>

      <div className="governance-grid">
        <Select
          label="Authorization mode"
          value={mode}
          disabled={!canManage || save.isPending}
          onChange={(e) => setMode(e.target.value as ProjectAuthorizationMode)}
        >
          <option value="key_checkpoints">Key checkpoints (confirm scope &amp; release)</option>
          <option value="delegated_team">Delegated team (appoint project decision-maker)</option>
        </Select>
        {mode === "delegated_team" && (
          <Select
            label="Project decision-maker (logical Agent)"
            value={decisionMakerId}
            disabled={!canManage || save.isPending}
            onChange={(e) => setDecisionMakerId(e.target.value)}
          >
            <option value="">Select logical Agent…</option>
            {bootstrap.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.display_name} ({agent.kind})
              </option>
            ))}
          </Select>
        )}
        <Select
          label="Deployment trigger"
          value={deployTrigger}
          disabled={!canManage || save.isPending}
          onChange={(e) => setDeployTrigger(e.target.value as DeployTriggerMode)}
        >
          <option value="unconfigured">Unconfigured (PR only, no auto-merge/deploy)</option>
          <option value="deploy_on_merge">Deploy on merge to main (gate before merge)</option>
          <option value="post_merge_manual">Separate deploy after merge (gate before deploy)</option>
        </Select>
        <Select
          label="Rollback policy"
          value={rollbackPolicy}
          disabled={!canManage || save.isPending}
          onChange={(e) => setRollbackPolicy(e.target.value as RollbackPolicy)}
        >
          <option value="manual_only">Manual rollback only</option>
          <option value="auto_last_healthy">Auto-rollback to last healthy version on probe failure</option>
        </Select>
        <Input
          className="governance-grid__wide"
          label="Target deployment environment URL / name"
          value={targetEnv}
          disabled={!canManage || save.isPending}
          onChange={(e) => setTargetEnv(e.target.value)}
          placeholder="https://changelog.example.com"
        />
        <Input
          label="Max concurrent runs"
          type="number"
          min={1}
          max={16}
          value={String(maxConcurrentRuns)}
          disabled={!canManage || save.isPending}
          onChange={(e) => setMaxConcurrentRuns(Math.max(1, Math.min(16, Number(e.target.value) || 1)))}
        />
        <Input
          label="Max auto-repairs"
          type="number"
          min={0}
          max={10}
          value={String(maxAutoRepairs)}
          disabled={!canManage || save.isPending}
          onChange={(e) => setMaxAutoRepairs(Math.max(0, Math.min(10, Number(e.target.value) || 0)))}
        />
      </div>

      <div className="governance-toggles">
        <label className="governance-toggle-row">
          <span className="governance-toggle-row__text">
            <span className="governance-toggle-row__title">Allow auto-merge within scope</span>
            <span className="governance-toggle-row__desc">
              Permit merge after required CI and node-verified checks pass.
            </span>
          </span>
          <input
            type="checkbox"
            checked={allowAutoMerge}
            disabled={!canManage || save.isPending}
            onChange={(e) => setAllowAutoMerge(e.target.checked)}
          />
        </label>
        <label className="governance-toggle-row">
          <span className="governance-toggle-row__text">
            <span className="governance-toggle-row__title">Allow auto-deploy within scope</span>
            <span className="governance-toggle-row__desc">
              Trigger validated release executor for immutable target commits.
            </span>
          </span>
          <input
            type="checkbox"
            checked={allowAutoDeploy}
            disabled={!canManage || save.isPending}
            onChange={(e) => setAllowAutoDeploy(e.target.checked)}
          />
        </label>
      </div>

      <ActionError error={save.error ?? revoke.error} />
      {canManage && (
        <div className="action-row">
          <Button type="submit" variant="primary" loading={save.isPending}>
            Save authorization
          </Button>
          {auth.version > 0 && auth.status === "active" && (
            <Button type="button" variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate()}>
              Revoke authorization
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

export function ProjectGovernanceEditor({
  projectId,
  bootstrap,
}: {
  projectId: string;
  bootstrap: BootstrapResponse;
}): React.ReactNode {
  const api = useApi();
  const authQuery = useQuery({
    queryKey: queryKeys.projectAuthorization(projectId),
    queryFn: () => api.getProjectAuthorization(projectId),
  });
  const decisionsQuery = useQuery({
    queryKey: queryKeys.projectDecisions(projectId),
    queryFn: () => api.listProjectDecisions(projectId),
  });
  return (
    <section className="governance-panel" aria-label="Project governance and decision-maker">
      <div className="governance-header">
        <h3>Authorization &amp; Project Decision-Maker</h3>
      </div>
      <ActionError error={authQuery.error ?? decisionsQuery.error} />
      {authQuery.data && (
        <GovernanceForm
          key={`${projectId}:${authQuery.data.authorization.version}`}
          projectId={projectId}
          auth={authQuery.data.authorization}
          bootstrap={bootstrap}
        />
      )}
      {decisionsQuery.data && decisionsQuery.data.decisions.length > 0 && (
        <div className="governance-decisions" aria-label="Recent immutable project decisions">
          <h4>Recent Decisions</h4>
          <ul>
            {decisionsQuery.data.decisions.slice(0, 5).map((d) => (
              <li key={d.id}>
                <strong>{d.subject_kind}</strong>{" "}
                <span className="ui-code-chip">
                  {d.subject_id} · rev {d.subject_revision}
                </span>
                <span>→</span>
                <Badge>{d.outcome}</Badge>
                <span>decided by</span>
                <code className="ui-code-chip">
                  {d.decider_kind === "user" ? d.decider_user_id : `agent:${d.decider_agent_id}`}
                </code>
                <span className="t-subtle">
                  (auth v{d.authorization_version} by <code>{d.authorized_by_user_id}</code>)
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
