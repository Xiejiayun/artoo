import {
  appendEvent,
  blockers,
  ideaDisagreements,
  projectIdeas,
  projectRequirements,
  projects,
  requirementIndependentReviews,
  requirementVerifications,
  tasks,
} from "@artoo/db";
import {
  InboxResponseV1Schema,
  RequirementVerificationV1Schema,
  RequirementWithVerificationV1Schema,
  VersionRefV1Schema,
  type InboxItemV1,
  type InboxResponseV1,
  type RequirementVerificationV1,
  type RequirementWithVerificationV1,
  type VersionRefV1,
} from "@artoo/domain";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import { mapRequirement } from "./idea-service.js";

export function mapRequirementVerification(
  row: typeof requirementVerifications.$inferSelect,
): RequirementVerificationV1 {
  return RequirementVerificationV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    requirement_id: row.requirementId,
    version_ref: VersionRefV1Schema.parse(row.versionRefJson),
    manifest_digest: row.manifestDigest,
    profile_id: row.profileId,
    state: row.state,
    passed: row.passedCount,
    total: row.totalCount,
    repair_attempt: row.repairAttempt,
    failing_log_excerpt: row.failingLogExcerpt,
    recorded_by_computer_id: row.recordedByComputerId,
    verified_at: row.verifiedAt,
    created_at: row.createdAt,
  });
}

export async function recordRequirementVerification(
  ctx: ServerContext,
  requirementId: string,
  input: {
    version_ref: VersionRefV1;
    manifest_digest: string;
    profile_id: string;
    state: "pending" | "passed" | "failed";
    passed: number;
    total: number;
    repair_attempt?: number;
    failing_log_excerpt?: string | null;
    recorded_by_computer_id?: string | null;
  },
): Promise<RequirementWithVerificationV1> {
  const versionRef = VersionRefV1Schema.parse(input.version_ref);
  if (input.passed < 0 || input.total < 0 || input.passed > input.total) {
    throw AppError.validation("passed must be between 0 and total");
  }
  if (input.state === "passed" && input.passed !== input.total) {
    throw AppError.validation("Verification state cannot be 'passed' when passed < total");
  }
  return ctx.db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(projectRequirements)
      .where(and(eq(projectRequirements.id, requirementId), eq(projectRequirements.organizationId, ctx.organizationId)))
      .for("update");
    if (!reqRow) throw AppError.notFound("requirement not found");
    const now = ctx.clock.nowIso();
    const verId = ctx.idGen.generate("ver");
    const [verRow] = await tx
      .insert(requirementVerifications)
      .values({
        id: verId,
        organizationId: ctx.organizationId,
        projectId: reqRow.projectId,
        requirementId,
        versionRefJson: versionRef,
        manifestDigest: input.manifest_digest,
        profileId: input.profile_id,
        state: input.state,
        passedCount: input.passed,
        totalCount: input.total,
        repairAttempt: input.repair_attempt ?? 0,
        failingLogExcerpt: input.failing_log_excerpt ?? null,
        recordedByComputerId: input.recorded_by_computer_id ?? null,
        verifiedAt: now,
        createdAt: now,
      })
      .returning();

    const nextStage = input.state === "passed" ? "review" : "dev";
    const [updatedReq] = await tx
      .update(projectRequirements)
      .set({ latestVerificationId: verId, stage: nextStage, updatedAt: now })
      .where(eq(projectRequirements.id, requirementId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "requirement.verification.recorded",
        actorType: "system",
        actorId: "node_verifier",
        correlationId: verId,
        projectId: reqRow.projectId,
        payload: {
          requirement_id: requirementId,
          verification_id: verId,
          state: input.state,
          passed: input.passed,
          total: input.total,
          manifest_digest: input.manifest_digest,
        },
      }),
    );

    return RequirementWithVerificationV1Schema.parse({
      ...mapRequirement(updatedReq!),
      verification: mapRequirementVerification(verRow!),
    });
  });
}

export async function getRequirementWithVerification(
  ctx: ServerContext,
  requirementId: string,
): Promise<RequirementWithVerificationV1> {
  const [reqRow] = await ctx.db.db
    .select()
    .from(projectRequirements)
    .where(and(eq(projectRequirements.id, requirementId), eq(projectRequirements.organizationId, ctx.organizationId)));
  if (!reqRow) throw AppError.notFound("requirement not found");
  const verRow = reqRow.latestVerificationId
    ? (
        await ctx.db.db
          .select()
          .from(requirementVerifications)
          .where(
            and(
              eq(requirementVerifications.id, reqRow.latestVerificationId),
              eq(requirementVerifications.organizationId, ctx.organizationId),
            ),
          )
      )[0]
    : undefined;
  return RequirementWithVerificationV1Schema.parse({
    ...mapRequirement(reqRow),
    verification: verRow ? mapRequirementVerification(verRow) : null,
  });
}

