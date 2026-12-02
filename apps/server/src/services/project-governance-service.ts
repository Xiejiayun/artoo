import { agents, appendEvent, projectAuthorizations, projectDecisions, projects } from "@artoo/db";
import {
  ProjectAuthorizationScopeV1Schema,
  ProjectAuthorizationV1Schema,
  ProjectDecisionV1Schema,
  RecordProjectDecisionRequestSchema,
  UpdateProjectAuthorizationRequestSchema,
  type ProjectAuthorizationV1,
  type ProjectDecisionV1,
  type RecordProjectDecisionRequest,
  type UpdateProjectAuthorizationRequest,
} from "@artoo/domain";
import { and, desc, eq, isNull } from "drizzle-orm";
import { requireAdministrator } from "../auth/request-auth.js";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";

function defaultScope() {
  return ProjectAuthorizationScopeV1Schema.parse({});
}

function mapAuthorization(row: typeof projectAuthorizations.$inferSelect): ProjectAuthorizationV1 {
  return ProjectAuthorizationV1Schema.parse({
    project_id: row.projectId,
    organization_id: row.organizationId,
    version: row.version,
    mode: row.mode,
    status: row.status,
    decision_maker_agent_id: row.decisionMakerAgentId,
    authorized_by_user_id: row.authorizedByUserId,
    scope: ProjectAuthorizationScopeV1Schema.parse(row.scope ?? {}),
    revoked_at: row.revokedAt,
    revoked_by_user_id: row.revokedByUserId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

function mapDecision(row: typeof projectDecisions.$inferSelect): ProjectDecisionV1 {
  return ProjectDecisionV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    authorization_version: row.authorizationVersion,
    authorized_by_user_id: row.authorizedByUserId,
    decider_kind: row.deciderKind,
    decider_user_id: row.deciderUserId,
    decider_agent_id: row.deciderAgentId,
    subject_kind: row.subjectKind,
    subject_id: row.subjectId,
    subject_revision: row.subjectRevision,
    outcome: row.outcome,
    rationale: row.rationale,
    created_at: row.createdAt,
  });
}

export async function getProjectAuthorization(ctx: ServerContext, projectId: string): Promise<ProjectAuthorizationV1> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const [row] = await ctx.db.db
    .select()
    .from(projectAuthorizations)
    .where(
      and(eq(projectAuthorizations.projectId, projectId), eq(projectAuthorizations.organizationId, ctx.organizationId)),
    );
  if (!row) {
    return ProjectAuthorizationV1Schema.parse({
      project_id: projectId,
      organization_id: ctx.organizationId,
      version: 0,
      mode: "key_checkpoints",
      status: "active",
      decision_maker_agent_id: null,
      authorized_by_user_id: null,
      scope: defaultScope(),
      revoked_at: null,
      revoked_by_user_id: null,
      created_at: null,
      updated_at: null,
    });
  }
  return mapAuthorization(row);
}

export async function updateProjectAuthorization(
  ctx: ServerContext,
  projectId: string,
  rawInput: UpdateProjectAuthorizationRequest,
): Promise<ProjectAuthorizationV1> {
  const input = UpdateProjectAuthorizationRequestSchema.parse(rawInput);
  if (input.mode === "delegated_team" && !input.decision_maker_agent_id) {
    throw AppError.validation("delegated_team mode requires appointing a project decision_maker_agent_id");
  }
  return ctx.db.transaction(async (tx) => {
    await requireAdministrator(ctx, tx);
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)))
      .for("update");
    if (!project) throw AppError.notFound("project not found");

    if (input.decision_maker_agent_id) {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.id, input.decision_maker_agent_id),
            eq(agents.organizationId, ctx.organizationId),
            isNull(agents.deletedAt),
          ),
        );
      if (!agent) throw AppError.notFound("decision_maker_agent_id not found in this organization");
    }

    const [existing] = await tx
      .select()
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    const currentVersion = existing?.version ?? 0;
    if (input.expected_version !== currentVersion) {
      throw AppError.conflict(`Stale authorization version: expected ${currentVersion}, got ${input.expected_version}`);
    }
    const nextVersion = currentVersion + 1;
    const scope = ProjectAuthorizationScopeV1Schema.parse(input.scope ?? existing?.scope ?? {});
    const now = ctx.clock.nowIso();
    let saved: typeof projectAuthorizations.$inferSelect;
    if (!existing) {
      const [inserted] = await tx
        .insert(projectAuthorizations)
        .values({
          projectId,
          organizationId: ctx.organizationId,
          version: nextVersion,
          mode: input.mode,
          status: "active",
          decisionMakerAgentId: input.decision_maker_agent_id,
          authorizedByUserId: ctx.actorUserId,
          scope,
          revokedAt: null,
          revokedByUserId: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      saved = inserted!;
    } else {
      const [updated] = await tx
        .update(projectAuthorizations)
        .set({
          version: nextVersion,
          mode: input.mode,
          status: "active",
          decisionMakerAgentId: input.decision_maker_agent_id,
          authorizedByUserId: ctx.actorUserId,
          scope,
          revokedAt: null,
          revokedByUserId: null,
          updatedAt: now,
        })
        .where(eq(projectAuthorizations.projectId, projectId))
        .returning();
      saved = updated!;
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.authorization.updated",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: projectId,
        projectId,
        payload: {
          version: nextVersion,
          mode: saved.mode,
          status: saved.status,
          decision_maker_agent_id: saved.decisionMakerAgentId,
          previous_decision_maker_agent_id: existing?.decisionMakerAgentId ?? null,
          scope,
        },
      }),
    );
    return mapAuthorization(saved);
  });
}

