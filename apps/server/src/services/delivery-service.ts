import {
  appendEvent,
  computers,
  deliveryBatches,
  deliveryBatchRequirements,
  projectRequirements,
  projects,
  requirementVerifications,
} from "@artoo/db";
import {
  CiCheckSummaryV1Schema,
  DeliveryBatchV1Schema,
  type CiCheckSummaryV1,
  type DeliveryBatchV1,
  type DeliveryExecutorKind,
} from "@artoo/domain";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { DrizzleDb } from "@artoo/storage";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";

function requiredCapabilityForExecutor(kind: DeliveryExecutorKind): string {
  switch (kind) {
    case "git_pr":
      return "delivery.git_pr";
    case "github_release":
      return "delivery.github_release";
    case "live_deploy":
      return "delivery.live_deploy";
  }
}

async function mapDelivery(
  db: DrizzleDb,
  row: typeof deliveryBatches.$inferSelect,
  requirementIds?: string[],
): Promise<DeliveryBatchV1> {
  const reqIds =
    requirementIds ??
    (
      await db
        .select({ requirementId: deliveryBatchRequirements.requirementId })
        .from(deliveryBatchRequirements)
        .where(eq(deliveryBatchRequirements.deliveryBatchId, row.id))
    ).map((r) => r.requirementId);
  return DeliveryBatchV1Schema.parse({
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    executor_kind: row.executorKind,
    state: row.state,
    idempotency_key: row.idempotencyKey,
    requirement_ids: reqIds,
    head_branch: row.headBranch,
    base_branch: row.baseBranch,
    candidate_sha: row.candidateSha,
    candidate_manifest_digest: row.candidateManifestDigest,
    executor_computer_id: row.executorComputerId,
    pr_number: row.prNumber,
    pr_url: row.prUrl,
    ci_summary: row.ciSummaryJson ? CiCheckSummaryV1Schema.parse(row.ciSummaryJson) : null,
    merge_commit_sha: row.mergeCommitSha,
    release_tag: row.releaseTag,
    release_url: row.releaseUrl,
    checksums_sha256: row.checksumsSha256,
    created_by_user_id: row.createdByUserId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

export async function listProjectDeliveries(ctx: ServerContext, projectId: string): Promise<DeliveryBatchV1[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(deliveryBatches)
    .where(and(eq(deliveryBatches.projectId, projectId), eq(deliveryBatches.organizationId, ctx.organizationId)))
    .orderBy(desc(deliveryBatches.createdAt), desc(deliveryBatches.id));
  return Promise.all(rows.map((r) => mapDelivery(ctx.db.db, r)));
}

/**
 * Create an idempotent repository delivery batch (git_pr / github_release):
 * 1. Enforces online node permission precheck (NO_AUTHORIZED_DELIVERY_NODE if offline/missing).
 * 2. Enforces every selected requirement is accepted (ready_to_ship) with a passing SSOT verification receipt.
 * 3. Sets honest state ('pr_open' for git_pr — NEVER 'released' or 'live'!).
 */
export async function createDeliveryBatch(
  ctx: ServerContext,
  projectId: string,
  input: {
    executor_kind: DeliveryExecutorKind;
    idempotency_key: string;
    requirement_ids: string[];
    head_branch: string;
    base_branch?: string;
    candidate_sha: string;
    candidate_manifest_digest: string;
    pr_number?: number;
    pr_url?: string;
  },
): Promise<{ delivery: DeliveryBatchV1; replayed: boolean }> {
  if (!input.requirement_ids.length) throw AppError.validation("Select at least one accepted requirement to deliver");
  const baseBranch = input.base_branch?.trim() || "main";
  const requiredCap = requiredCapabilityForExecutor(input.executor_kind);

  return ctx.db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
    if (!project) throw AppError.notFound("project not found");

    // Idempotent replay by (org, project, idempotency_key) prevents duplicate PR creation.
    const [existing] = await tx
      .select()
      .from(deliveryBatches)
      .where(
        and(
          eq(deliveryBatches.organizationId, ctx.organizationId),
          eq(deliveryBatches.projectId, projectId),
          eq(deliveryBatches.idempotencyKey, input.idempotency_key),
        ),
      );
    if (existing) {
      const reqIds = (
        await tx
          .select({ requirementId: deliveryBatchRequirements.requirementId })
          .from(deliveryBatchRequirements)
          .where(eq(deliveryBatchRequirements.deliveryBatchId, existing.id))
      ).map((r) => r.requirementId);
      return { delivery: await mapDelivery(tx, existing, reqIds), replayed: true };
    }

    // Online node permission precheck!
    const onlineComputers = await tx
      .select()
      .from(computers)
      .where(
        and(
          eq(computers.organizationId, ctx.organizationId),
          eq(computers.status, "online"),
          isNull(computers.deletedAt),
        ),
      );
    const authorizedNode = onlineComputers.find((c) => {
      const caps = Array.isArray(c.capabilities) ? (c.capabilities as string[]) : [];
      return caps.includes(requiredCap);
    });
    if (!authorizedNode) {
      throw AppError.conflict(
        `NO_AUTHORIZED_DELIVERY_NODE: no online computer advertises '${requiredCap}' permission for this repository`,
        { code: "NO_AUTHORIZED_DELIVERY_NODE", required_capability: requiredCap },
      );
    }

    const reqRows = await tx
      .select()
      .from(projectRequirements)
      .where(
        and(
          eq(projectRequirements.organizationId, ctx.organizationId),
          eq(projectRequirements.projectId, projectId),
          inArray(projectRequirements.id, input.requirement_ids),
        ),
      );
    if (reqRows.length !== input.requirement_ids.length) {
      throw AppError.notFound("One or more selected requirements were not found in this project");
    }

    for (const req of reqRows) {
      if (req.stage !== "ready_to_ship" && req.stage !== "merged") {
        throw AppError.conflict(
          `REQUIREMENT_NOT_ACCEPTED: requirement ${req.code} is in stage '${req.stage}', expected 'ready_to_ship'`,
          { code: "REQUIREMENT_NOT_ACCEPTED", requirement_id: req.id, stage: req.stage },
        );
      }
      if (!req.latestVerificationId) {
        throw AppError.conflict(
          `VERIFICATION_NOT_PASSED: requirement ${req.code} lacks a passing verification receipt`,
        );
      }
      const [ver] = await tx
        .select()
        .from(requirementVerifications)
        .where(eq(requirementVerifications.id, req.latestVerificationId));
      if (!ver || ver.state !== "passed") {
        throw AppError.conflict(`VERIFICATION_NOT_PASSED: requirement ${req.code} latest verification is not passed`);
      }
    }

    const now = ctx.clock.nowIso();
    const id = ctx.idGen.generate("dlv");
    const initialState = input.executor_kind === "git_pr" ? "pr_open" : "queued";
    const prNumber = input.executor_kind === "git_pr" ? (input.pr_number ?? 1) : null;
    const prUrl =
      input.executor_kind === "git_pr" ? (input.pr_url ?? `https://github.com/org/repo/pull/${prNumber}`) : null;

    const [inserted] = await tx
      .insert(deliveryBatches)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId,
        executorKind: input.executor_kind,
        state: initialState,
        idempotencyKey: input.idempotency_key,
        headBranch: input.head_branch,
        baseBranch,
        candidateSha: input.candidate_sha,
        candidateManifestDigest: input.candidate_manifest_digest,
        executorComputerId: authorizedNode.id,
        prNumber,
        prUrl,
        ciSummaryJson: null,
        mergeCommitSha: null,
        releaseTag: null,
        releaseUrl: null,
        checksumsSha256: null,
        createdByUserId: ctx.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    for (const reqId of input.requirement_ids) {
      await tx.insert(deliveryBatchRequirements).values({ deliveryBatchId: id, requirementId: reqId });
    }

    if (input.executor_kind === "git_pr") {
      await tx
        .update(projectRequirements)
        .set({ stage: "pr_open", deliveryRef: prUrl, updatedAt: now })
        .where(inArray(projectRequirements.id, input.requirement_ids));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.delivery.created",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: id,
        projectId,
        payload: {
          delivery_id: id,
          executor_kind: input.executor_kind,
          state: initialState,
          pr_number: prNumber,
          candidate_sha: input.candidate_sha,
          requirement_ids: input.requirement_ids,
        },
      }),
    );

    return { delivery: await mapDelivery(tx, inserted!, input.requirement_ids), replayed: false };
  });
}