export async function listProjectRequirementsProgress(
  ctx: ServerContext,
  projectId: string,
): Promise<{
  project_id: string;
  requirements: RequirementWithVerificationV1[];
  open_disagreements_count: number;
}> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");

  const reqRows = await ctx.db.db
    .select()
    .from(projectRequirements)
    .where(
      and(eq(projectRequirements.projectId, projectId), eq(projectRequirements.organizationId, ctx.organizationId)),
    )
    .orderBy(desc(projectRequirements.updatedAt), desc(projectRequirements.id));

  const latestIds = reqRows.map((r) => r.latestVerificationId).filter((id): id is string => Boolean(id));
  const verRows = latestIds.length
    ? await ctx.db.db
        .select()
        .from(requirementVerifications)
        .where(
          and(
            eq(requirementVerifications.organizationId, ctx.organizationId),
            inArray(requirementVerifications.id, latestIds),
          ),
        )
    : [];
  const verById = new Map(verRows.map((v) => [v.id, mapRequirementVerification(v)]));

  const projectIdeaRows = await ctx.db.db
    .select({ id: projectIdeas.id })
    .from(projectIdeas)
    .where(and(eq(projectIdeas.projectId, projectId), eq(projectIdeas.organizationId, ctx.organizationId)));
  const ideaIds = projectIdeaRows.map((i) => i.id);
  const openDis = ideaIds.length
    ? await ctx.db.db
        .select({ id: ideaDisagreements.id })
        .from(ideaDisagreements)
        .where(
          and(
            eq(ideaDisagreements.organizationId, ctx.organizationId),
            inArray(ideaDisagreements.ideaId, ideaIds),
            eq(ideaDisagreements.status, "open"),
          ),
        )
    : [];

  return {
    project_id: projectId,
    requirements: reqRows.map((r) =>
      RequirementWithVerificationV1Schema.parse({
        ...mapRequirement(r),
        verification: r.latestVerificationId ? (verById.get(r.latestVerificationId) ?? null) : null,
      }),
    ),
    open_disagreements_count: openDis.length,
  };
}

/**
 * Hard server acceptance gate (E2E-06):
 * Refuses with 409 VERIFICATION_NOT_PASSED whenever the latest node-owned
 * verification receipt is missing or state !== "passed".
 */
export async function acceptRequirement(
  ctx: ServerContext,
  requirementId: string,
): Promise<RequirementWithVerificationV1> {
  return ctx.db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(projectRequirements)
      .where(and(eq(projectRequirements.id, requirementId), eq(projectRequirements.organizationId, ctx.organizationId)))
      .for("update");
    if (!reqRow) throw AppError.notFound("requirement not found");

    const verRow = reqRow.latestVerificationId
      ? (
          await tx
            .select()
            .from(requirementVerifications)
            .where(
              and(
                eq(requirementVerifications.id, reqRow.latestVerificationId),
                eq(requirementVerifications.organizationId, ctx.organizationId),
              ),
            )
        )[0]
      : undefined;

    if (!verRow || verRow.state !== "passed" || verRow.passedCount !== verRow.totalCount) {
      throw AppError.conflict(
        verRow
          ? `VERIFICATION_NOT_PASSED: latest verification is ${verRow.state} (${verRow.passedCount}/${verRow.totalCount})`
          : "VERIFICATION_NOT_PASSED: no passing node-owned verification receipt exists for this requirement",
        {
          code: "VERIFICATION_NOT_PASSED",
          state: verRow?.state ?? "missing",
          passed: verRow?.passedCount ?? 0,
          total: verRow?.totalCount ?? 0,
        },
      );
    }

    const latestReview = (
      await tx
        .select()
        .from(requirementIndependentReviews)
        .where(
          and(
            eq(requirementIndependentReviews.requirementId, requirementId),
            eq(requirementIndependentReviews.verificationId, verRow.id),
            eq(requirementIndependentReviews.organizationId, ctx.organizationId),
          ),
        )
        .orderBy(desc(requirementIndependentReviews.createdAt))
        .limit(1)
    )[0];
    if (latestReview && latestReview.outcome === "changes_requested") {
      throw AppError.conflict(
        `INDEPENDENT_REVIEW_CHANGES_REQUESTED: reviewer ${latestReview.reviewerAgentId} requested changes on verification ${verRow.id}`,
        { code: "INDEPENDENT_REVIEW_CHANGES_REQUESTED", review_id: latestReview.id },
      );
    }

    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(projectRequirements)
      .set({ stage: "ready_to_ship", updatedAt: now })
      .where(eq(projectRequirements.id, requirementId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "requirement.accepted",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: requirementId,
        projectId: reqRow.projectId,
        payload: {
          requirement_id: requirementId,
          verification_id: verRow.id,
          manifest_digest: verRow.manifestDigest,
          passed: verRow.passedCount,
          total: verRow.totalCount,
        },
      }),
    );

    return RequirementWithVerificationV1Schema.parse({
      ...mapRequirement(updated!),
      verification: mapRequirementVerification(verRow),
    });
  });
}

/**
 * Single Source of Truth cross-project Inbox projection (GET /api/v1/inbox):
 * Answers "What is the team waiting on me for right now?"
 * Priority order:
 *   1. Open disagreements (decision_needed)
 *   2. Failed protected verifications (verification_failed)
 *   3. Passing verifications ready for acceptance (ready_for_acceptance)
 *   4. Open blockers (blocker_open)
 */
