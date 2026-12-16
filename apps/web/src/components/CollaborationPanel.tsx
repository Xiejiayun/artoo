import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, CheckCircle2, Plus, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { BlockerTypeSchema, type BlockerType } from "@artoo/domain";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { newIdempotencyKey } from "../api/idempotency.js";
import { Badge, Button, Icon, Input, Select, Textarea } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

export function CollaborationPanel({
  roomId,
  taskId,
  goalId,
}: {
  roomId: string;
  taskId?: string;
  goalId?: string;
}): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const bootstrap = useQuery({ queryKey: queryKeys.bootstrap, queryFn: () => api.bootstrap() });
  const task = useQuery({
    queryKey: queryKeys.task(taskId ?? "no-collaboration-task"),
    queryFn: () => api.getTask(taskId!),
    enabled: !!taskId,
  });
  const records = useQuery({
    queryKey: queryKeys.collaboration(roomId),
    queryFn: async () => {
      const [decisions, handoffs, blockers] = await Promise.all([
        api.listDecisions(roomId),
        api.listHandoffs(roomId),
        api.listBlockers(roomId),
      ]);
      return { ...decisions, ...handoffs, ...blockers };
    },
    refetchInterval: usePollMs(10000),
  });
  const [kind, setKind] = useState<"decision" | "handoff" | "blocker">("decision");
  const [summary, setSummary] = useState("");
  const [detail, setDetail] = useState("");
  const [recipient, setRecipient] = useState("");
  const [blockerType, setBlockerType] = useState<BlockerType>("human_input");
  const [sourceRun, setSourceRun] = useState("");
  const [evidence, setEvidence] = useState<string[]>([]);
  const actorName = (type: string, id: string): string =>
    type === "agent"
      ? (bootstrap.data?.agents.find((agent) => agent.id === id)?.display_name ?? id)
      : bootstrap.data?.user.id === id
        ? bootstrap.data.user.display_name
        : id;
  const refresh = async (): Promise<void> => {
    await Promise.all([
      query.invalidateQueries({ queryKey: queryKeys.collaboration(roomId) }),
      query.invalidateQueries({ queryKey: queryKeys.messages(roomId) }),
      query.invalidateQueries({ queryKey: queryKeys.goals() }),
    ]);
  };
  const create = useMutation({
    mutationFn: async () => {
      const user = bootstrap.data?.user;
      if (!user) throw new Error("Wait for your account to load before creating a record.");
      const key = newIdempotencyKey();
      if (sourceRun && !task.data?.runs.some((run) => run.id === sourceRun))
        throw new Error("The referenced execution is unavailable. Choose a recorded run.");
      if (kind === "decision" && evidence.some((id) => !task.data?.artifacts.some((artifact) => artifact.id === id)))
        throw new Error("A selected artifact is unavailable. Refresh the task evidence.");
      const links = { task_id: taskId, goal_id: goalId, ...(sourceRun ? { run_id: sourceRun } : {}) };
      if (kind === "decision")
        return api.createDecision(
          roomId,
          {
            ...links,
            actor_type: "user",
            actor_id: user.id,
            summary: summary.trim(),
            rationale: detail.trim(),
            alternatives: [],
            evidence_refs: evidence,
          },
          key,
        );
      if (kind === "blocker")
        return api.createBlocker(
          roomId,
          {
            ...links,
            owner_type: "user",
            owner_id: user.id,
            type: blockerType,
            source_kind: "manual",
            summary: summary.trim(),
            next_action: detail.trim(),
          },
          key,
        );
      const [recipient_type, ...id] = recipient.split(":");
      if ((recipient_type !== "user" && recipient_type !== "agent") || !id.length)
        throw new Error("Choose a handoff recipient.");
      return api.createHandoff(
        roomId,
        {
          ...links,
          sender_type: "user",
          sender_id: user.id,
          recipient_type,
          recipient_id: id.join(":"),
          expected_action: summary.trim(),
          blocking_condition: detail.trim(),
        },
        key,
      );
    },
    onSuccess: async () => {
      setSummary("");
      setDetail("");
      setEvidence([]);
      setSourceRun("");
      await refresh();
    },
  });
  const update = useMutation({ mutationFn: (run: () => Promise<unknown>) => run(), onSuccess: refresh });
  return (
    <section className="collaboration-panel u-stack" aria-label="Team collaboration">
      <header className="collaboration-panel__header">
        <div>
          <span className="t-eyebrow">Structured coordination</span>
          <h3>Team collaboration</h3>
        </div>
        {records.data && (
          <div className="collaboration-panel__counts">
            <Badge tone="neutral">{records.data.decisions.length} decisions</Badge>
            <Badge tone="neutral">{records.data.handoffs.length} handoffs</Badge>
            <Badge tone={records.data.blockers.some((b) => b.status !== "resolved") ? "warning" : "neutral"}>
              {records.data.blockers.length} blockers
            </Badge>
          </div>
        )}
      </header>
      <ActionError error={records.error ?? create.error ?? update.error} />
      {records.isLoading && <p role="status">Loading collaboration…</p>}
      <details className="product-card collaboration-panel__composer">
        <summary>
          <Icon icon={Plus} size={14} />
          <span>Add decision, handoff, or blocker</span>
        </summary>
        <form
          className="u-stack"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <fieldset className="u-stack" disabled={create.isPending}>
            <Select label="Record type" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              <option value="decision">Decision</option>
              <option value="handoff">Handoff</option>
              <option value="blocker">Blocker</option>
            </Select>
            <Input
              label={kind === "handoff" ? "Expected action" : "Summary"}
              required
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
            <Textarea
              label={kind === "decision" ? "Rationale" : kind === "handoff" ? "Blocking condition" : "Next action"}
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
            />
            {kind === "handoff" && (
              <Select
                label="Recipient"
                required
                value={recipient}
                onChange={(event) => setRecipient(event.target.value)}
              >
                <option value="">Choose recipient</option>
                {bootstrap.data && (
                  <option value={`user:${bootstrap.data.user.id}`}>{bootstrap.data.user.display_name} (you)</option>
                )}
                {bootstrap.data?.agents.map((agent) => (
                  <option key={agent.id} value={`agent:${agent.id}`}>
                    {agent.display_name}
                  </option>
                ))}
              </Select>
            )}
            {kind === "blocker" && (
              <Select
                label="Blocker type"
                value={blockerType}
                onChange={(event) => setBlockerType(event.target.value as BlockerType)}
              >
                {BlockerTypeSchema.options.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </Select>
            )}
            {taskId && (
              <>
                <ActionError error={task.error} />
                <Select
                  label="Source execution"
                  value={sourceRun}
                  onChange={(event) => setSourceRun(event.target.value)}
                >
                  <option value="">Link to task context</option>
                  {task.data?.runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      {run.runtime_id} · {run.status} · {run.id}
                    </option>
                  ))}
                </Select>
                {kind === "decision" && (task.data?.artifacts.length ?? 0) > 0 && (
                  <fieldset className="collaboration-evidence-list">
                    <legend>Decision evidence</legend>
                    {task.data?.artifacts.map((artifact) => (
                      <label key={artifact.id}>
                        <input
                          type="checkbox"
                          checked={evidence.includes(artifact.id)}
                          onChange={(event) =>
                            setEvidence((current) =>
                              event.target.checked
                                ? [...current, artifact.id]
                                : current.filter((id) => id !== artifact.id),
                            )
                          }
                        />
                        <span>
                          {typeof artifact.metadata.filename === "string" ? artifact.metadata.filename : artifact.id} ·{" "}
                          <code>{artifact.run_id ?? "Originating run unknown"}</code>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )}
              </>
            )}
            {kind === "handoff" && (
              <p className="insights-help">
                The handoff records who should act next and links the current task or selected execution. Execution and
                task dependencies keep their separate authorization.
              </p>
            )}
            <div className="action-row">
              <Button type="submit" variant="primary" loading={create.isPending} disabled={!summary.trim()}>
                Save record
              </Button>
            </div>
          </fieldset>
        </form>
      </details>

      <div className="collaboration-section u-stack-sm">
        <h4 className="collaboration-section__title">
          <Icon icon={CheckCircle2} size={14} />
          <span>Decisions</span>
        </h4>
        {records.data?.decisions.length === 0 && <p className="collaboration-empty">No decisions recorded.</p>}
        {records.data?.decisions.map((decision) => (
          <article key={decision.id} className="product-card collaboration-card">
            <div className="action-row collaboration-card__head">
              <strong>{decision.summary}</strong>
              <Badge
                tone={decision.status === "accepted" ? "success" : decision.status === "rejected" ? "danger" : "info"}
              >
                {decision.status}
              </Badge>
            </div>
            {decision.rationale && <p>{decision.rationale}</p>}
            {decision.status === "proposed" && (
              <div className="action-row">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(() => api.updateDecision(decision.id, { status: "accepted" }, newIdempotencyKey()))
                  }
                >
                  Accept decision
                </Button>
                <Button
                  size="sm"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(() => api.updateDecision(decision.id, { status: "rejected" }, newIdempotencyKey()))
                  }
                >
                  Reject decision
                </Button>
              </div>
            )}
          </article>
        ))}
      </div>

      <div className="collaboration-section u-stack-sm">
        <h4 className="collaboration-section__title">
          <Icon icon={ArrowRightLeft} size={14} />
          <span>Handoffs</span>
        </h4>
        {records.data?.handoffs.length === 0 && <p className="collaboration-empty">No handoffs recorded.</p>}
        {records.data?.handoffs.map((handoff) => (
          <article key={handoff.id} className="product-card collaboration-card">
            <div className="action-row collaboration-card__head">
              <strong>{handoff.expected_action}</strong>
              <Badge
                tone={
                  handoff.status === "completed"
                    ? "success"
                    : handoff.status === "cancelled"
                      ? "neutral"
                      : handoff.status === "accepted"
                        ? "info"
                        : "warning"
                }
              >
                {handoff.status}
              </Badge>
            </div>
            <p className="collaboration-card__route">
              <span className="ui-code-chip">{actorName(handoff.sender_type, handoff.sender_id)}</span>
              <span aria-hidden="true">→</span>
              <span className="ui-code-chip">{actorName(handoff.recipient_type, handoff.recipient_id)}</span>
            </p>
            {handoff.blocking_condition && <p className="t-muted">Waiting on: {handoff.blocking_condition}</p>}
            {handoff.latest_status && <p>{handoff.latest_status}</p>}
            {handoff.next_action && <p>Next: {handoff.next_action}</p>}
            {handoff.task_id && (
              <Link
                className="collaboration-card__link"
                to={`/runs?task=${encodeURIComponent(handoff.task_id)}${handoff.run_id ? `&run=${encodeURIComponent(handoff.run_id)}` : ""}`}
              >
                Open linked task &amp; execution evidence ↗
              </Link>
            )}
            {["open", "accepted"].includes(handoff.status) && (
              <div className="action-row">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(() =>
                      api.updateHandoff(
                        handoff.id,
                        { status: handoff.status === "open" ? "accepted" : "completed" },
                        newIdempotencyKey(),
                      ),
                    )
                  }
                >
                  {handoff.status === "open" ? "Accept handoff" : "Complete handoff"}
                </Button>
                <Button
                  size="sm"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(() => api.updateHandoff(handoff.id, { status: "cancelled" }, newIdempotencyKey()))
                  }
                >
                  Cancel handoff
                </Button>
              </div>
            )}
          </article>
        ))}
      </div>

      <div className="collaboration-section u-stack-sm">
        <h4 className="collaboration-section__title">
          <Icon icon={ShieldAlert} size={14} />
          <span>Blockers</span>
        </h4>
        {records.data?.blockers.length === 0 && <p className="collaboration-empty">No blockers recorded.</p>}
        {records.data?.blockers.map((blocker) => (
          <article key={blocker.id} className="product-card collaboration-card" data-status={blocker.status}>
            <div className="action-row collaboration-card__head">
              <strong>{blocker.summary}</strong>
              <Badge tone={blocker.status === "resolved" ? "success" : "warning"}>{blocker.status}</Badge>
            </div>
            <p className="t-muted t-small">
              <span className="ui-code-chip">{blocker.type}</span> · {blocker.owner_id}
            </p>
            {blocker.next_action && <p>{blocker.next_action}</p>}
            {["open", "mitigated"].includes(blocker.status) && (
              <div className="action-row">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate(() => api.updateBlocker(blocker.id, { status: "resolved" }, newIdempotencyKey()))
                  }
                >
                  Resolve blocker
                </Button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
