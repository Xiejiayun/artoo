import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lightbulb, MessageSquare, Pause, Play, Sparkles } from "lucide-react";
import { useState } from "react";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { useProject } from "../app/useProject.js";
import { Badge, Button, EmptyState, Input, Textarea } from "../ui/index.js";
import { ActionError } from "./ActionError.js";

/**
 * Step ① Idea Discussion Workbench:
 * - Zero fabricated "consensus percentages". Displays only verifiable facts:
 *   current_round / max_rounds, open disagreements, and requirement split draft.
 * - Supports narrow-screen dual-view toggle between Discussion and Disagreements/Draft.
 */
export function IdeasPage(): React.ReactNode {
  const api = useApi();
  const query = useQueryClient();
  const { projectId } = useProject();
  const [selectedIdeaId, setSelectedIdeaId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"draft" | "discussion">("draft");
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
  const activeIdeaId = selectedIdeaId ?? ideasQuery.data?.ideas[0]?.id ?? null;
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
      <section className="product-page" aria-label="Idea discussion">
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

  return (
    <section className="product-page u-stack" aria-label="Idea discussion">
      <header className="os-page-heading">
        <div>
          <span className="os-eyebrow">
            <Lightbulb size={14} aria-hidden="true" />
            Step 1 · Idea Discussion
          </span>
          <h1>Ideas &amp; Requirement Split</h1>
          <p>Start with a rough idea, resolve concrete disagreements, and materialize requirements into the roadmap.</p>
        </div>
      </header>

      <form
        className="u-stack-sm"
        aria-label="Start new idea"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && prompt.trim() && !createIdea.isPending) createIdea.mutate();
        }}
      >
        <Input
          label="Idea title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Filterable product changelog site"
        />
        <Textarea
          label="Describe what you want to deliver"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Build a filterable changelog site with version detail pages and deploy it to our HTTPS site."
        />
        <Button type="submit" variant="primary" loading={createIdea.isPending}>
          Start idea discussion
        </Button>
      </form>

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

      {ideasQuery.data && ideasQuery.data.ideas.length > 0 && (
        <div className="action-row" role="tablist" aria-label="Project ideas">
          {ideasQuery.data.ideas.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={item.id === activeIdeaId ? "primary" : "secondary"}
              onClick={() => setSelectedIdeaId(item.id)}
            >
              {item.title} · {item.status}
            </Button>
          ))}
        </div>
      )}

      {detail && (
        <div className="u-stack">
          <div className="action-row">
            <Badge>{detail.idea.status}</Badge>
            <Badge>
              Round {detail.idea.current_round} / {detail.idea.max_rounds}
            </Badge>
            <Badge tone={openDisagreements.length > 0 ? "warning" : "success"}>
              {openDisagreements.length} open disagreements
            </Badge>
            <Badge>{detail.idea.split_draft.length} draft requirements</Badge>
            {detail.idea.status !== "materialized" && (
              <>
                <Button size="sm" variant="ghost" onClick={() => pause.mutate()} loading={pause.isPending}>
                  <Pause size={14} aria-hidden="true" /> Pause
                </Button>
                <Button size="sm" variant="secondary" onClick={() => converge.mutate()} loading={converge.isPending}>
                  <Sparkles size={14} aria-hidden="true" /> Converge draft
                </Button>
              </>
            )}
          </div>

          <div className="action-row idea-mobile-tabs" role="tablist" aria-label="Idea views">
            <Button
              size="sm"
              variant={mobilePane === "draft" ? "primary" : "ghost"}
              onClick={() => setMobilePane("draft")}
            >
              Disagreements &amp; Draft ({openDisagreements.length})
            </Button>
            <Button
              size="sm"
              variant={mobilePane === "discussion" ? "primary" : "ghost"}
              onClick={() => setMobilePane("discussion")}
            >
              <MessageSquare size={14} aria-hidden="true" /> Discussion ({detail.messages.length})
            </Button>
          </div>

          <div className="u-stack" data-pane={mobilePane}>
            {mobilePane === "draft" ? (
              <div className="u-stack">
                <section className="u-stack-sm" aria-label="Open disagreements">
                  <h2>Concrete Disagreements</h2>
                  {detail.disagreements.length === 0 ? (
                    <p>No unresolved disagreements.</p>
                  ) : (
                    detail.disagreements.map((dis) => (
                      <article key={dis.id} className="u-stack-sm">
                        <div className="action-row">
                          <strong>{dis.question}</strong>
                          <Badge tone={dis.status === "open" ? "warning" : "success"}>{dis.status}</Badge>
                        </div>
                        {dis.positions_summary && <p>{dis.positions_summary}</p>}
                        {dis.status === "open" ? (
                          <div className="u-stack-sm">
                            <div className="action-row">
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
                            <div className="action-row">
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
                          <p>
                            Resolved: <strong>{dis.resolution_text}</strong> (by{" "}
                            <code>
                              {dis.resolved_by_user_id
                                ? dis.resolved_by_user_id
                                : `decision-maker:${dis.resolved_by_agent_id}`}
                            </code>
                            )
                          </p>
                        )}
                      </article>
                    ))
                  )}
                </section>

                <section className="u-stack-sm" aria-label="Requirement split draft">
                  <h2>Requirement Split Draft</h2>
                  {detail.idea.split_draft.map((item) => (
                    <label key={item.key} className="action-row">
                      <input
                        type="checkbox"
                        checked={selectedKeys[item.key] !== false}
                        disabled={detail.idea.status === "materialized"}
                        onChange={(e) => setSelectedKeys((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                      />
                      <span>
                        <strong>{item.title}</strong> ({item.priority} · {item.owner_role})
                        {item.depends_on_keys.length > 0 && ` · depends on ${item.depends_on_keys.join(", ")}`}
                      </span>
                    </label>
                  ))}
                  {detail.idea.status !== "materialized" && (
                    <Button
                      variant="primary"
                      disabled={openDisagreements.length > 0 || materialize.isPending}
                      loading={materialize.isPending}
                      onClick={() => materialize.mutate()}
                    >
                      <Play size={14} aria-hidden="true" /> Materialize into Requirements &amp; Tasks
                    </Button>
                  )}
                </section>
              </div>
            ) : (
              <section className="u-stack-sm" aria-label="Idea discussion thread">
                <h2>Discussion Log</h2>
                <ul>
                  {detail.messages.map((m) => (
                    <li key={m.id}>
                      <strong>
                        [{m.actor_type}:{m.actor_id} · R{m.round}]
                      </strong>{" "}
                      {m.body}
                    </li>
                  ))}
                </ul>
                {detail.idea.status !== "materialized" && (
                  <form
                    className="action-row"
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
                    <Button type="submit" variant="primary" loading={sendMessage.isPending}>
                      Send
                    </Button>
                  </form>
                )}
              </section>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
