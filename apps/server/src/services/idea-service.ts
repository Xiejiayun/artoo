import {
  appendEvent,
  ideaDisagreements,
  ideaMessages,
  projectAuthorizations,
  projectIdeas,
  projectRequirements,
  projects,
  rooms,
  taskDependencies,
  tasks,
} from "@artoo/db";
import {
  CreateProjectIdeaRequestSchema,
  ID_PREFIXES,
  IdeaDisagreementV1Schema,
  IdeaMessageV1Schema,
  MaterializeIdeaRequestSchema,
  ProjectIdeaV1Schema,
  ProjectRequirementV1Schema,
  RequirementDraftItemSchema,
  ResolveIdeaDisagreementRequestSchema,
  type CreateProjectIdeaRequest,
  type IdeaDisagreementV1,
  type IdeaMessageV1,
  type MaterializeIdeaRequest,
  type ProjectIdeaV1,
  type ProjectRequirementV1,
  type RequirementDraftItem,
  type ResolveIdeaDisagreementRequest,
  type Task,
} from "@artoo/domain";
import { and, asc, desc, eq } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import { mapTask } from "../mappers.js";
import { recordProjectDecision } from "./project-governance-service.js";
import { enqueueTask } from "./task-enqueue-service.js";

function mapIdea(row: typeof projectIdeas.$inferSelect): ProjectIdeaV1 {
  const parsedDraft = Array.isArray(row.splitDraftJson)
    ? row.splitDraftJson.map((item) => RequirementDraftItemSchema.parse(item))
    : [];
  return ProjectIdeaV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    discussion_mode: row.discussionMode,
    current_round: row.currentRound,
    max_rounds: row.maxRounds,
    proposal_summary: row.proposalSummary,
    split_draft: parsedDraft,
    revision: row.revision,
    source_task_id: row.sourceTaskId,
    source_requirement_id: row.sourceRequirementId,
    created_by_user_id: row.createdByUserId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

function mapDisagreement(row: typeof ideaDisagreements.$inferSelect): IdeaDisagreementV1 {
  return IdeaDisagreementV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    idea_id: row.ideaId,
    idea_revision: row.ideaRevision,
    question: row.question,
    positions_summary: row.positionsSummary,
    options: Array.isArray(row.optionsJson) ? (row.optionsJson as string[]) : [],
    status: row.status,
    resolution_text: row.resolutionText,
    resolution_decision_id: row.resolutionDecisionId,
    resolved_by_user_id: row.resolvedByUserId,
    resolved_by_agent_id: row.resolvedByAgentId,
    resolved_at: row.resolvedAt,
    created_at: row.createdAt,
  });
}

function mapMessage(row: typeof ideaMessages.$inferSelect): IdeaMessageV1 {
  return IdeaMessageV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    idea_id: row.ideaId,
    actor_type: row.actorType,
    actor_id: row.actorId,
    round: row.round,
    body: row.body,
    created_at: row.createdAt,
  });
}