export async function getUnifiedInbox(ctx: ServerContext): Promise<InboxResponseV1> {
  const db = ctx.db.db;
  const orgProjects = await db.select().from(projects).where(eq(projects.organizationId, ctx.organizationId));
  const projectNameById = new Map(orgProjects.map((p) => [p.id, p.name]));

  const items: InboxItemV1[] = [];

  // 1. Open disagreements across all org ideas
  const allIdeas = await db.select().from(projectIdeas).where(eq(projectIdeas.organizationId, ctx.organizationId));
  const ideaById = new Map(allIdeas.map((i) => [i.id, i]));
  const openDis = await db
    .select()
    .from(ideaDisagreements)
    .where(and(eq(ideaDisagreements.organizationId, ctx.organizationId), eq(ideaDisagreements.status, "open")));
  for (const dis of openDis) {
    const idea = ideaById.get(dis.ideaId);
    if (!idea) continue;
    items.push({
      id: `inbox_dis_${dis.id}`,
      kind: "decision_needed",
      urgency: 1,
      project_id: idea.projectId,
      project_name: projectNameById.get(idea.projectId) ?? idea.projectId,
      title: dis.question,
      reason: `Idea '${idea.title}' has an unresolved disagreement waiting for decision`,
      affected_code: null,
      entity_id: dis.id,
      verification: null,
      created_at: dis.createdAt,
    });
  }

  // 2 & 3. Requirements joined with their exact SSOT verification receipt
  const allReqs = await db
    .select()
    .from(projectRequirements)
    .where(eq(projectRequirements.organizationId, ctx.organizationId));
  const latestVerIds = allReqs.map((r) => r.latestVerificationId).filter((v): v is string => Boolean(v));
  const verRows = latestVerIds.length
    ? await db
        .select()
        .from(requirementVerifications)
        .where(
          and(
            eq(requirementVerifications.organizationId, ctx.organizationId),
            inArray(requirementVerifications.id, latestVerIds),
          ),
        )
    : [];
  const verById = new Map(verRows.map((v) => [v.id, mapRequirementVerification(v)]));

  for (const req of allReqs) {
    const ver = req.latestVerificationId ? (verById.get(req.latestVerificationId) ?? null) : null;
    if (ver && ver.state === "failed") {
      items.push({
        id: `inbox_ver_fail_${req.id}`,
        kind: "verification_failed",
        urgency: 2,
        project_id: req.projectId,
        project_name: projectNameById.get(req.projectId) ?? req.projectId,
        title: `[${req.code}] ${req.title}`,
        reason: `Protected verification failed (${ver.passed}/${ver.total})${ver.failing_log_excerpt ? `: ${ver.failing_log_excerpt.slice(0, 140)}` : ""}`,
        affected_code: req.code,
        entity_id: req.id,
        verification: ver,
        created_at: ver.verified_at,
      });
    } else if (ver && ver.state === "passed" && req.stage === "review") {
      items.push({
        id: `inbox_ver_pass_${req.id}`,
        kind: "ready_for_acceptance",
        urgency: 3,
        project_id: req.projectId,
        project_name: projectNameById.get(req.projectId) ?? req.projectId,
        title: `[${req.code}] ${req.title}`,
        reason: `Protected verification passed (${ver.passed}/${ver.total}); ready for acceptance`,
        affected_code: req.code,
        entity_id: req.id,
        verification: ver,
        created_at: ver.verified_at,
      });
    }
  }

  // 4. Open blockers
  const openBlockers = await db
    .select()
    .from(blockers)
    .where(and(eq(blockers.organizationId, ctx.organizationId), eq(blockers.status, "open")));
  const taskIds = openBlockers.map((b) => b.taskId).filter((id): id is string => Boolean(id));
  const taskRows = taskIds.length
    ? await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.organizationId, ctx.organizationId), inArray(tasks.id, taskIds)))
    : [];
  const taskById = new Map(taskRows.map((t) => [t.id, t]));
  for (const b of openBlockers) {
    const t = b.taskId ? taskById.get(b.taskId) : undefined;
    const projectId = t?.projectId ?? orgProjects[0]?.id ?? "unknown";
    items.push({
      id: `inbox_blk_${b.id}`,
      kind: "blocker_open",
      urgency: 4,
      project_id: projectId,
      project_name: projectNameById.get(projectId) ?? projectId,
      title: t ? `Blocked: ${t.title}` : b.summary,
      reason: b.summary,
      affected_code: null,
      entity_id: b.id,
      verification: null,
      created_at: b.createdAt,
    });
  }

  items.sort((a, b) => a.urgency - b.urgency || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));

  return InboxResponseV1Schema.parse({
    version: 1,
    items,
    counts: {
      decision_needed: items.filter((i) => i.kind === "decision_needed").length,
      verification_failed: items.filter((i) => i.kind === "verification_failed").length,
      ready_for_acceptance: items.filter((i) => i.kind === "ready_for_acceptance").length,
      blocker_open: items.filter((i) => i.kind === "blocker_open").length,
    },
  });
}