export async function revokeProjectAuthorization(
  ctx: ServerContext,
  projectId: string,
  expectedVersion: number,
): Promise<ProjectAuthorizationV1> {
  return ctx.db.transaction(async (tx) => {
    await requireAdministrator(ctx, tx);
    const [existing] = await tx
      .select()
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!existing) throw AppError.notFound("project authorization not configured");
    if (expectedVersion !== existing.version) {
      throw AppError.conflict(`Stale authorization version: expected ${existing.version}, got ${expectedVersion}`);
    }
    const now = ctx.clock.nowIso();
    const nextVersion = existing.version + 1;
    const [updated] = await tx
      .update(projectAuthorizations)
      .set({
        version: nextVersion,
        mode: "key_checkpoints",
        status: "revoked",
        decisionMakerAgentId: null,
        revokedAt: now,
        revokedByUserId: ctx.actorUserId,
        updatedAt: now,
      })
      .where(eq(projectAuthorizations.projectId, projectId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.authorization.revoked",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: projectId,
        projectId,
        payload: {
          version: nextVersion,
          previous_version: existing.version,
          previous_decision_maker_agent_id: existing.decisionMakerAgentId,
        },
      }),
    );
    return mapAuthorization(updated!);
  });
}

export async function listProjectDecisions(ctx: ServerContext, projectId: string): Promise<ProjectDecisionV1[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(projectDecisions)
    .where(and(eq(projectDecisions.projectId, projectId), eq(projectDecisions.organizationId, ctx.organizationId)))
    .orderBy(desc(projectDecisions.createdAt), desc(projectDecisions.id))
    .limit(100);
  return rows.map(mapDecision);
}

/**
 * Records an immutable project decision while separating who authorized the
 * project scope (human user) from who decided this item (human or appointed
 * logical decision-maker Agent). Never allows an agent decision to substitute
 * for mandatory human approvals or replay across authorization versions.
 */
export async function recordProjectDecision(
  ctx: ServerContext,
  projectId: string,
  rawInput: RecordProjectDecisionRequest,
): Promise<{ decision: ProjectDecisionV1; replayed: boolean }> {
  const input = RecordProjectDecisionRequestSchema.parse(rawInput);
  return ctx.db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
    if (!project) throw AppError.notFound("project not found");

    const [existingDecision] = await tx
      .select()
      .from(projectDecisions)
      .where(
        and(
          eq(projectDecisions.organizationId, ctx.organizationId),
          eq(projectDecisions.projectId, projectId),
          eq(projectDecisions.subjectKind, input.subject_kind),
          eq(projectDecisions.subjectId, input.subject_id),
          eq(projectDecisions.subjectRevision, input.subject_revision),
        ),
      );
    if (existingDecision) {
      if (
        existingDecision.outcome === input.outcome &&
        existingDecision.deciderKind === input.decider_kind &&
        existingDecision.authorizationVersion === input.authorization_version
      ) {
        return { decision: mapDecision(existingDecision), replayed: true };
      }
      throw AppError.conflict("A conflicting decision already exists for this subject revision");
    }

    const [auth] = await tx
      .select()
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      )
      .for("share");

    const currentVersion = auth?.version ?? 0;
    if (input.authorization_version !== currentVersion) {
      throw AppError.conflict(
        `Decision authorization_version ${input.authorization_version} does not match current version ${currentVersion}`,
      );
    }

    let deciderUserId: string | null = null;
    let deciderAgentId: string | null = null;
    let authorizedByUserId = ctx.actorUserId;

    if (input.decider_kind === "decision_maker_agent") {
      if (!auth || auth.status !== "active" || auth.mode !== "delegated_team" || !auth.decisionMakerAgentId) {
        throw AppError.conflict("Project does not have an active delegated_team decision-maker");
      }
      if (input.decider_agent_id !== auth.decisionMakerAgentId) {
        throw AppError.permissionDenied(
          "Only the currently appointed project decision-maker may record delegated decisions",
        );
      }
      if (input.requires_human_approval && input.outcome !== "escalated") {
        throw AppError.conflict(
          "Mandatory human approval cannot be signed by the decision-maker agent; escalate to owner",
        );
      }
      deciderAgentId = auth.decisionMakerAgentId;
      authorizedByUserId = auth.authorizedByUserId;
    } else {
      deciderUserId = ctx.actorUserId;
      authorizedByUserId = auth?.authorizedByUserId ?? ctx.actorUserId;
    }

    const id = ctx.idGen.generate("dec");
    const now = ctx.clock.nowIso();
    const [inserted] = await tx
      .insert(projectDecisions)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId,
        authorizationVersion: currentVersion,
        authorizedByUserId,
        deciderKind: input.decider_kind,
        deciderUserId,
        deciderAgentId,
        subjectKind: input.subject_kind,
        subjectId: input.subject_id,
        subjectRevision: input.subject_revision,
        outcome: input.outcome,
        rationale: input.rationale,
        createdAt: now,
      })
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.decision.recorded",
        actorType: input.decider_kind === "user" ? "user" : "agent",
        actorId: input.decider_kind === "user" ? ctx.actorUserId : deciderAgentId!,
        correlationId: id,
        projectId,
        payload: {
          decision_id: id,
          authorization_version: currentVersion,
          authorized_by_user_id: authorizedByUserId,
          decider_kind: input.decider_kind,
          decider_user_id: deciderUserId,
          decider_agent_id: deciderAgentId,
          subject_kind: input.subject_kind,
          subject_id: input.subject_id,
          subject_revision: input.subject_revision,
          outcome: input.outcome,
        },
      }),
    );

    return { decision: mapDecision(inserted!), replayed: false };
  });
}