export function mapRequirement(row: typeof projectRequirements.$inferSelect): ProjectRequirementV1 {
  return ProjectRequirementV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    source_idea_id: row.sourceIdeaId,
    code: row.code,
    title: row.title,
    description: row.description,
    acceptance_criteria: Array.isArray(row.acceptanceCriteria) ? (row.acceptanceCriteria as string[]) : [],
    priority: row.priority,
    owner_role: row.ownerRole,
    stage: row.stage,
    latest_verification_id: row.latestVerificationId,
    delivery_ref: row.deliveryRef,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

function assertAcyclicDraft(items: RequirementDraftItem[]): void {
  const keys = new Set(items.map((i) => i.key));
  for (const item of items) {
    for (const dep of item.depends_on_keys) {
      if (!keys.has(dep)) {
        throw AppError.validation(`Requirement '${item.key}' depends on unknown key '${dep}'`);
      }
      if (dep === item.key) {
        throw AppError.validation(`Requirement '${item.key}' cannot depend on itself`);
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byKey = new Map(items.map((i) => [i.key, i]));
  const dfs = (k: string): void => {
    if (visited.has(k)) return;
    if (visiting.has(k)) throw AppError.validation(`Cyclic dependency detected involving requirement '${k}'`);
    visiting.add(k);
    for (const dep of byKey.get(k)?.depends_on_keys ?? []) dfs(dep);
    visiting.delete(k);
    visited.add(k);
  };
  for (const item of items) dfs(item.key);
}

export async function listProjectIdeas(ctx: ServerContext, projectId: string): Promise<ProjectIdeaV1[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(projectIdeas)
    .where(and(eq(projectIdeas.projectId, projectId), eq(projectIdeas.organizationId, ctx.organizationId)))
    .orderBy(desc(projectIdeas.updatedAt), desc(projectIdeas.id));
  return rows.map(mapIdea);
}

export async function listProjectRequirements(ctx: ServerContext, projectId: string): Promise<ProjectRequirementV1[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(projectRequirements)
    .where(
      and(eq(projectRequirements.projectId, projectId), eq(projectRequirements.organizationId, ctx.organizationId)),
    )
    .orderBy(desc(projectRequirements.createdAt), desc(projectRequirements.id));
  return rows.map(mapRequirement);
}

export async function createProjectIdea(
  ctx: ServerContext,
  projectId: string,
  rawInput: CreateProjectIdeaRequest,
): Promise<{ idea: ProjectIdeaV1; disagreements: IdeaDisagreementV1[]; messages: IdeaMessageV1[] }> {
  const input = CreateProjectIdeaRequestSchema.parse(rawInput);
  const splitDraft: RequirementDraftItem[] = input.split_draft?.length
    ? input.split_draft
    : [
        {
          key: "req_core",
          title: input.title,
          description: input.prompt,
          priority: "p1",
          owner_role: "coding",
          acceptance_criteria: [`Deliverable satisfies: ${input.title}`],
          depends_on_keys: [],
          required_capabilities: ["code.modify", "test.run"],
        },
      ];
  assertAcyclicDraft(splitDraft);

  return ctx.db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
    if (!project) throw AppError.notFound("project not found");
    const now = ctx.clock.nowIso();
    const ideaId = ctx.idGen.generate("idea");
    const openDisagreements = input.disagreements ?? [];
    const status = openDisagreements.length === 0 && input.split_draft?.length ? "ready_to_split" : "discussing";
    const [ideaRow] = await tx
      .insert(projectIdeas)
      .values({
        id: ideaId,
        organizationId: ctx.organizationId,
        projectId,
        title: input.title,
        prompt: input.prompt,
        status,
        discussionMode: input.discussion_mode,
        currentRound: 1,
        maxRounds: input.max_rounds,
        proposalSummary: input.prompt.slice(0, 500),
        splitDraftJson: splitDraft,
        revision: 1,
        sourceTaskId: null,
        sourceRequirementId: null,
        createdByUserId: ctx.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const [seedMsg] = await tx
      .insert(ideaMessages)
      .values({
        id: ctx.idGen.generate("imsg"),
        organizationId: ctx.organizationId,
        ideaId,
        actorType: "user",
        actorId: ctx.actorUserId,
        round: 1,
        body: input.prompt,
        createdAt: now,
      })
      .returning();

    const createdDisagreements: IdeaDisagreementV1[] = [];
    for (const dis of openDisagreements) {
      const [dRow] = await tx
        .insert(ideaDisagreements)
        .values({
          id: ctx.idGen.generate("dis"),
          organizationId: ctx.organizationId,
          ideaId,
          ideaRevision: 1,
          question: dis.question,
          positionsSummary: dis.positions_summary,
          optionsJson: dis.options,
          status: "open",
          resolutionText: null,
          resolutionDecisionId: null,
          resolvedByUserId: null,
          resolvedByAgentId: null,
          resolvedAt: null,
          createdAt: now,
        })
        .returning();
      createdDisagreements.push(mapDisagreement(dRow!));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.idea.created",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: ideaId,
        projectId,
        payload: {
          idea_id: ideaId,
          discussion_mode: input.discussion_mode,
          max_rounds: input.max_rounds,
          open_disagreements_count: createdDisagreements.length,
          draft_requirements_count: splitDraft.length,
        },
      }),
    );

    return { idea: mapIdea(ideaRow!), disagreements: createdDisagreements, messages: [mapMessage(seedMsg!)] };
  });
}

export async function getProjectIdeaDetail(ctx: ServerContext, ideaId: string) {
  const [ideaRow] = await ctx.db.db
    .select()
    .from(projectIdeas)
    .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)));
  if (!ideaRow) throw AppError.notFound("idea not found");
  const [disRows, msgRows, reqRows] = await Promise.all([
    ctx.db.db
      .select()
      .from(ideaDisagreements)
      .where(and(eq(ideaDisagreements.ideaId, ideaId), eq(ideaDisagreements.organizationId, ctx.organizationId)))
      .orderBy(asc(ideaDisagreements.createdAt)),
    ctx.db.db
      .select()
      .from(ideaMessages)
      .where(and(eq(ideaMessages.ideaId, ideaId), eq(ideaMessages.organizationId, ctx.organizationId)))
      .orderBy(asc(ideaMessages.createdAt), asc(ideaMessages.id)),
    ctx.db.db
      .select()
      .from(projectRequirements)
      .where(
        and(eq(projectRequirements.sourceIdeaId, ideaId), eq(projectRequirements.organizationId, ctx.organizationId)),
      )
      .orderBy(asc(projectRequirements.code)),
  ]);
  return {
    idea: mapIdea(ideaRow),
    disagreements: disRows.map(mapDisagreement),
    messages: msgRows.map(mapMessage),
    requirements: reqRows.map(mapRequirement),
  };
}

