import { DEPENDENCY_TYPES, type DependencyType, type Task } from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderGit2, Link2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { newIdempotencyKey } from "../api/idempotency.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { Badge, Button, Select } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export function TaskDependencies({ task }: { task: Task }): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const [prerequisite, setPrerequisite] = useState("");
  const [type, setType] = useState<DependencyType>("blocks");
  const dependencies = useQuery({
    queryKey: queryKeys.dependencies(task.id),
    queryFn: () => api.listDependencies(task.id),
  });
  const tasks = useQuery({
    queryKey: queryKeys.tasks(task.project_id),
    queryFn: () => api.listTasks(task.project_id),
  });
  const leases = useQuery({
    queryKey: queryKeys.leases(task.project_id),
    queryFn: () => api.listLeases(task.project_id),
    refetchInterval: usePollMs(10000),
  });
  const refresh = async (): Promise<void> => {
    await query.invalidateQueries({ queryKey: queryKeys.dependencies(task.id) });
  };
  const add = useMutation({
    mutationFn: () => api.createDependency(task.id, { depends_on_task_id: prerequisite, type }, newIdempotencyKey()),
    onSuccess: async () => {
      setPrerequisite("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDependency(task.id, id, newIdempotencyKey()),
    onSuccess: refresh,
  });
  const title = (id: string): string => tasks.data?.tasks.find((item) => item.id === id)?.title ?? id;
  const taskLeases = leases.data?.leases.filter((lease) => lease.task_id === task.id) ?? [];

  return (
    <section className="task-detail__section work-dependencies u-stack" aria-label="Dependencies and leases">
      <div className="u-stack-sm">
        <h3 className="task-detail__section-title">
          <Link2 size={14} aria-hidden="true" />
          Dependencies
          {dependencies.data ? <span className="work-count">{dependencies.data.dependencies.length}</span> : null}
        </h3>
        <ActionError error={dependencies.error ?? tasks.error ?? add.error ?? remove.error} />
        {dependencies.isLoading && <p role="status">Loading dependencies…</p>}
        {dependencies.data?.dependencies.length === 0 && <p className="work-help">No dependencies.</p>}
        {dependencies.data && dependencies.data.dependencies.length > 0 ? (
          <ul className="work-dependency-list">
            {dependencies.data.dependencies.map((dependency) => (
              <li className="work-dependency-item" key={dependency.id}>
                <div className="work-dependency-item__main">
                  <span className="work-dependency-item__label">
                    {title(dependency.from_task_id)} → {title(dependency.to_task_id)}
                  </span>
                  <Badge>{dependency.type.replaceAll("_", " ")}</Badge>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  iconLeft={Trash2}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(dependency.id)}
                >
                  Remove dependency
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="work-dependency-form u-stack-sm"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <Select
            label="Prerequisite task"
            value={prerequisite}
            required
            onChange={(event) => setPrerequisite(event.target.value)}
          >
            <option value="">Choose task</option>
            {tasks.data?.tasks
              .filter((item) => item.id !== task.id)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
          </Select>
          <Select
            label="Dependency type"
            value={type}
            onChange={(event) => setType(event.target.value as DependencyType)}
          >
            {DEPENDENCY_TYPES.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </Select>
          <Button type="submit" size="sm" iconLeft={Plus} disabled={!prerequisite} loading={add.isPending}>
            Add dependency
          </Button>
        </form>
      </div>

      <div className="work-leases u-stack-sm">
        <h3 className="task-detail__section-title">
          <FolderGit2 size={14} aria-hidden="true" />
          Workspace leases
          {leases.data ? <span className="work-count">{taskLeases.length}</span> : null}
        </h3>
        <ActionError error={leases.error} />
        {leases.isLoading && <p role="status">Loading leases…</p>}
        {leases.data && taskLeases.length === 0 && <p className="work-help">No workspace leases for this task.</p>}
        {taskLeases.length > 0 ? (
          <ul className="work-lease-list">
            {taskLeases.map((lease) => (
              <li className="work-lease-item" key={lease.id}>
                <code className="work-lease-item__path">{lease.path}</code>
                <div className="work-lease-item__meta">
                  <Badge tone={lease.status === "held" ? "info" : "neutral"}>
                    {lease.mode} · {lease.status}
                  </Badge>
                  {lease.expires_at ? (
                    <span className="work-help t-tabular">Expires {new Date(lease.expires_at).toLocaleString()}</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