export async function syncDeliveryCiStatus(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  ciSummary: CiCheckSummaryV1,
): Promise<DeliveryBatchV1> {
  const parsedCi = CiCheckSummaryV1Schema.parse(ciSummary);
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveryBatches)
      .where(
        and(
          eq(deliveryBatches.id, deliveryId),
          eq(deliveryBatches.projectId, projectId),
          eq(deliveryBatches.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("delivery batch not found");
    const [updated] = await tx
      .update(deliveryBatches)
      .set({ ciSummaryJson: parsedCi, updatedAt: ctx.clock.nowIso() })
      .where(eq(deliveryBatches.id, deliveryId))
      .returning();
    return mapDelivery(tx, updated!);
  });
}

export async function confirmDeliveryMerge(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: { merge_commit_sha: string; candidate_sha: string },
): Promise<DeliveryBatchV1> {
  if (!/^[a-f0-9]{40}$/.test(input.merge_commit_sha)) {
    throw AppError.validation("merge_commit_sha must be a 40-char lowercase hex git SHA");
  }
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveryBatches)
      .where(
        and(
          eq(deliveryBatches.id, deliveryId),
          eq(deliveryBatches.projectId, projectId),
          eq(deliveryBatches.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("delivery batch not found");
    if (row.state === "withdrawn") throw AppError.conflict("Cannot merge a withdrawn delivery batch");
    if (row.candidateSha !== input.candidate_sha) {
      throw AppError.conflict(
        `CANDIDATE_SHA_DRIFT: delivery candidate ${row.candidateSha} differs from ${input.candidate_sha}; re-verify before merging`,
        { code: "CANDIDATE_SHA_DRIFT" },
      );
    }
    const ci = row.ciSummaryJson ? CiCheckSummaryV1Schema.safeParse(row.ciSummaryJson) : null;
    if (!ci?.success || ci.data.state !== "passing") {
      throw AppError.conflict("CI_NOT_PASSING: required CI checks must pass before confirming merge", {
        code: "CI_NOT_PASSING",
        ci_state: ci?.success ? ci.data.state : "missing",
      });
    }
    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(deliveryBatches)
      .set({ state: "merged", mergeCommitSha: input.merge_commit_sha, updatedAt: now })
      .where(eq(deliveryBatches.id, deliveryId))
      .returning();

    const links = await tx
      .select({ requirementId: deliveryBatchRequirements.requirementId })
      .from(deliveryBatchRequirements)
      .where(eq(deliveryBatchRequirements.deliveryBatchId, deliveryId));
    const reqIds = links.map((l) => l.requirementId);
    if (reqIds.length) {
      await tx
        .update(projectRequirements)
        .set({ stage: "merged", deliveryRef: input.merge_commit_sha, updatedAt: now })
        .where(inArray(projectRequirements.id, reqIds));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.delivery.merged",
        actorType: "system",
        actorId: "git_pr_executor",
        correlationId: deliveryId,
        projectId,
        payload: { delivery_id: deliveryId, merge_commit_sha: input.merge_commit_sha, requirement_ids: reqIds },
      }),
    );

    return mapDelivery(tx, updated!, reqIds);
  });
}