export async function postIdeaMessage(
  ctx: ServerContext,
  ideaId: string,
  input: {
    body: string;
    actor_type?: "user" | "agent" | "system";
    actor_id?: string;
    advance_round?: boolean;
    split_draft?: RequirementDraftItem[];
  },
) {
  const bodyText = input.body.trim();
  if (!bodyText || bodyText.length > 8000) throw AppError.validation("body must be 1..8000 characters");
  if (input.split_draft) assertAcyclicDraft(input.split_draft);

  return ctx.db.transaction(async (tx) => {
    const [idea] = await tx
      .select()
      .from(projectIdeas)
      .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)))
      .for("update");
    if (!idea) throw AppError.notFound("idea not found");
    if (idea.status === "materialized")
      throw AppError.conflict("Materialized idea is locked; escalate a revision idea");
    const nextRound = input.advance_round ? idea.currentRound + 1 : idea.currentRound;
    if (input.advance_round && idea.currentRound >= idea.maxRounds) {
      // Anti-divergence guardrail: auto-pause at max_rounds instead of burning unbounded quota.
      const [paused] = await tx
        .update(projectIdeas)
        .set({ status: "paused", updatedAt: ctx.clock.nowIso() })
        .where(eq(projectIdeas.id, ideaId))
        .returning();
      return { idea: mapIdea(paused!), message: null, paused_at_max_rounds: true };
    }
    const now = ctx.clock.nowIso();
    const actorType = input.actor_type ?? "user";
    const actorId = actorType === "user" ? ctx.actorUserId : input.actor_id || "system";
    const [msg] = await tx
      .insert(ideaMessages)
      .values({
        id: ctx.idGen.generate("imsg"),
        organizationId: ctx.organizationId,
        ideaId,
        actorType,
        actorId,
        round: nextRound,
        body: bodyText,
        createdAt: now,
      })
      .returning();

    const reachedMax = nextRound >= idea.maxRounds;
    const nextStatus = reachedMax ? "paused" : idea.status === "paused" ? "discussing" : idea.status;
    const [updated] = await tx
      .update(projectIdeas)
      .set({
        currentRound: nextRound,
        status: nextStatus,
        ...(input.split_draft ? { splitDraftJson: input.split_draft, revision: idea.revision + 1 } : {}),
        updatedAt: now,
      })
      .where(eq(projectIdeas.id, ideaId))
      .returning();

    return { idea: mapIdea(updated!), message: mapMessage(msg!), paused_at_max_rounds: reachedMax };
  });
}

