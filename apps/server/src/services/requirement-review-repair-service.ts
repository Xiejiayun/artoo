import {
  agents,
  appendEvent,
  projectAuthorizations,
  projectRequirements,
  requirementIndependentReviews,
  requirementRepairAttempts,
  requirementVerifications,
  rooms,
  tasks,
} from "@artoo/db";
import { ID_PREFIXES, ProjectAuthorizationScopeV1Schema } from "@artoo/domain";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import { mapTask } from "../mappers.js";
import { escalateToIdea } from "./idea-service.js";
import { enqueueTask } from "./task-enqueue-service.js";

export async function recordIndependentRequirementReview(
  ctx: ServerContext,
  requirementId: string,
  input: {
    author_agent_id: string;
    reviewer_agent_id: string;
    manifest_digest: string;
    outcome: "approved" | "changes_requested";
    findings_summary: string;
    criteria_coverage?: Array<{ criterion: string; covered: boolean; note?: string }>;
  },
) {
  if (input.author_agent_id === input.reviewer_agent_id) {
    throw AppError.conflict(
      "SELF_REVIEW_FORBIDDEN: independent review must be performed by an agent distinct from the author",
      { code: "SELF_REVIEW_FORBIDDEN" },
    );
  }
  return ctx.db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(projectRequirements)
      .where(and(eq(projectRequirements.id, requirementId), eq(projectRequirements.organizationId, ctx.organizationId)))
      .for("update");
    if (!reqRow) throw AppError.notFound("requirement not found");
    if (!reqRow.latestVerificationId) {
      throw AppError.conflict(
        "VERIFICATION_REQUIRED: cannot record independent review before node verification exists",
      );
    }

    const [verRow] = await tx
      .select()
      .from(requirementVerifications)
      .where(
        and(
          eq(requirementVerifications.id, reqRow.latestVerificationId),
          eq(requirementVerifications.organizationId, ctx.organizationId),
        ),
      );
    if (!verRow) throw AppError.notFound("latest verification not found");
    if (verRow.manifestDigest !== input.manifest_digest) {
      throw AppError.conflict(
        `STALE_REVIEW_SUBJECT: review digest ${input.manifest_digest} does not match latest verified digest ${verRow.manifestDigest}`,
        { code: "STALE_REVIEW_SUBJECT", expected: verRow.manifestDigest, received: input.manifest_digest },
      );
    }

    for (const agentId of [input.author_agent_id, input.reviewer_agent_id]) {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.id, agentId), eq(agents.organizationId, ctx.organizationId), isNull(agents.deletedAt)));
      if (!agent) throw AppError.notFound(`agent ${agentId} not found`);
    }

    const now = ctx.clock.nowIso();
    const id = ctx.idGen.generate("rev");
    const [inserted] = await tx
      .insert(requirementIndependentReviews)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId: reqRow.projectId,
        requirementId,
        verificationId: verRow.id,
        versionRefJson: verRow.versionRefJson,
        manifestDigest: verRow.manifestDigest,
        authorAgentId: input.author_agent_id,
        reviewerAgentId: input.reviewer_agent_id,
        outcome: input.outcome,
        findingsSummary: input.findings_summary.trim(),
        criteriaCoverageJson: input.criteria_coverage ?? [],
        createdAt: now,
      })
      .returning();

    if (input.outcome === "changes_requested") {
      await tx
        .update(projectRequirements)
        .set({ stage: "dev", updatedAt: now })
        .where(eq(projectRequirements.id, requirementId));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "requirement.independent_review.recorded",
        actorType: "agent",
        actorId: input.reviewer_agent_id,
        correlationId: id,
        projectId: reqRow.projectId,
        payload: {
          review_id: id,
          requirement_id: requirementId,
          verification_id: verRow.id,
          manifest_digest: verRow.manifestDigest,
          author_agent_id: input.author_agent_id,
          reviewer_agent_id: input.reviewer_agent_id,
          outcome: input.outcome,
        },
      }),
    );

    return {
      id: inserted!.id,
      requirement_id: requirementId,
      verification_id: verRow.id,
      manifest_digest: verRow.manifestDigest,
      author_agent_id: inserted!.authorAgentId,
      reviewer_agent_id: inserted!.reviewerAgentId,
      outcome: inserted!.outcome,
      findings_summary: inserted!.findingsSummary,
      criteria_coverage: inserted!.criteriaCoverageJson,
      created_at: inserted!.createdAt,
    };
  });
}

