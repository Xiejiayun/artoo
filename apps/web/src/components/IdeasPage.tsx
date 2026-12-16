import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  GitBranch,
  Lightbulb,
  ListChecks,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Scale,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import type { BootstrapResponse } from "../api/types.js";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { useProject } from "../app/useProject.js";
import { Badge, Button, EmptyState, Input, PriorityBadge, Textarea } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

function ideaStatusTone(status: string): "info" | "warning" | "success" | "neutral" | "accent" {
  switch (status) {
    case "discussing":
      return "info";
    case "paused":
      return "warning";
    case "ready_to_split":
      return "accent";
    case "materialized":
      return "success";
    default:
      return "neutral";
  }
}

function formatIdeaStatus(status: string): string {
  return status.replaceAll("_", " ");
}

function formatHumanFallbackId(actorId: string): string {
  if (actorId === "user_owner") return "Workspace Owner";
  const cleaned = actorId
    .replace(/^(user|agent)_/i, "")
    .replaceAll("_", " ")
    .trim();
  if (!cleaned) return actorId;
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function resolveIdeaActorName(
  actorType: "user" | "agent" | "system",
  actorId: string,
  bootstrap?: BootstrapResponse,
): string {
  if (actorType === "system") {
    return actorId === "system" ? "System" : formatHumanFallbackId(actorId);
  }
  if (actorType === "user") {
    if (bootstrap?.user.id === actorId) {
      return bootstrap.user.display_name || bootstrap.user.email || "Workspace Owner";
    }
    return formatHumanFallbackId(actorId);
  }
  const agent = bootstrap?.agents.find((a) => a.id === actorId);
  if (agent) return agent.display_name;
  const instance = bootstrap?.agent_instances.find((inst) => inst.id === actorId);
  if (instance) {
    const linked = bootstrap?.agents.find((a) => a.id === instance.agent_id);
    return linked?.display_name ?? instance.runtime;
  }
  return formatHumanFallbackId(actorId);
}

/**
 * Step ① Idea Discussion Workbench:
 * - Zero fabricated "consensus percentages". Displays only verifiable facts:
 *   current_round / max_rounds, open disagreements, and requirement split draft.
 * - Desktop 2-column workbench (Disagreements & Requirement Split + Discussion Thread)
 *   with responsive view toggle on <= 1024px viewports.
 */
export function IdeasPage(): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const { bootstrap, project, projectId } = useProject();
  const [selectedIdeaId, setSelectedIdeaId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"draft" | "discussion">("draft");
  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [reply, setReply] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [resolutionDraft, setResolutionDraft] = useState<Record<string, string>>({});

  const ideasQuery = useQuery({
    queryKey: queryKeys.projectIdeas(projectId),
    queryFn: () => api.listProjectIdeas(projectId!),
    enabled: !!projectId,
  });
  const ideas = ideasQuery.data?.ideas ?? [];
  const activeIdeaId = selectedIdeaId ?? ideas[0]?.id ?? null;
  const detailQuery = useQuery({
    queryKey: queryKeys.ideaDetail(activeIdeaId),
    queryFn: () => api.getIdeaDetail(activeIdeaId!),
    enabled: !!activeIdeaId,
  });

  const refreshAll = () =>
    Promise.all([
      query.invalidateQueries({ queryKey: queryKeys.projectIdeas(projectId) }),
      query.invalidateQueries({ queryKey: queryKeys.ideaDetail(activeIdeaId) }),
      query.invalidateQueries({ queryKey: queryKeys.projectRequirements(projectId) }),
      query.invalidateQueries({ queryKey: queryKeys.allTasks }),
    ]);

  const createIdea = useMutation({
    mutationFn: () =>
      api.createProjectIdea(projectId!, {
        title: title.trim(),
        prompt: prompt.trim(),
        discussion_mode: "auto",
        max_rounds: 5,
      }),
    onSuccess: async (res) => {
      setTitle("");
      setPrompt("");
      setComposerOpen(false);
      setSelectedIdeaId(res.idea.id);
      await refreshAll();
    },
  });

  const sendMessage = useMutation({
    mutationFn: () => api.postIdeaMessage(activeIdeaId!, { body: reply.trim(), advance_round: true }),
    onSuccess: async () => {
      setReply("");
      await refreshAll();
    },
  });

  const pause = useMutation({ mutationFn: () => api.pauseIdea(activeIdeaId!), onSuccess: refreshAll });
  const converge = useMutation({ mutationFn: () => api.convergeIdea(activeIdeaId!), onSuccess: refreshAll });

  const resolve = useMutation({
    mutationFn: ({ disId, text }: { disId: string; text: string }) =>
      api.resolveIdeaDisagreement(activeIdeaId!, disId, { resolution_text: text, decider_kind: "user" }),
    onSuccess: refreshAll,
  });

  const materialize = useMutation({
    mutationFn: () => {
      const drafts = detailQuery.data?.idea.split_draft ?? [];
      const chosen = drafts.filter((d) => selectedKeys[d.key] !== false).map((d) => d.key);
      return api.materializeIdea(activeIdeaId!, {
        selected_keys: chosen.length > 0 ? chosen : undefined,
        decider_kind: "user",
      });
    },
    onSuccess: refreshAll,
  });

  if (!projectId) {
    return (
      <section className="product-page ideas-page" aria-label="Idea discussion">
        <EmptyState
          icon={Lightbulb}
          title="Select a project"
          description="Choose a project in the sidebar to discuss ideas and split them into requirements."
        />
      </section>
    );
  }

  const detail = detailQuery.data;
  const openDisagreements = detail?.disagreements.filter((d) => d.status === "open") ?? [];
  const drafts = detail?.idea.split_draft ?? [];
  const selectedDraftCount = drafts.filter((d) => selectedKeys[d.key] !== false).length;
  const showComposer = composerOpen || ideas.length === 0;

  return (
    <section className="product-page ideas-page u-stack" aria-label="Idea discussion">
      <header className="os-page-heading">
        <div>
          <span className="os-eyebrow">
            <Lightbulb size={14} aria-hidden="true" />
            Step 1 · Idea Discussion{project?.name ? ` · ${project.name}` : ""}
          </span>
          <h1>Ideas &amp; Requirement Split</h1>
          <p>Start with a rough idea, resolve concrete disagreements, and materialize requirements into the roadmap.</p>
        </div>
        {ideas.length > 0 && (
          <Button
            variant={composerOpen ? "secondary" : "primary"}
            iconLeft={Plus}
            onClick={() => setComposerOpen((prev) => !prev)}
          >
            {composerOpen ? "Hide composer" : "New idea"}
          </Button>
        )}
      </header>

      {showComposer && (
        <form
          className="ideas-composer"
          aria-label="Start new idea"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && prompt.trim() && !createIdea.isPending) createIdea.mutate();
          }}
        >
          <div className="ideas-composer__fields">
            <Input
              label="Idea title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Filterable product changelog site"
            />
            <Textarea
              label="Describe what you want to deliver"
              value={prompt}
              rows={3}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Build a filterable changelog site with version detail pages and deploy it to our HTTPS site."
            />
          </div>
          <div className="ideas-composer__footer">
            <span className="insights-help">
              Auto discussion up to 5 rounds · Disagreements require explicit resolution before materializing.
            </span>
            <Button
              type="submit"
              variant="primary"
              iconLeft={Sparkles}
              loading={createIdea.isPending}
              disabled={!title.trim() || !prompt.trim()}
            >
              Start idea discussion
            </Button>
          </div>
        </form>
      )}

      <ActionError
        error={
          ideasQuery.error ??
          detailQuery.error ??
          createIdea.error ??
          sendMessage.error ??
          pause.error ??
          converge.error ??
          resolve.error ??
          materialize.error
        }
      />

      {ideas.length > 0 && (
        <div className="ideas-switcher" role="tablist" aria-label="Project ideas">
          {ideas.map((item) => {
            const active = item.id === activeIdeaId;
            return (
              <Button
                key={item.id}
                size="sm"
                variant="ghost"
                aria-pressed={active}
                className={`ideas-switcher__pill${active ? " is-active" : ""}`}
                onClick={() => setSelectedIdeaId(item.id)}
              >
                {item.title} · {formatIdeaStatus(item.status)}
              </Button>
            );
          })}
        </div>
      )}

      {detail && (
        <div className="ideas-workbench u-stack">
          <div className="ideas-status-bar">
            <div className="ideas-status-bar__main">
              <div className="ideas-status-bar__badges">
                <Badge tone={ideaStatusTone(detail.idea.status)} dot={detail.idea.status === "discussing"}>
                  {formatIdeaStatus(detail.idea.status)}
                </Badge>
                <Badge tone="neutral">
                  Round {detail.idea.current_round} / {detail.idea.max_rounds}
                </Badge>
                <Badge tone={openDisagreements.length > 0 ? "warning" : "success"}>
                  {openDisagreements.length} open {openDisagreements.length === 1 ? "disagreement" : "disagreements"}
                </Badge>
                <Badge tone="neutral">
                  {drafts.length} draft {drafts.length === 1 ? "requirement" : "requirements"}
                </Badge>
              </div>
              <h2 className="ideas-status-bar__title">{detail.idea.title}</h2>
              <p className="ideas-status-bar__prompt">{detail.idea.prompt}</p>
            </div>
            {detail.idea.status !== "materialized" && (
              <div className="ideas-status-bar__actions">
                <Button
                  size="sm"
                  variant="ghost"
                  iconLeft={Pause}
                  onClick={() => pause.mutate()}
                  loading={pause.isPending}
                >
                  Pause
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  iconLeft={Sparkles}
                  onClick={() => converge.mutate()}
                  loading={converge.isPending}
                >
                  Converge draft
                </Button>
              </div>
            )}
          </div>

          <div className="ideas-mobile-tabs" role="tablist" aria-label="Idea views">
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={mobilePane === "draft"}
              className={`ideas-mobile-tabs__btn${mobilePane === "draft" ? " is-active" : ""}`}
              onClick={() => setMobilePane("draft")}
            >
              Disagreements &amp; Draft ({openDisagreements.length})
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={mobilePane === "discussion"}
              className={`ideas-mobile-tabs__btn${mobilePane === "discussion" ? " is-active" : ""}`}
              iconLeft={MessageSquare}
              onClick={() => setMobilePane("discussion")}
            >
              Discussion ({detail.messages.length})
            </Button>
          </div>

          <div className="ideas-grid" data-pane={mobilePane}>
            <div className="ideas-pane ideas-pane--draft u-stack" data-mobile-hidden={mobilePane !== "draft"}>
              <section className="ideas-section u-stack-sm" aria-label="Open disagreements">
                <header className="ideas-section__head">
                  <div className="u-inline">
                    <Scale size={15} aria-hidden="true" />
                    <h3>Concrete Disagreements</h3>
                  </div>
                  <Badge tone={openDisagreements.length > 0 ? "warning" : "success"}>
                    {openDisagreements.length > 0 ? `${openDisagreements.length} open` : "All resolved"}
                  </Badge>
                </header>

                {detail.disagreements.length === 0 ? (
                  <p className="ideas-empty-note">No unresolved disagreements recorded for this idea.</p>
                ) : (
                  <div className="ideas-disagreements">
                    {detail.disagreements.map((dis) => (
                      <article key={dis.id} className="ideas-disagreement-card" data-status={dis.status}>
                        <div className="ideas-disagreement-card__head">
                          <strong>{dis.question}</strong>
                          <Badge tone={dis.status === "open" ? "warning" : "success"}>{dis.status}</Badge>
                        </div>
                        {dis.positions_summary && (
                          <p className="ideas-disagreement-card__summary">{dis.positions_summary}</p>
                        )}
                        {dis.status === "open" ? (
                          <div className="ideas-disagreement-card__controls u-stack-sm">
                            <div className="ideas-option-pills">
                              {dis.options.map((opt) => (
                                <Button
                                  key={opt}
                                  size="sm"
                                  variant="secondary"
                                  disabled={resolve.isPending}
                                  onClick={() => resolve.mutate({ disId: dis.id, text: opt })}
                                >
                                  Decide: {opt}
                                </Button>
                              ))}
                            </div>
                            <div className="ideas-custom-decision">
                              <Input
                                label="Custom decision"
                                value={resolutionDraft[dis.id] ?? ""}
                                onChange={(e) => setResolutionDraft((prev) => ({ ...prev, [dis.id]: e.target.value }))}
                                placeholder="Enter your decision…"
                              />
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={!resolutionDraft[dis.id]?.trim() || resolve.isPending}
                                onClick={() => resolve.mutate({ disId: dis.id, text: resolutionDraft[dis.id]!.trim() })}
                              >
                                Participate &amp; Decide
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <p className="ideas-disagreement-card__resolved">
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>
                              Resolved: <strong>{dis.resolution_text}</strong>{" "}
                              <span className="t-muted">
                                (by{" "}
                                <code className="ui-code-chip">
                                  {dis.resolved_by_user_id
                                    ? resolveIdeaActorName("user", dis.resolved_by_user_id, bootstrap.data)
                                    : dis.resolved_by_agent_id
                                      ? resolveIdeaActorName("agent", dis.resolved_by_agent_id, bootstrap.data)
                                      : "Decision Maker"}
                                </code>
                                )
                              </span>
                            </span>
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="ideas-section u-stack-sm" aria-label="Requirement split draft">
                <header className="ideas-section__head">
                  <div className="u-inline">
                    <ListChecks size={15} aria-hidden="true" />
                    <h3>Requirement Split Draft</h3>
                  </div>
                  <Badge tone="neutral">
                    {selectedDraftCount} / {drafts.length} selected
                  </Badge>
                </header>

                {drafts.length === 0 ? (
                  <p className="ideas-empty-note">
                    No requirement split items yet. Advance the discussion or converge the draft.
                  </p>
                ) : (
                  <div className="ideas-split-list">
                    {drafts.map((item) => {
                      const checked = selectedKeys[item.key] !== false;
                      return (
                        <label key={item.key} className={`ideas-split-item${checked ? " is-checked" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={detail.idea.status === "materialized"}
                            onChange={(e) => setSelectedKeys((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                          />
                          <span className="ideas-split-item__body">
                            <span className="ideas-split-item__top">
                              {item.code && <code className="ui-code-chip">{item.code}</code>}
                              <strong>{item.title}</strong>
                              <PriorityBadge priority={item.priority} />
                              <Badge tone="neutral">{item.owner_role}</Badge>
                            </span>
                            {item.description && <span className="ideas-split-item__desc">{item.description}</span>}
                            <span className="ideas-split-item__meta">
                              <span>
                                {item.acceptance_criteria.length}{" "}
                                {item.acceptance_criteria.length === 1 ? "criterion" : "criteria"}
                              </span>
                              {item.depends_on_keys.length > 0 && (
                                <span className="ideas-split-item__deps">
                                  <GitBranch size={11} aria-hidden="true" /> depends on{" "}
                                  {item.depends_on_keys.join(", ")}
                                </span>
                              )}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {detail.idea.status !== "materialized" && (
                  <div className="ideas-materialize-bar">
                    <span className="ideas-materialize-bar__note">
                      {openDisagreements.length > 0
                        ? `Resolve ${openDisagreements.length} open ${openDisagreements.length === 1 ? "disagreement" : "disagreements"} to unlock materialization.`
                        : "Ready to materialize selected draft items into durable requirements and tasks."}
                    </span>
                    <Button
                      variant="primary"
                      iconLeft={Play}
                      disabled={openDisagreements.length > 0 || materialize.isPending}
                      loading={materialize.isPending}
                      onClick={() => materialize.mutate()}
                    >
                      Materialize into Requirements &amp; Tasks
                    </Button>
                  </div>
                )}
              </section>
            </div>

            <section
              className="ideas-pane ideas-pane--discussion ideas-section u-stack-sm"
              aria-label="Idea discussion thread"
              data-mobile-hidden={mobilePane !== "discussion"}
            >
              <header className="ideas-section__head">
                <div className="u-inline">
                  <MessageSquare size={15} aria-hidden="true" />
                  <h3>Discussion Log</h3>
                </div>
                <Badge tone="neutral">{detail.messages.length} turns</Badge>
              </header>

              {detail.messages.length === 0 ? (
                <p className="ideas-empty-note">No discussion turns recorded yet.</p>
              ) : (
                <ul className="ideas-thread-list">
                  {detail.messages.map((m) => {
                    const actorLabel = resolveIdeaActorName(m.actor_type, m.actor_id, bootstrap.data);
                    return (
                      <li key={m.id} className="ideas-thread-turn" data-actor-type={m.actor_type}>
                        <div className="ideas-thread-turn__meta">
                          <span
                            className="ideas-actor-pill"
                            data-actor-type={m.actor_type}
                            title={`${m.actor_type}:${m.actor_id}`}
                          >
                            {actorLabel}
                          </span>
                          <span className="ideas-actor-role">{m.actor_type}</span>
                          <code className="ui-code-chip">R{m.round}</code>
                          {m.created_at && (
                            <time className="ideas-thread-turn__time" dateTime={m.created_at}>
                              {new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                            </time>
                          )}
                        </div>
                        <p className="ideas-thread-turn__body">{m.body}</p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {detail.idea.status !== "materialized" && (
                <form
                  className="ideas-reply-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (reply.trim() && !sendMessage.isPending) sendMessage.mutate();
                  }}
                >
                  <Input
                    label="Add guidance"
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder="Steer the discussion or refine acceptance criteria…"
                  />
                  <Button type="submit" variant="primary" loading={sendMessage.isPending} disabled={!reply.trim()}>
                    Send
                  </Button>
                </form>
              )}
            </section>
          </div>
        </div>
      )}
    </section>
  );
}