export async function pauseOrConvergeIdea(ctx: ServerContext, ideaId: string, action: "pause" | "converge") {
  return ctx.db.transaction(async (tx) => {
    const [idea] = await tx
      .select()
      .from(projectIdeas)
      .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)))
      .for("update");
    if (!idea) throw AppError.notFound("idea not found");
    if (idea.status === "materialized") throw AppError.conflict("Idea is already materialized");
    const nextStatus = action === "pause" ? "paused" : "ready_to_split";
    const [updated] = await tx
      .update(projectIdeas)
      .set({ status: nextStatus, updatedAt: ctx.clock.nowIso() })
      .where(eq(projectIdeas.id, ideaId))
      .returning();
    return mapIdea(updated!);
  });
}

export async function addIdeaDisagreement(
  ctx: ServerContext,
  ideaId: string,
  input: { question: string; positions_summary?: string; options: string[] },
): Promise<IdeaDisagreementV1> {
  if (!input.question.trim() || !Array.isArray(input.options) || input.options.length === 0) {
    throw AppError.validation("question and at least one option are required");
  }
  return ctx.db.transaction(async (tx) => {
    const [idea] = await tx
      .select()
      .from(projectIdeas)
      .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)))
      .for("update");
    if (!idea) throw AppError.notFound("idea not found");
    if (idea.status === "materialized") throw AppError.conflict("Materialized idea cannot add disagreements");
    const [row] = await tx
      .insert(ideaDisagreements)
      .values({
        id: ctx.idGen.generate("dis"),
        organizationId: ctx.organizationId,
        ideaId,
        ideaRevision: idea.revision,
        question: input.question.trim(),
        positionsSummary: (input.positions_summary ?? "").trim(),
        optionsJson: input.options,
        status: "open",
        resolutionText: null,
        resolutionDecisionId: null,
        resolvedByUserId: null,
        resolvedByAgentId: null,
        resolvedAt: null,
        createdAt: ctx.clock.nowIso(),
      })
      .returning();
    if (idea.status === "ready_to_split") {
      await tx
        .update(projectIdeas)
        .set({ status: "discussing", updatedAt: ctx.clock.nowIso() })
        .where(eq(projectIdeas.id, ideaId));
    }
    return mapDisagreement(row!);
  });
}

export async function resolveIdeaDisagreement(
  ctx: ServerContext,
  ideaId: string,
  disagreementId: string,
  rawInput: ResolveIdeaDisagreementRequest,
) {
  const input = ResolveIdeaDisagreementRequestSchema.parse(rawInput);
  const [ideaCheck] = await ctx.db.db
    .select()
    .from(projectIdeas)
    .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)));
  if (!ideaCheck) throw AppError.notFound("idea not found");

  const [disCheck] = await ctx.db.db
    .select()
    .from(ideaDisagreements)
    .where(
      and(
        eq(ideaDisagreements.id, disagreementId),
        eq(ideaDisagreements.ideaId, ideaId),
        eq(ideaDisagreements.organizationId, ctx.organizationId),
      ),
    );
  if (!disCheck) throw AppError.notFound("disagreement not found");
  if (disCheck.status === "resolved") {
    return { disagreement: mapDisagreement(disCheck), idea: mapIdea(ideaCheck), replayed: true };
  }

  let authVersion = input.authorization_version;
  if (authVersion === undefined) {
    const [auth] = await ctx.db.db
      .select({ version: projectAuthorizations.version })
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, ideaCheck.projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      );
    authVersion = auth?.version ?? 0;
  }

  // Record immutable decision with strict attribution separation before marking resolved.
  const { decision } = await recordProjectDecision(ctx, ideaCheck.projectId, {
    authorization_version: authVersion,
    decider_kind: input.decider_kind,
    decider_agent_id: input.decider_agent_id ?? null,
    subject_kind: "disagreement",
    subject_id: disagreementId,
    subject_revision: disCheck.ideaRevision,
    outcome: "resolved",
    rationale: input.resolution_text,
  });

  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.nowIso();
    const [updatedDis] = await tx
      .update(ideaDisagreements)
      .set({
        status: "resolved",
        resolutionText: input.resolution_text,
        resolutionDecisionId: decision.id,
        resolvedByUserId: decision.decider_kind === "user" ? decision.decider_user_id : null,
        resolvedByAgentId: decision.decider_kind === "decision_maker_agent" ? decision.decider_agent_id : null,
        resolvedAt: now,
      })
      .where(eq(ideaDisagreements.id, disagreementId))
      .returning();

    await tx.insert(ideaMessages).values({
      id: ctx.idGen.generate("imsg"),
      organizationId: ctx.organizationId,
      ideaId,
      actorType: decision.decider_kind === "user" ? "user" : "agent",
      actorId: decision.decider_kind === "user" ? decision.decider_user_id! : decision.decider_agent_id!,
      round: ideaCheck.currentRound,
      body: `[Decision ${decision.id}] ${disCheck.question} -> ${input.resolution_text}`,
      createdAt: now,
    });

    const remainingOpen = await tx
      .select({ id: ideaDisagreements.id })
      .from(ideaDisagreements)
      .where(
        and(
          eq(ideaDisagreements.ideaId, ideaId),
          eq(ideaDisagreements.organizationId, ctx.organizationId),
          eq(ideaDisagreements.status, "open"),
        ),
      );
    const [updatedIdea] = await tx
      .update(projectIdeas)
      .set({
        status: remainingOpen.length === 0 ? "ready_to_split" : ideaCheck.status,
        updatedAt: now,
      })
      .where(eq(projectIdeas.id, ideaId))
      .returning();

    return { disagreement: mapDisagreement(updatedDis!), idea: mapIdea(updatedIdea!), decision, replayed: false };
  });
}