/**
 * Withdraw an unmerged PR delivery (returns requirements to ready_to_ship).
 * Explicitly records live_environment_changed: false — repository withdrawal is NOT live rollback!
 */
export async function withdrawDeliveryBatch(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
): Promise<{ delivery: DeliveryBatchV1; live_environment_changed: false }> {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveryBatches)
      .where(
        and(
          eq(deliveryBatches.id, deliveryId),
          eq(deliveryBatches.projectId, projectId),
          eq(deliveryBatches.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("delivery batch not found");
    if (row.state === "merged") {
      throw AppError.conflict("Cannot withdraw an already merged PR; use live deployment rollback or a revert PR");
    }
    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(deliveryBatches)
      .set({ state: "withdrawn", updatedAt: now })
      .where(eq(deliveryBatches.id, deliveryId))
      .returning();

    const links = await tx
      .select({ requirementId: deliveryBatchRequirements.requirementId })
      .from(deliveryBatchRequirements)
      .where(eq(deliveryBatchRequirements.deliveryBatchId, deliveryId));
    const reqIds = links.map((l) => l.requirementId);
    if (reqIds.length && row.state === "pr_open") {
      await tx
        .update(projectRequirements)
        .set({ stage: "ready_to_ship", deliveryRef: null, updatedAt: now })
        .where(inArray(projectRequirements.id, reqIds));
    }

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.delivery.withdrawn",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: deliveryId,
        projectId,
        payload: {
          delivery_id: deliveryId,
          previous_state: row.state,
          live_environment_changed: false,
          returned_requirement_ids: reqIds,
        },
      }),
    );

    return { delivery: await mapDelivery(tx, updated!, reqIds), live_environment_changed: false };
  });
}
