import type { ProjectSquadV1 } from "@artoo/domain";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Sparkles } from "lucide-react";
import { useApi } from "../app/ApiContext.js";
import { useProjectSquad } from "../app/useProjectSquad.js";
import { queryKeys } from "../app/queryKeys.js";
import type { BootstrapResponse } from "../api/types.js";
import { Badge, Button, Modal } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import { TeamPresetModal } from "./TeamPresetModal.js";

function SquadForm({
  squad,
  bootstrap,
  onSaved,
}: {
  squad: ProjectSquadV1;
  bootstrap: BootstrapResponse;
  onSaved: () => void;
}): React.ReactNode {
  const api = useApi(),
    query = useQueryClient();
  const [ids, setIds] = useState(squad.agent_ids);
  const [revision] = useState(squad.revision);
  const save = useMutation({
    mutationFn: () => api.putProjectSquad(squad.project_id, revision, ids),
    onSuccess: async (result) => {
      query.setQueryData(queryKeys.projectSquad(squad.project_id), result);
      await Promise.all([
        query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        query.invalidateQueries({ queryKey: queryKeys.projectControlView(squad.project_id) }),
      ]);
      onSaved();
    },
  });
  const options = [
    ...bootstrap.agents.map((agent) => ({ id: agent.id, name: agent.display_name })),
    ...squad.agent_ids
      .filter((id) => !bootstrap.agents.some((agent) => agent.id === id))
      .map((id) => ({ id, name: `${id} (unavailable)` })),
  ];
  return (
    <form
      className="cowork-resource-form u-stack"
      aria-label="Project Squad members"
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending) save.mutate();
      }}
    >
      <p>
        Choose logical Agents for this shared project. Eligible execution instances may belong to this project or be
        shared across the organization. Instances bound to other projects remain outside this squad.
      </p>
      <fieldset disabled={save.isPending} className="cowork-squad-options">
        <legend>Team members</legend>
        {options.map((agent) => (
          <label key={agent.id}>
            <input
              type="checkbox"
              checked={ids.includes(agent.id)}
              onChange={(event) =>
                setIds((current) =>
                  event.target.checked ? [...current, agent.id] : current.filter((id) => id !== agent.id),
                )
              }
            />
            <span>
              <strong>{agent.name}</strong>
              <small>
                {
                  bootstrap.agent_instances.filter(
                    (instance) =>
                      instance.agent_id === agent.id &&
                      (instance.project_id === squad.project_id || instance.project_id === null),
                  ).length
                }{" "}
                eligible scoped instances
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      <ActionError error={save.error} />
      {save.isError && (
        <p>Your selection is retained. A conflicting edit requires reopening the latest squad before saving.</p>
      )}
      <Button type="submit" variant="primary" loading={save.isPending}>
        Save project Squad
      </Button>
    </form>
  );
}
export function ProjectSquadEditor({
  projectId,
  bootstrap,
}: {
  projectId: string;
  bootstrap: BootstrapResponse;
}): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const squad = useProjectSquad(projectId, bootstrap);
  const [open, setOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const canManage = ["owner", "admin"].includes(bootstrap.user.role);
  const refresh = () =>
    Promise.all([
      query.invalidateQueries({ queryKey: queryKeys.bootstrap }),
      query.invalidateQueries({ queryKey: queryKeys.projectSquad(projectId) }),
      query.invalidateQueries({ queryKey: queryKeys.projectControlView(projectId) }),
    ]);
  const claim = useMutation({
    mutationFn: (instanceId: string) => api.claimAgentInstance(instanceId, projectId),
    onSuccess: refresh,
  });
  const release = useMutation({
    mutationFn: (instanceId: string) => api.releaseAgentInstance(instanceId),
    onSuccess: refresh,
  });
  const clone = useMutation({
    mutationFn: (sourceInstanceId: string) =>
      api.cloneProjectInstance(projectId, { source_instance_id: sourceInstanceId }),
    onSuccess: refresh,
  });
  const projectInstances = bootstrap.agent_instances.filter((item) => item.project_id === projectId);
  const idleInstances = bootstrap.agent_instances.filter((item) => item.project_id == null);
  const otherInstances = bootstrap.agent_instances.filter(
    (item) => item.project_id != null && item.project_id !== projectId,
  );
  return (
    <section className="cowork-squad-settings u-stack-sm" aria-label="Project logical Squad">
      <div className="cowork-squad-settings__head">
        <h3>Project Squad</h3>
        <Badge>
          {squad.squad?.source === "configured"
            ? "Explicit membership"
            : squad.squad
              ? "Derived from legacy instance bindings"
              : "Membership unknown"}
        </Badge>
        {canManage && (
          <Button size="sm" disabled={!squad.squad || squad.isError} onClick={() => setOpen(true)}>
            Configure project Squad
          </Button>
        )}
      </div>
      <p>
        {squad.squad
          ? `${squad.squad.agent_ids.length} logical Agents · ${squad.instances.length} scoped execution instances`
          : "Loading project membership…"}
      </p>
      {projectInstances.length === 0 && (
        <div className="cowork-empty-team-guide u-stack-sm" role="status">
          <strong>This project starts with 0 dedicated instances.</strong>
          <p>
            Each Agent Instance is exclusively isolated to one project with its own workspace and memory scope. Claim an
            idle instance, clone an isolated instance, or provision a recommended multi-CLI Agent Team.
          </p>
          {canManage && bootstrap.computers.length > 0 && (
            <div className="action-row">
              <Button size="sm" variant="primary" iconLeft={Sparkles} onClick={() => setPresetOpen(true)}>
                Provision Recommended Team
              </Button>
            </div>
          )}
        </div>
      )}
      {canManage && (idleInstances.length > 0 || otherInstances.length > 0 || projectInstances.length > 0) && (
        <div className="cowork-squad-isolation" aria-label="Dedicated instance isolation">
          {projectInstances.map((instance) => (
            <div key={instance.id} className="cowork-squad-isolation__row">
              <span>
                <strong>{instance.runtime}</strong> · <code className="ui-code-chip">{instance.id}</code>
                {instance.memory_scope ? (
                  <>
                    {" "}
                    · scope <code className="ui-code-chip">{instance.memory_scope}</code>
                  </>
                ) : null}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={release.isPending}
                onClick={() => release.mutate(instance.id)}
              >
                Release instance
              </Button>
            </div>
          ))}
          {idleInstances.map((instance) => (
            <div key={instance.id} className="cowork-squad-isolation__row">
              <span>
                Idle <strong>{instance.runtime}</strong> (<code className="ui-code-chip">{instance.id}</code>)
              </span>
              <Button size="sm" disabled={claim.isPending} onClick={() => claim.mutate(instance.id)}>
                Claim for project
              </Button>
            </div>
          ))}
          {otherInstances.slice(0, 3).map((instance) => (
            <div key={instance.id} className="cowork-squad-isolation__row">
              <span>
                Bound to another project ({instance.runtime} · <code className="ui-code-chip">{instance.id}</code>)
              </span>
              <Button size="sm" variant="ghost" disabled={clone.isPending} onClick={() => clone.mutate(instance.id)}>
                Clone isolated instance
              </Button>
            </div>
          ))}
        </div>
      )}
      <ActionError error={squad.error ?? claim.error ?? release.error ?? clone.error} />
      {squad.isError && (
        <Button size="sm" onClick={() => void squad.refetch()}>
          Reload project Squad
        </Button>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Configure project Squad">
        {open && squad.squad && <SquadForm squad={squad.squad} bootstrap={bootstrap} onSaved={() => setOpen(false)} />}
      </Modal>
      <TeamPresetModal
        open={presetOpen}
        onClose={() => setPresetOpen(false)}
        bootstrap={bootstrap}
        defaultProjectId={projectId}
      />
    </section>
  );
}