export async function materializeProjectIdea(
  ctx: ServerContext,
  ideaId: string,
  rawInput: MaterializeIdeaRequest = { decider_kind: "user" },
): Promise<{
  idea: ProjectIdeaV1;
  requirements: ProjectRequirementV1[];
  tasks: Task[];
  replayed: boolean;
}> {
  const input = MaterializeIdeaRequestSchema.parse(rawInput);
  const [initialIdea] = await ctx.db.db
    .select()
    .from(projectIdeas)
    .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)));
  if (!initialIdea) throw AppError.notFound("idea not found");

  if (initialIdea.status === "materialized") {
    const existingReqs = await ctx.db.db
      .select()
      .from(projectRequirements)
      .where(
        and(eq(projectRequirements.sourceIdeaId, ideaId), eq(projectRequirements.organizationId, ctx.organizationId)),
      )
      .orderBy(asc(projectRequirements.code));
    const reqIds = existingReqs.map((r) => r.id);
    const allProjectTasks = await ctx.db.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.projectId, initialIdea.projectId), eq(tasks.organizationId, ctx.organizationId)));
    const existingTasks = allProjectTasks.filter((t) => t.requirementId && reqIds.includes(t.requirementId));
    return {
      idea: mapIdea(initialIdea),
      requirements: existingReqs.map(mapRequirement),
      tasks: existingTasks.map(mapTask),
      replayed: true,
    };
  }

  const preOpenDis = await ctx.db.db
    .select({ id: ideaDisagreements.id })
    .from(ideaDisagreements)
    .where(
      and(
        eq(ideaDisagreements.ideaId, ideaId),
        eq(ideaDisagreements.organizationId, ctx.organizationId),
        eq(ideaDisagreements.status, "open"),
      ),
    );
  if (preOpenDis.length > 0) {
    throw AppError.conflict(`Resolve all ${preOpenDis.length} open disagreement(s) before materializing requirements`);
  }

  let authVersion = input.authorization_version;
  if (authVersion === undefined) {
    const [auth] = await ctx.db.db
      .select({ version: projectAuthorizations.version })
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, initialIdea.projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      );
    authVersion = auth?.version ?? 0;
  }

  await recordProjectDecision(ctx, initialIdea.projectId, {
    authorization_version: authVersion,
    decider_kind: input.decider_kind,
    decider_agent_id: input.decider_agent_id ?? null,
    subject_kind: "plan_split",
    subject_id: ideaId,
    subject_revision: initialIdea.revision,
    outcome: "approved",
    rationale: `Materialize requirements for idea '${initialIdea.title}'`,
  });

  return ctx.db.transaction(async (tx) => {
    const [idea] = await tx
      .select()
      .from(projectIdeas)
      .where(and(eq(projectIdeas.id, ideaId), eq(projectIdeas.organizationId, ctx.organizationId)))
      .for("update");
    if (!idea) throw AppError.notFound("idea not found");
    if (idea.status === "materialized") {
      const existingReqs = await tx
        .select()
        .from(projectRequirements)
        .where(eq(projectRequirements.sourceIdeaId, ideaId));
      return { idea: mapIdea(idea), requirements: existingReqs.map(mapRequirement), tasks: [], replayed: true };
    }

    const openDis = await tx
      .select({ id: ideaDisagreements.id })
      .from(ideaDisagreements)
      .where(
        and(
          eq(ideaDisagreements.ideaId, ideaId),
          eq(ideaDisagreements.organizationId, ctx.organizationId),
          eq(ideaDisagreements.status, "open"),
        ),
      );
    if (openDis.length > 0) {
      throw AppError.conflict(`Resolve all ${openDis.length} open disagreement(s) before materializing requirements`);
    }

    const allDrafts = (Array.isArray(idea.splitDraftJson) ? idea.splitDraftJson : []).map((item) =>
      RequirementDraftItemSchema.parse(item),
    );
    const selectedSet = input.selected_keys ? new Set(input.selected_keys) : null;
    const chosen = selectedSet ? allDrafts.filter((d) => selectedSet.has(d.key)) : allDrafts;
    if (chosen.length === 0) throw AppError.validation("Select at least one draft requirement to materialize");
    assertAcyclicDraft(chosen);

    const existingCount = (
      await tx
        .select({ id: projectRequirements.id })
        .from(projectRequirements)
        .where(
          and(
            eq(projectRequirements.projectId, idea.projectId),
            eq(projectRequirements.organizationId, ctx.organizationId),
          ),
        )
    ).length;

    const now = ctx.clock.nowIso();
    const createdReqs: ProjectRequirementV1[] = [];
    const createdTasks: Task[] = [];
    const taskIdByKey = new Map<string, string>();

    for (let i = 0; i < chosen.length; i++) {
      const item = chosen[i]!;
      const reqId = ctx.idGen.generate("req");
      const code = item.code || `REQ-${String(existingCount + i + 1).padStart(2, "0")}`;
      const [reqRow] = await tx
        .insert(projectRequirements)
        .values({
          id: reqId,
          organizationId: ctx.organizationId,
          projectId: idea.projectId,
          sourceIdeaId: ideaId,
          code,
          title: item.title,
          description: item.description,
          acceptanceCriteria: item.acceptance_criteria,
          priority: item.priority,
          ownerRole: item.owner_role,
          stage: "planned",
          latestVerificationId: null,
          deliveryRef: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      createdReqs.push(mapRequirement(reqRow!));

      const taskId = ctx.idGen.generate(ID_PREFIXES.task);
      const roomId = ctx.idGen.generate(ID_PREFIXES.room);
      const isRoot = item.depends_on_keys.length === 0;
      const initialTaskStatus = isRoot ? "ready" : "backlog";

      const { task: taskRow } = await enqueueTask(
        ctx,
        tx,
        {
          id: taskId,
          organizationId: ctx.organizationId,
          projectId: idea.projectId,
          roomId,
          requirementId: reqId,
          title: `[${code}] ${item.title}`,
          description: item.description,
          status: initialTaskStatus,
          priority: item.priority,
          requiredCapabilities: item.required_capabilities,
          acceptanceCriteria: item.acceptance_criteria,
          createdByType: "user",
          createdById: ctx.actorUserId,
          createdAt: now,
          updatedAt: now,
        },
        { kind: "idea", key: ideaId, targetKey: item.key, eventId: item.key },
      );

      await tx.insert(rooms).values({
        id: roomId,
        organizationId: ctx.organizationId,
        type: "task",
        projectId: idea.projectId,
        taskId,
        name: `[${code}] ${item.title}`.slice(0, 120),
        createdAt: now,
      });

      taskIdByKey.set(item.key, taskId);
      createdTasks.push(mapTask(taskRow!));
    }

    for (const item of chosen) {
      const toTaskId = taskIdByKey.get(item.key)!;
      for (const depKey of item.depends_on_keys) {
        const fromTaskId = taskIdByKey.get(depKey)!;
        await tx.insert(taskDependencies).values({
          id: ctx.idGen.generate(ID_PREFIXES.dependency),
          organizationId: ctx.organizationId,
          fromTaskId,
          toTaskId,
          type: "blocks",
          createdAt: now,
        });
      }
    }

    const [updatedIdea] = await tx
      .update(projectIdeas)
      .set({ status: "materialized", updatedAt: now })
      .where(eq(projectIdeas.id, ideaId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.idea.materialized",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: ideaId,
        projectId: idea.projectId,
        payload: {
          idea_id: ideaId,
          requirement_ids: createdReqs.map((r) => r.id),
          task_ids: createdTasks.map((t) => t.id),
        },
      }),
    );

    return { idea: mapIdea(updatedIdea!), requirements: createdReqs, tasks: createdTasks, replayed: false };
  });
}

