import { appendEvent, liveDeployments, projectAuthorizations, projects } from "@artoo/db";
import { ProjectAuthorizationScopeV1Schema } from "@artoo/domain";
import { and, desc, eq } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";

export interface ExternalProbeInput {
  observed_url: string;
  http_status: number;
  observed_release_id: string | null;
  observed_artifact_digest: string | null;
  functional_checks: Array<{ name: string; passed: boolean; detail?: string }>;
  probed_at?: string;
}

export interface LiveDeploymentView {
  id: string;
  organization_id: string;
  project_id: string;
  delivery_batch_id: string;
  gate_id: string;
  trigger_source: string;
  deploy_count: number;
  target_environment: string;
  deployed_commit_sha: string;
  expected_artifact_digest: string;
  expected_release_id: string;
  pipeline_run_id: string | null;
  status: "triggered" | "healthy_verified" | "version_mismatch" | "version_unproven" | "failed" | "rolled_back";
  external_probe: unknown;
  business_acceptance: unknown;
  previous_healthy_deployment_id: string | null;
  created_at: string;
  updated_at: string;
}

function mapLiveDeployment(row: typeof liveDeployments.$inferSelect): LiveDeploymentView {
  return {
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    delivery_batch_id: row.deliveryBatchId,
    gate_id: row.gateId,
    trigger_source: row.triggerSource,
    deploy_count: row.deployCount,
    target_environment: row.targetEnvironment,
    deployed_commit_sha: row.deployedCommitSha,
    expected_artifact_digest: row.expectedArtifactDigest,
    expected_release_id: row.expectedReleaseId,
    pipeline_run_id: row.pipelineRunId,
    status: row.status as LiveDeploymentView["status"],
    external_probe: row.externalProbeJson,
    business_acceptance: row.businessAcceptanceJson,
    previous_healthy_deployment_id: row.previousHealthyDeploymentId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export async function listProjectLiveDeployments(ctx: ServerContext, projectId: string): Promise<LiveDeploymentView[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(liveDeployments)
    .where(and(eq(liveDeployments.projectId, projectId), eq(liveDeployments.organizationId, ctx.organizationId)))
    .orderBy(desc(liveDeployments.createdAt), desc(liveDeployments.id));
  return rows.map(mapLiveDeployment);
}

/**
 * Evaluate an external probe from outside the target environment:
 * - HTTP != 2xx or any functional check failed -> 'failed'
 * - Missing observed_release_id or observed_artifact_digest -> 'version_unproven' (even on HTTP 200!)
 * - Mismatched release_id or artifact_digest -> 'version_mismatch' (even on HTTP 200!)
 * - Exact release_id + exact artifact_digest + HTTP 2xx + all functional checks passed -> 'healthy_verified'
 */
export async function recordExternalLiveProbe(
  ctx: ServerContext,
  projectId: string,
  deploymentId: string,
  probe: ExternalProbeInput,
): Promise<LiveDeploymentView> {
  if (!probe.functional_checks.length) {
    throw AppError.validation(
      "External probe must include at least one business/functional check (HTTP 200 alone is insufficient)",
    );
  }
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.id, deploymentId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("live deployment not found");
    if (row.status === "rolled_back") {
      throw AppError.conflict("Cannot overwrite a rolled_back deployment with a healthy probe");
    }

    const now = ctx.clock.nowIso();
    const httpOk = probe.http_status >= 200 && probe.http_status < 300;
    const checksOk = probe.functional_checks.every((c) => c.passed);

    let nextStatus: LiveDeploymentView["status"];
    if (!httpOk || !checksOk) {
      nextStatus = "failed";
    } else if (!probe.observed_release_id || !probe.observed_artifact_digest) {
      nextStatus = "version_unproven";
    } else if (
      probe.observed_release_id !== row.expectedReleaseId ||
      probe.observed_artifact_digest !== row.expectedArtifactDigest
    ) {
      nextStatus = "version_mismatch";
    } else {
      nextStatus = "healthy_verified";
    }

    const probeRecord = {
      ...probe,
      probed_at: probe.probed_at ?? now,
      evaluated_status: nextStatus,
    };

    const [updated] = await tx
      .update(liveDeployments)
      .set({
        status: nextStatus,
        externalProbeJson: probeRecord,
        updatedAt: now,
      })
      .where(eq(liveDeployments.id, deploymentId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.external_probe.recorded",
        actorType: "system",
        actorId: "external_probe",
        correlationId: deploymentId,
        projectId,
        payload: {
          deployment_id: deploymentId,
          evaluated_status: nextStatus,
          observed_release_id: probe.observed_release_id,
          expected_release_id: row.expectedReleaseId,
          observed_artifact_digest: probe.observed_artifact_digest,
          expected_artifact_digest: row.expectedArtifactDigest,
        },
      }),
    );

    return mapLiveDeployment(updated!);
  });
}

/**
 * Independent user post-launch business acceptance:
 * Strictly blocked unless external probe proved status === 'healthy_verified'.
 */
