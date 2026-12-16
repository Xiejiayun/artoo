import { canProposePlan, type Goal, type StartDiscussionRequest } from "@artoo/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles, Users } from "lucide-react";
import { useState } from "react";
import { newIdempotencyKey } from "../api/idempotency.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs, useSubscription } from "../app/RealtimeContext.js";
import { useProjectSquad } from "../app/useProjectSquad.js";
import { Badge, Button, Input, Select } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import { RoomConversation } from "./RoomConversation.js";
import "../ui/work-insights.css";

/** Discussion produces a proposal; the existing plan accept action creates work. */
export function GoalDiscussion({ goal }: { goal: Goal }): React.ReactNode {
  const api = useApi(),
    query = useQueryClient();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [rounds, setRounds] = useState(2),
    [minutes, setMinutes] = useState(15);
  const [roomId, setRoomId] = useState("");
  const [openThread, setOpenThread] = useState<string | null>(null);
  const bootstrap = useQuery({ queryKey: queryKeys.bootstrap, queryFn: () => api.bootstrap() });
  const squad = useProjectSquad(goal.project_id, bootstrap.data);
  const channels = useQuery({
    queryKey: queryKeys.channels(goal.project_id),
    queryFn: () => api.listChannels(goal.project_id),
  });
  const sessions = useQuery({
    queryKey: queryKeys.discussions(goal.id),
    queryFn: () => api.listDiscussions(goal.id),
    refetchInterval: usePollMs(5000),
  });
  useSubscription(goal.room_id ? [`room:${goal.room_id}`] : []);
  const refresh = async () => {
    await Promise.all([
      query.invalidateQueries({ queryKey: queryKeys.discussions(goal.id) }),
      query.invalidateQueries({ queryKey: queryKeys.plans(goal.id) }),
    ]);
  };
  const start = useMutation({
    mutationFn: (body: StartDiscussionRequest) => api.startDiscussion(goal.id, body, newIdempotencyKey()),
    onSuccess: async ({ discussion }) => {
      setOpenThread(discussion.id);
      await refresh();
    },
    onError: refresh,
  });
  const action = useMutation({
    mutationFn: ({ id, name }: { id: string; name: "cancel" | "propose" }) =>
      name === "cancel"
        ? api.cancelDiscussion(id, newIdempotencyKey())
        : api.proposeDiscussionPlan(id, newIdempotencyKey()),
    onSuccess: refresh,
    onError: refresh,
  });
  const active = sessions.data?.discussions.some((discussion) => ["running", "stopping"].includes(discussion.status));
  const instances = squad.instances;
  const members = Object.entries(selected).map(([agent_instance_id, role]) => ({
    agent_instance_id,
    role: role.trim(),
  }));
  const unavailable = members.some(
    (member) =>
      !instances.some(
        (instance) =>
          instance.id === member.agent_instance_id &&
          instance.status !== "disabled" &&
          instance.config.enabled !== false,
      ),
  );
  const invalidBounds =
    !Number.isInteger(rounds) || rounds < 1 || rounds > 3 || !Number.isInteger(minutes) || minutes < 2 || minutes > 60;
  return (
    <section className="insights-agent-planning u-stack" aria-label="Agent planning">
      <div className="insights-section-heading">
        <Users size={16} aria-hidden="true" />
        <h3>Agent planning</h3>
      </div>
      <p className="insights-help">
        Build a plan together. Choose agents to propose and challenge the approach, then review their plan before
        creating tasks.
      </p>
      <ActionError
        error={bootstrap.error ?? squad.error ?? sessions.error ?? channels.error ?? start.error ?? action.error}
      />
      {canProposePlan(goal.status, !!goal.current_plan_id) && (
        <details className="insights-planning-setup">
          <summary>Choose planning agents</summary>
          <form
            className="u-stack-sm insights-discussion-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (
                active ||
                start.isPending ||
                unavailable ||
                invalidBounds ||
                members.length < 2 ||
                members.some((member) => !member.role)
              )
                return;
              start.mutate({
                participants: members,
                rounds,
                max_minutes: minutes,
                ...(roomId ? { room_id: roomId } : {}),
              });
            }}
          >
            <fieldset disabled={active || start.isPending}>
              <legend>Choose 2–6 agents and their roles</legend>
              {instances.map((instance) => {
                const checked = Object.hasOwn(selected, instance.id);
                const name =
                  bootstrap.data?.agents.find((agent) => agent.id === instance.agent_id)?.display_name ??
                  instance.runtime;
                const computer =
                  bootstrap.data?.computers.find((node) => node.id === instance.computer_id)?.display_name ??
                  instance.computer_id;
                const disabled = instance.status === "disabled" || instance.config.enabled === false;
                const presence = bootstrap.data?.computers.find((node) => node.id === instance.computer_id)?.status;
                return (
                  <div key={instance.id} className={`insights-participant${checked ? " is-selected" : ""}`}>
                    <label>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && (members.length >= 6 || disabled)}
                        onChange={(event) =>
                          setSelected((current) => {
                            const next = { ...current };
                            if (event.target.checked)
                              next[instance.id] =
                                Object.keys(current).length === 0 ? "Design and synthesis" : "Review and verification";
                            else delete next[instance.id];
                            return next;
                          })
                        }
                      />
                      <span>
                        <strong>{name}</strong>
                        <small>
                          {computer} · {instance.runtime} · {disabled ? "disabled" : (presence ?? instance.status)}
                        </small>
                      </span>
                    </label>
                    {checked && (
                      <Input
                        label={`${name} discussion role`}
                        value={selected[instance.id]}
                        required
                        maxLength={200}
                        onChange={(event) => setSelected({ ...selected, [instance.id]: event.target.value })}
                      />
                    )}
                  </div>
                );
              })}
              {instances.length < 2 && (
                <p className="insights-help">
                  Assign at least two agent instances to this project&apos;s squad to start a discussion.
                </p>
              )}
              <div className="insights-two-fields">
                <Input
                  label="Discussion rounds"
                  type="number"
                  min={1}
                  max={3}
                  value={rounds}
                  required
                  onChange={(event) => setRounds(Number(event.target.value))}
                />
                <Input
                  label="Discussion time limit (minutes)"
                  type="number"
                  min={2}
                  max={60}
                  value={minutes}
                  required
                  onChange={(event) => setMinutes(Number(event.target.value))}
                />
              </div>
              <Select label="Discussion location" value={roomId} onChange={(event) => setRoomId(event.target.value)}>
                <option value="">This goal’s conversation</option>
                {channels.data?.channels.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    #{channel.name}
                  </option>
                ))}
              </Select>
            </fieldset>
            <p className="insights-help">
              {members.length}/6 agents selected. The first agent writes the synthesis. Planning uses read-only runtime
              tools and may incur model usage; waiting for an offline agent counts toward the limit.
            </p>
            {unavailable && (
              <p className="insights-warning" role="status">
                A selected agent is no longer available. Clear the selection and choose available agents.
              </p>
            )}
            {unavailable && (
              <Button size="sm" disabled={active || start.isPending} onClick={() => setSelected({})}>
                Clear agent selection
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              iconLeft={Sparkles}
              loading={start.isPending}
              disabled={
                active ||
                sessions.isLoading ||
                !!sessions.error ||
                unavailable ||
                invalidBounds ||
                members.length < 2 ||
                members.some((member) => !member.role)
              }
            >
              Start planning discussion
            </Button>
          </form>
        </details>
      )}
      {sessions.isLoading && (
        <p className="insights-help" role="status">
          Loading discussions…
        </p>
      )}
      {sessions.data?.discussions.map((discussion) => (
        <article className="insights-discussion-session u-stack-sm" key={discussion.id}>
          <div className="action-row">
            <strong>Discussion · {new Date(discussion.created_at).toLocaleString()}</strong>
            <Badge
              tone={
                discussion.status === "ready"
                  ? "success"
                  : discussion.status === "failed"
                    ? "warning"
                    : discussion.status === "running"
                      ? "info"
                      : "neutral"
              }
              pulse={discussion.status === "running"}
            >
              {discussion.status}
            </Badge>
          </div>
          <p className="insights-help t-tabular" role="status">
            {discussion.current_step} of {discussion.total_steps} contributions completed · {discussion.rounds} rounds ·{" "}
            {discussion.max_minutes} minute limit
          </p>
          <progress
            aria-label="Planning progress"
            value={discussion.current_step}
            max={Math.max(1, discussion.total_steps)}
          />
          {discussion.error && <p className="os-release-reason">{discussion.error}</p>}
          {discussion.status === "stopping" && (
            <p className="insights-help">
              Stopping the active agent. Waiting for its daemon to confirm the process has exited.
            </p>
          )}
          <div className="action-row">
            <Button size="sm" onClick={() => setOpenThread(openThread === discussion.id ? null : discussion.id)}>
              {openThread === discussion.id ? "Close discussion" : "Open discussion thread"}
            </Button>
            {["running", "stopping"].includes(discussion.status) && (
              <Button
                size="sm"
                variant="danger"
                disabled={action.isPending}
                onClick={() => action.mutate({ id: discussion.id, name: "cancel" })}
              >
                Stop discussion
              </Button>
            )}
            {discussion.status === "ready" && !discussion.plan_id && (
              <Button
                size="sm"
                variant="primary"
                disabled={action.isPending}
                onClick={() => action.mutate({ id: discussion.id, name: "propose" })}
              >
                Create plan proposal
              </Button>
            )}
            {discussion.plan_id && <span className="insights-help">A plan proposal is available in Plans below.</span>}
          </div>
          {openThread === discussion.id && (
            <RoomConversation
              key={discussion.thread_root_id}
              roomId={discussion.room_id}
              threadRootId={discussion.thread_root_id}
              allowAssistant={false}
            />
          )}
        </article>
      ))}
    </section>
  );
}