export async function escalateToIdea(
  ctx: ServerContext,
  source: { kind: "task" | "requirement"; id: string; reason: string },
) {
  const reason = source.reason.trim();
  if (!reason) throw AppError.validation("Escalation reason is required");
  return ctx.db.transaction(async (tx) => {
    let projectId: string;
    let title: string;
    let sourceTaskId: string | null = null;
    let sourceRequirementId: string | null = null;

    if (source.kind === "task") {
      const [task] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, source.id), eq(tasks.organizationId, ctx.organizationId)));
      if (!task) throw AppError.notFound("task not found");
      projectId = task.projectId;
      title = `Revision: ${task.title}`.slice(0, 200);
      sourceTaskId = task.id;
      sourceRequirementId = task.requirementId ?? null;
    } else {
      const [req] = await tx
        .select()
        .from(projectRequirements)
        .where(and(eq(projectRequirements.id, source.id), eq(projectRequirements.organizationId, ctx.organizationId)));
      if (!req) throw AppError.notFound("requirement not found");
      projectId = req.projectId;
      title = `Revision: [${req.code}] ${req.title}`.slice(0, 200);
      sourceRequirementId = req.id;
    }

    const now = ctx.clock.nowIso();
    const ideaId = ctx.idGen.generate("idea");
    const [ideaRow] = await tx
      .insert(projectIdeas)
      .values({
        id: ideaId,
        organizationId: ctx.organizationId,
        projectId,
        title,
        prompt: `Escalated from ${source.kind} ${source.id}: ${reason}`,
        status: "discussing",
        discussionMode: "step",
        currentRound: 1,
        maxRounds: 5,
        proposalSummary: reason.slice(0, 500),
        splitDraftJson: [
          {
            key: `rev_${source.id.slice(-8)}`,
            title,
            description: reason,
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: [`Resolve escalated issue: ${reason.slice(0, 200)}`],
            depends_on_keys: [],
            required_capabilities: ["code.modify", "test.run"],
          },
        ],
        revision: 1,
        sourceTaskId,
        sourceRequirementId,
        createdByUserId: ctx.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const [disRow] = await tx
      .insert(ideaDisagreements)
      .values({
        id: ctx.idGen.generate("dis"),
        organizationId: ctx.organizationId,
        ideaId,
        ideaRevision: 1,
        question: `How should we resolve the architectural issue escalated from ${source.kind} ${source.id}?`,
        positionsSummary: reason,
        optionsJson: ["Revise design and re-implement", "Adjust acceptance scope and document trade-off"],
        status: "open",
        resolutionText: null,
        resolutionDecisionId: null,
        resolvedByUserId: null,
        resolvedByAgentId: null,
        resolvedAt: null,
        createdAt: now,
      })
      .returning();

    return { idea: mapIdea(ideaRow!), disagreement: mapDisagreement(disRow!) };
  });
}