export async function triggerBoundedAutoRepair(
  ctx: ServerContext,
  requirementId: string,
  input: { reason?: string } = {},
) {
  const [reqCheck] = await ctx.db.db
    .select()
    .from(projectRequirements)
    .where(and(eq(projectRequirements.id, requirementId), eq(projectRequirements.organizationId, ctx.organizationId)));
  if (!reqCheck) throw AppError.notFound("requirement not found");

  const [auth] = await ctx.db.db
    .select()
    .from(projectAuthorizations)
    .where(
      and(
        eq(projectAuthorizations.projectId, reqCheck.projectId),
        eq(projectAuthorizations.organizationId, ctx.organizationId),
      ),
    );
  const parsedScope = auth && auth.status === "active" ? ProjectAuthorizationScopeV1Schema.safeParse(auth.scope) : null;
  const maxAutoRepairs = parsedScope?.success ? parsedScope.data.max_auto_repairs : 3;

  const existingAttempts = await ctx.db.db
    .select()
    .from(requirementRepairAttempts)
    .where(
      and(
        eq(requirementRepairAttempts.requirementId, requirementId),
        eq(requirementRepairAttempts.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(desc(requirementRepairAttempts.attemptNumber));

  const latestVer = reqCheck.latestVerificationId
    ? (
        await ctx.db.db
          .select()
          .from(requirementVerifications)
          .where(eq(requirementVerifications.id, reqCheck.latestVerificationId))
      )[0]
    : undefined;

  const triggerReason =
    input.reason?.trim() ||
    latestVer?.failingLogExcerpt ||
    `Auto-repair requested for [${reqCheck.code}] ${reqCheck.title}`;

  if (existingAttempts.length >= maxAutoRepairs) {
    // Budget exhausted: escalate to human owner via Idea + open disagreement in Inbox!
    const escalated = await escalateToIdea(ctx, {
      kind: "requirement",
      id: requirementId,
      reason: `Auto-repair budget exhausted (${existingAttempts.length}/${maxAutoRepairs}). Latest failure: ${triggerReason}`,
    });
    const now = ctx.clock.nowIso();
    await ctx.db.db.insert(requirementRepairAttempts).values({
      id: ctx.idGen.generate("rep"),
      organizationId: ctx.organizationId,
      projectId: reqCheck.projectId,
      requirementId,
      attemptNumber: existingAttempts.length + 1,
      sourceVerificationId: latestVer?.id ?? null,
      triggerReason,
      status: "exhausted_escalated",
      repairTaskId: null,
      escalatedIdeaId: escalated.idea.id,
      createdAt: now,
    });
    throw AppError.conflict(
      `AUTO_REPAIR_BUDGET_EXHAUSTED: reached max_auto_repairs (${maxAutoRepairs}); escalated to owner inbox (idea ${escalated.idea.id})`,
      {
        code: "AUTO_REPAIR_BUDGET_EXHAUSTED",
        attempts: existingAttempts.length,
        max_auto_repairs: maxAutoRepairs,
        escalated_idea_id: escalated.idea.id,
      },
    );
  }

  return ctx.db.transaction(async (tx) => {
    const attemptNumber = existingAttempts.length + 1;
    const now = ctx.clock.nowIso();
    const taskId = ctx.idGen.generate(ID_PREFIXES.task);
    const roomId = ctx.idGen.generate(ID_PREFIXES.room);

    const { task: taskRow } = await enqueueTask(
      ctx,
      tx,
      {
        id: taskId,
        organizationId: ctx.organizationId,
        projectId: reqCheck.projectId,
        roomId,
        requirementId,
        title: `[${reqCheck.code}] Auto-repair #${attemptNumber}: ${reqCheck.title}`.slice(0, 200),
        description: `Fix verification/review failure on [${reqCheck.code}]:\n${triggerReason}`,
        status: "ready",
        priority: reqCheck.priority,
        requiredCapabilities: ["code.modify", "test.run"],
        acceptanceCriteria: Array.isArray(reqCheck.acceptanceCriteria)
          ? reqCheck.acceptanceCriteria
          : ["All checks pass"],
        createdByType: "system",
        createdById: "goal_runner",
        createdAt: now,
        updatedAt: now,
      },
      {
        kind: "requirement-repair",
        key: requirementId,
        targetKey: String(attemptNumber),
        eventId: String(attemptNumber),
      },
    );

    await tx.insert(rooms).values({
      id: roomId,
      organizationId: ctx.organizationId,
      type: "task",
      projectId: reqCheck.projectId,
      taskId,
      name: `Repair #${attemptNumber} ${reqCheck.code}`,
      createdAt: now,
    });

    const repairId = ctx.idGen.generate("rep");
    const [attemptRow] = await tx
      .insert(requirementRepairAttempts)
      .values({
        id: repairId,
        organizationId: ctx.organizationId,
        projectId: reqCheck.projectId,
        requirementId,
        attemptNumber,
        sourceVerificationId: latestVer?.id ?? null,
        triggerReason,
        status: "queued",
        repairTaskId: taskId,
        escalatedIdeaId: null,
        createdAt: now,
      })
      .returning();

    await tx
      .update(projectRequirements)
      .set({ stage: "dev", updatedAt: now })
      .where(eq(projectRequirements.id, requirementId));

    return {
      repair_attempt: {
        id: attemptRow!.id,
        requirement_id: requirementId,
        attempt_number: attemptNumber,
        max_auto_repairs: maxAutoRepairs,
        status: attemptRow!.status,
        repair_task_id: taskId,
        trigger_reason: triggerReason,
      },
      repair_task: mapTask(taskRow!),
    };
  });
}