export async function submitLiveBusinessAcceptance(
  ctx: ServerContext,
  projectId: string,
  deploymentId: string,
  input: {
    outcome: "accepted" | "rejected";
    notes?: string;
    checklist: Array<{ item: string; passed: boolean }>;
  },
): Promise<LiveDeploymentView> {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.id, deploymentId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("live deployment not found");
    if (row.status !== "healthy_verified") {
      throw AppError.conflict(
        `LIVE_VERSION_NOT_VERIFIED: business acceptance requires status='healthy_verified' (current status='${row.status}')`,
        { code: "LIVE_VERSION_NOT_VERIFIED", status: row.status },
      );
    }

    const now = ctx.clock.nowIso();
    const acceptanceRecord = {
      accepted_by_user_id: ctx.actorUserId,
      outcome: input.outcome,
      notes: input.notes?.trim() ?? "",
      checklist: input.checklist,
      accepted_at: now,
    };
    const [updated] = await tx
      .update(liveDeployments)
      .set({
        businessAcceptanceJson: acceptanceRecord,
        updatedAt: now,
      })
      .where(eq(liveDeployments.id, deploymentId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.business_acceptance.recorded",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: deploymentId,
        projectId,
        payload: {
          deployment_id: deploymentId,
          outcome: input.outcome,
          deployed_commit_sha: row.deployedCommitSha,
          expected_artifact_digest: row.expectedArtifactDigest,
        },
      }),
    );

    return mapLiveDeployment(updated!);
  });
}

/**
 * Authorized live rollback to the previous healthy version with mandatory external re-probe:
 * - Refuses if no previous healthy version exists (409 NO_PREVIOUS_HEALTHY_VERSION).
 * - Refuses if caller asks for auto-rollback when project rollback_policy !== 'auto_last_healthy'.
 * - Refuses if external re-probe fails or does NOT match the previous healthy version's exact release_id + artifact_digest!
 * - Marks the failed candidate 'rolled_back' (never 'healthy_verified' — rollback is recovery, not delivery of the failed candidate!).
 */
export async function rollbackLiveDeployment(
  ctx: ServerContext,
  projectId: string,
  deploymentId: string,
  input: {
    automatic?: boolean;
    reason: string;
    reprobe: ExternalProbeInput;
  },
): Promise<{
  failed_deployment: LiveDeploymentView;
  restored_deployment: LiveDeploymentView;
  recovery_verified: true;
}> {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.id, deploymentId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!row) throw AppError.notFound("live deployment not found");

    if (input.automatic) {
      const [auth] = await tx
        .select()
        .from(projectAuthorizations)
        .where(
          and(
            eq(projectAuthorizations.projectId, projectId),
            eq(projectAuthorizations.organizationId, ctx.organizationId),
          ),
        );
      const scope = auth && auth.status === "active" ? ProjectAuthorizationScopeV1Schema.parse(auth.scope ?? {}) : null;
      if (!scope || scope.rollback_policy !== "auto_last_healthy") {
        throw AppError.conflict("AUTO_ROLLBACK_NOT_AUTHORIZED: project rollback_policy is not 'auto_last_healthy'", {
          code: "AUTO_ROLLBACK_NOT_AUTHORIZED",
        });
      }
    }

    if (!row.previousHealthyDeploymentId) {
      throw AppError.conflict(
        "NO_PREVIOUS_HEALTHY_VERSION: no prior healthy deployment exists to restore; fault retained for operator recovery",
        { code: "NO_PREVIOUS_HEALTHY_VERSION" },
      );
    }

    const [prevHealthy] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.id, row.previousHealthyDeploymentId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.organizationId, ctx.organizationId),
        ),
      );
    if (!prevHealthy) {
      throw AppError.conflict("NO_PREVIOUS_HEALTHY_VERSION: previous healthy deployment record missing");
    }

    const httpOk = input.reprobe.http_status >= 200 && input.reprobe.http_status < 300;
    const checksOk =
      input.reprobe.functional_checks.length > 0 && input.reprobe.functional_checks.every((c) => c.passed);
    const identityMatchesPrev =
      input.reprobe.observed_release_id === prevHealthy.expectedReleaseId &&
      input.reprobe.observed_artifact_digest === prevHealthy.expectedArtifactDigest;

    if (!httpOk || !checksOk || !identityMatchesPrev) {
      // Retain failure status; NEVER claim recovery when re-probe cannot prove the previous healthy version is live!
      await tx
        .update(liveDeployments)
        .set({ status: "failed", updatedAt: ctx.clock.nowIso() })
        .where(eq(liveDeployments.id, deploymentId));
      throw AppError.conflict(
        "ROLLBACK_REPROBE_FAILED: external re-probe did not confirm restoration of the previous healthy version; fault retained",
        {
          code: "ROLLBACK_REPROBE_FAILED",
          expected_previous_release_id: prevHealthy.expectedReleaseId,
          observed_release_id: input.reprobe.observed_release_id,
          http_status: input.reprobe.http_status,
          checks_ok: checksOk,
        },
      );
    }

    const now = ctx.clock.nowIso();
    const [updatedFailed] = await tx
      .update(liveDeployments)
      .set({
        status: "rolled_back",
        externalProbeJson: {
          ...(row.externalProbeJson && typeof row.externalProbeJson === "object" ? row.externalProbeJson : {}),
          rollback_reason: input.reason,
          rollback_restored_deployment_id: prevHealthy.id,
          rollback_reprobe: { ...input.reprobe, verified_at: now },
        },
        updatedAt: now,
      })
      .where(eq(liveDeployments.id, deploymentId))
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.rolled_back",
        actorType: input.automatic ? "system" : "user",
        actorId: input.automatic ? "release_recovery" : ctx.actorUserId,
        correlationId: deploymentId,
        projectId,
        payload: {
          failed_deployment_id: deploymentId,
          restored_deployment_id: prevHealthy.id,
          restored_release_id: prevHealthy.expectedReleaseId,
          reason: input.reason,
        },
      }),
    );

    return {
      failed_deployment: mapLiveDeployment(updatedFailed!),
      restored_deployment: mapLiveDeployment(prevHealthy),
      recovery_verified: true,
    };
  });
}
