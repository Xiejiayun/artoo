import { DiscussionPlanPreviewSchema, normalizeMessageKind, type Message } from "@artoo/domain";
import { Bot, Flag, MessageSquare, Sparkles } from "lucide-react";
import { memo } from "react";

import { Badge, Button, type Tone } from "../ui/index.js";
import { Icon } from "../ui/Icon.js";
import { planningInstructionTitle } from "./planningInstruction.js";

export interface MessageCardProps {
  message: Message;
  actorName?: string;
  mentionNames?: string[];
  compact?: boolean;
  onOpenThread?: (messageId: string) => void;
  onReport?: (message: Message) => void;
  onPlan?: (message: Message) => void;
}

function sameStrings(a: readonly string[] = [], b: readonly string[] = []): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * Renders a single task-room message as an activity-feed row (#73): actor
 * avatar + identity, timestamp, and a defensively-read body. The payload is
 * opaque (Record<string, unknown>) — we read it defensively and never infer
 * lifecycle state here (codex guardrail). Unknown kinds degrade to a system
 * notice via normalizeMessageKind.
 */
export const MessageCard = memo(
  function MessageCard({
    message,
    actorName,
    mentionNames = [],
    compact = false,
    onOpenThread,
    onReport,
    onPlan,
  }: MessageCardProps): React.ReactNode {
    const kind = normalizeMessageKind(message.kind);
    const actor = actorName ?? `${message.actor_type}:${message.actor_id}`;
    return (
      <article
        className={`msg${compact ? " msg--compact" : ""}`}
        data-kind={kind}
        data-actor={message.actor_type}
        aria-label={`${kind} message`}
      >
        {compact ? (
          <time
            className="msg__gutter-time t-tabular"
            dateTime={message.created_at}
            title={formatTime(message.created_at, true)}
            aria-hidden="true"
          >
            {formatTime(message.created_at)}
          </time>
        ) : (
          <span className="msg__avatar" data-tone={avatarTone(message.actor_id)} aria-hidden="true">
            {message.actor_type === "agent" ? (
              <Icon icon={Bot} size={16} />
            ) : message.actor_type === "system" ? (
              <Icon icon={Sparkles} size={15} />
            ) : (
              initials(actorName ?? message.actor_id, message.actor_type)
            )}
          </span>
        )}
        <div className="msg__main">
          <header className="msg__meta">
            <span className="msg__actor" title={actor}>
              {actor}
            </span>
            {message.actor_type === "agent" && <span className="msg__actor-label">Agent</span>}
            {message.actor_type === "system" && <span className="msg__actor-label">System</span>}
            {kindBadge(kind)}
            {typeof message.payload["assistant_turn_id"] === "string" && (
              <Badge tone="accent">{message.actor_type === "agent" ? "Agent reply" : "Agent request"}</Badge>
            )}
            <time
              className="msg__time t-tabular"
              dateTime={message.created_at}
              title={formatTime(message.created_at, true)}
            >
              {formatTime(message.created_at)}
            </time>
            {onReport && message.payload.moderation !== "removed" && (
              <Button
                size="sm"
                variant="ghost"
                className="msg__report-btn"
                aria-label="Report message"
                title="Report message"
                onClick={() => onReport(message)}
              >
                <Flag size={13} aria-hidden="true" />
              </Button>
            )}
          </header>
          {renderBody(kind, message)}
          {mentionNames.length > 0 && (
            <p className="msg__mentions" aria-label="Mentioned people">
              {mentionNames.map((name) => `@${name}`).join(" ")}
            </p>
          )}
          {onOpenThread && !!message.reply_count && (
            <Button
              className="msg__thread"
              size="sm"
              variant="ghost"
              iconLeft={MessageSquare}
              onClick={() => onOpenThread(message.id)}
            >
              {message.reply_count} {message.reply_count === 1 ? "reply" : "replies"}
              <span className="msg__thread-open" aria-hidden="true">
                View thread →
              </span>
            </Button>
          )}
        </div>
        {(onOpenThread || onPlan) && (
          <div className="msg__actions">
            {onPlan && message.payload.moderation !== "removed" && (
              <Button
                size="sm"
                variant="secondary"
                iconLeft={Flag}
                onClick={() => onPlan(message)}
                title="Create an editable goal draft"
              >
                Plan this
              </Button>
            )}
            {onOpenThread && (
              <Button
                size="sm"
                variant="secondary"
                iconLeft={MessageSquare}
                onClick={() => onOpenThread(message.id)}
                title="Reply in thread"
              >
                Reply in thread
              </Button>
            )}
          </div>
        )}
      </article>
    );
  },
  (prev, next) =>
    prev.message === next.message &&
    prev.actorName === next.actorName &&
    prev.compact === next.compact &&
    prev.onOpenThread === next.onOpenThread &&
    prev.onReport === next.onReport &&
    prev.onPlan === next.onPlan &&
    sameStrings(prev.mentionNames, next.mentionNames),
);

function initials(actorId: string, actorType: string): string {
  const source = actorId.replace(/\s*\(you\)$/, "").trim() || actorType;
  const words = source.split(/[\s._-]+/u);
  return (
    words.length > 1
      ? `${Array.from(words[0]!)[0]}${Array.from(words[words.length - 1]!)[0]}`
      : Array.from(source).slice(0, 2).join("")
  ).toLocaleUpperCase();
}

function avatarTone(actorId: string): number {
  return Array.from(actorId).reduce((hash, char) => (hash * 31 + char.codePointAt(0)!) % 5, 0);
}

function formatTime(iso: string, full = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  return full
    ? d.toLocaleString([], { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })
    : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const KIND_BADGE: Partial<Record<ReturnType<typeof normalizeMessageKind>, { tone: Tone; label: string }>> = {
  approval_request: { tone: "warning", label: "Approval" },
  approval_result: { tone: "info", label: "Approval" },
  artifact: { tone: "accent", label: "Artifact" },
  run_event: { tone: "neutral", label: "Run" },
};

function kindBadge(kind: ReturnType<typeof normalizeMessageKind>): React.ReactNode {
  const spec = KIND_BADGE[kind];
  return spec ? <Badge tone={spec.tone}>{spec.label}</Badge> : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const PLAN_DEPENDENCY_LABELS = [
  ["blocks", "Depends on"],
  ["artifact_required", "Requires artifact from"],
  ["contract_required", "Requires contract from"],
  ["review_required", "Requires review from"],
  ["soft_context", "Context from"],
] as const;

function renderBody(kind: ReturnType<typeof normalizeMessageKind>, message: Message): React.ReactNode {
  const payload = message.payload as Record<string, unknown>;
  if (payload.moderation === "removed") return <p className="msg__text msg__text--removed">{message.body}</p>;
  if (
    message.actor_type === "system" &&
    message.actor_id === "goal_runner" &&
    message.kind === "text" &&
    typeof payload.independent_review_id === "string" &&
    payload.independent_review_id.trim()
  ) {
    return (
      <section className="msg__plan" aria-label="Independent review instruction">
        <h3>Independent review</h3>
        <p className="msg__text">
          Another agent checks the work against the verified source. Review instructions are kept here for reference.
        </p>
        <details className="msg__plan-original">
          <summary>Show review instructions</summary>
          <pre className="msg__code">{message.body}</pre>
        </details>
      </section>
    );
  }
  const instructionTitle = planningInstructionTitle(message);
  if (instructionTitle !== null) {
    return (
      <section className="msg__plan" aria-label="Planning instruction">
        <h3>{instructionTitle}</h3>
        <p className="msg__text">
          The agents use the goal and earlier replies to prepare a plan. You review a proposal before accepting it.
        </p>
        <details className="msg__plan-original">
          <summary>Show agent instructions</summary>
          <pre className="msg__code">{message.body}</pre>
        </details>
      </section>
    );
  }
  // This is server-provided display metadata for a discussion's synthesis.
  // Message text and user-supplied payloads never identify an agent plan.
  if (message.actor_type === "agent" && message.kind === "text") {
    const preview = DiscussionPlanPreviewSchema.safeParse(payload.discussion_plan);
    if (preview.success) {
      const plan = preview.data;
      return (
        <section className="msg__plan" aria-label="Suggested plan">
          <div className="msg__plan-head">
            <h3>Suggested plan</h3>
            <Badge tone="accent">{plan.task_specs.length} tasks</Badge>
          </div>
          {plan.rationale && <p className="msg__text">{plan.rationale}</p>}
          <ol className="msg__plan-tasks" aria-label="Suggested tasks">
            {plan.task_specs.map((spec, index) => (
              <li key={index}>
                <h4>
                  {index + 1}. {spec.title}
                </h4>
                {spec.description && <p className="msg__text">{spec.description}</p>}
                <p className="msg__plan-label">Acceptance criteria</p>
                <ul className="msg__plan-items">
                  {spec.acceptance_criteria.map((criterion, i) => (
                    <li key={i}>{criterion}</li>
                  ))}
                </ul>
                {PLAN_DEPENDENCY_LABELS.map(([type, label]) => {
                  const dependencies = spec.dependencies.filter((dependency) => dependency.type === type);
                  return dependencies.length > 0 ? (
                    <p key={type}>
                      <strong>{label}:</strong>{" "}
                      {dependencies
                        .map((dependency) => plan.task_specs[Number(dependency.ref)]?.title ?? dependency.ref)
                        .join(", ")}
                    </p>
                  ) : null;
                })}
                {spec.required_capabilities.length > 0 && (
                  <p>
                    <strong>Required capabilities:</strong> {spec.required_capabilities.join(", ")}
                  </p>
                )}
                {spec.expected_artifacts.length > 0 && (
                  <>
                    <p className="msg__plan-label">Expected artifacts</p>
                    <ul className="msg__plan-items">
                      {spec.expected_artifacts.map((artifact, i) => (
                        <li key={i}>
                          <strong>{artifact.type}</strong>
                          {artifact.description && `: ${artifact.description}`}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </li>
            ))}
          </ol>
          <details className="msg__plan-original">
            <summary>Show original reply</summary>
            <pre className="msg__code">{message.body}</pre>
          </details>
        </section>
      );
    }
  }
  switch (kind) {
    case "approval_request":
      return <p className="msg__text">Approval requested: {readString(payload.action) ?? message.body}</p>;
    case "approval_result":
      return (
        <p className="msg__text">
          Approval {readString(payload.status) ?? "resolved"}
          {message.body ? `: ${message.body}` : ""}
        </p>
      );
    case "artifact":
      return (
        <p className="msg__text">Artifact: {readString(payload.uri) ?? readString(payload.type) ?? message.body}</p>
      );
    case "run_event":
      return <pre className="msg__code">{message.body.length > 0 ? message.body : JSON.stringify(payload)}</pre>;
    case "system_notice":
      return <p className="msg__text msg__text--notice">{message.body}</p>;
    default:
      return <p className="msg__text">{message.body}</p>;
  }
}
