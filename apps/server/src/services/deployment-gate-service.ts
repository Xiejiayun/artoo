import {
  appendEvent,
  deliveryBatches,
  deliveryBatchRequirements,
  deploymentGates,
  liveDeployments,
  projectAuthorizations,
  projectRequirements,
} from "@artoo/db";
import { CiCheckSummaryV1Schema, ProjectAuthorizationScopeV1Schema } from "@artoo/domain";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import { recordProjectDecision } from "./project-governance-service.js";

const GIT_SHA_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;

export async function approvePreMergeDeployGate(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: {
    base_branch_sha: string;
    candidate_sha: string;
    artifact_digest: string;
    target_environment?: string;
    decider_kind?: "user" | "decision_maker_agent";
    decider_agent_id?: string | null;
    requires_human_approval?: boolean;
    rationale?: string;
    revision?: number;
  },
) {
  if (!GIT_SHA_RE.test(input.base_branch_sha) || !GIT_SHA_RE.test(input.candidate_sha)) {
    throw AppError.validation("base_branch_sha and candidate_sha must be 40-char git SHAs");
  }
  if (!SHA256_RE.test(input.artifact_digest)) {
    throw AppError.validation("artifact_digest must be a sha256:<64-hex> digest");
  }

  const [auth] = await ctx.db.db
    .select()
    .from(projectAuthorizations)
    .where(
      and(eq(projectAuthorizations.projectId, projectId), eq(projectAuthorizations.organizationId, ctx.organizationId)),
    );
  const scope = auth && auth.status === "active" ? ProjectAuthorizationScopeV1Schema.parse(auth.scope ?? {}) : null;
  if (!auth || !scope || scope.deploy_trigger !== "deploy_on_merge") {
    throw AppError.conflict(
      `DEPLOY_TRIGGER_UNCONFIGURED: pre-merge deployment gate requires active project deploy_trigger='deploy_on_merge' (got '${scope?.deploy_trigger ?? "unconfigured"}')`,
      { code: "DEPLOY_TRIGGER_UNCONFIGURED", deploy_trigger: scope?.deploy_trigger ?? "unconfigured" },
    );
  }
  const targetEnvironment = input.target_environment?.trim() || scope.target_environment;
  if (!targetEnvironment) {
    throw AppError.validation("target_environment must be configured in project authorization or request");
  }
  if (scope.target_environment && targetEnvironment !== scope.target_environment) {
    throw AppError.conflict(
      `ENVIRONMENT_OUT_OF_SCOPE: '${targetEnvironment}' does not match authorized target '${scope.target_environment}'`,
      { code: "ENVIRONMENT_OUT_OF_SCOPE" },
    );
  }

  const [delivery] = await ctx.db.db
    .select()
    .from(deliveryBatches)
    .where(
      and(
        eq(deliveryBatches.id, deliveryId),
        eq(deliveryBatches.projectId, projectId),
        eq(deliveryBatches.organizationId, ctx.organizationId),
      ),
    );
  if (!delivery) throw AppError.notFound("delivery batch not found");
  if (delivery.state !== "pr_open") {
    throw AppError.conflict(`Pre-merge gate requires delivery in 'pr_open' state, got '${delivery.state}'`);
  }
  if (delivery.candidateSha !== input.candidate_sha) {
    throw AppError.conflict(
      `CANDIDATE_SHA_DRIFT: delivery candidate ${delivery.candidateSha} != ${input.candidate_sha}`,
      { code: "CANDIDATE_SHA_DRIFT" },
    );
  }

  const existingGates = await ctx.db.db
    .select({ id: deploymentGates.id })
    .from(deploymentGates)
    .where(
      and(eq(deploymentGates.deliveryBatchId, deliveryId), eq(deploymentGates.organizationId, ctx.organizationId)),
    );
  const subjectRevision = input.revision ?? existingGates.length + 1;

  const { decision } = await recordProjectDecision(ctx, projectId, {
    authorization_version: auth.version,
    decider_kind: input.decider_kind ?? "user",
    decider_agent_id: input.decider_agent_id ?? null,
    subject_kind: "release_gate",
    subject_id: `pre_merge:${deliveryId}`,
    subject_revision: subjectRevision,
    outcome: "approved",
    rationale:
      input.rationale?.trim() ||
      `Approve deploy-on-merge for candidate ${input.candidate_sha.slice(0, 12)} onto ${targetEnvironment}`,
    requires_human_approval: input.requires_human_approval,
  });

  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.nowIso();
    const id = ctx.idGen.generate("gate");
    const [inserted] = await tx
      .insert(deploymentGates)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId,
        deliveryBatchId: deliveryId,
        deployTrigger: "deploy_on_merge",
        authorizationVersion: auth.version,
        decisionId: decision.id,
        baseBranchSha: input.base_branch_sha,
        candidateSha: input.candidate_sha,
        artifactDigest: input.artifact_digest,
        targetEnvironment,
        status: "approved",
        invalidationReason: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.gate.approved",
        actorType: decision.decider_kind === "user" ? "user" : "agent",
        actorId: decision.decider_kind === "user" ? decision.decider_user_id! : decision.decider_agent_id!,
        correlationId: id,
        projectId,
        payload: {
          gate_id: id,
          delivery_id: deliveryId,
          deploy_trigger: "deploy_on_merge",
          authorization_version: auth.version,
          base_branch_sha: input.base_branch_sha,
          candidate_sha: input.candidate_sha,
          artifact_digest: input.artifact_digest,
          target_environment: targetEnvironment,
        },
      }),
    );

    return {
      gate: {
        id: inserted!.id,
        delivery_batch_id: deliveryId,
        deploy_trigger: inserted!.deployTrigger,
        authorization_version: inserted!.authorizationVersion,
        decision_id: inserted!.decisionId,
        base_branch_sha: inserted!.baseBranchSha,
        candidate_sha: inserted!.candidateSha,
        artifact_digest: inserted!.artifactDigest,
        target_environment: inserted!.targetEnvironment,
        status: inserted!.status,
      },
      decision,
    };
  });
}

/**
 * Execute merge for a deploy_on_merge project:
 * - Strictly checks current_base_branch_sha === gate.baseBranchSha; if main moved,
 *   invalidates the stale gate and rejects with 409 BASE_BRANCH_MOVED_REVERIFY_REQUIRED (0 deploys!).
 * - Strictly checks authorization_version unchanged and CI passing.
 * - Consumes gate and records exactly ONE merge_pipeline live_deployments entry (never triggers a second deploy!).
 */
export async function executeDeployOnMerge(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: {
    gate_id: string;
    current_base_branch_sha: string;
    observed_merge_commit_sha: string;
    pipeline_run_id?: string;
    idempotency_key?: string;
  },
) {
  if (!GIT_SHA_RE.test(input.current_base_branch_sha) || !GIT_SHA_RE.test(input.observed_merge_commit_sha)) {
    throw AppError.validation("current_base_branch_sha and observed_merge_commit_sha must be 40-char git SHAs");
  }
  const idemKey = input.idempotency_key?.trim() || `dom:${deliveryId}:${input.gate_id}`;

  return ctx.db.transaction(async (tx) => {
    // Idempotent replay: return existing single deployment without creating a duplicate!
    const [existingDeploy] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.organizationId, ctx.organizationId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.idempotencyKey, idemKey),
        ),
      );
    if (existingDeploy) {
      return {
        deployment: {
          id: existingDeploy.id,
          delivery_batch_id: existingDeploy.deliveryBatchId,
          gate_id: existingDeploy.gateId,
          trigger_source: existingDeploy.triggerSource,
          deploy_count: existingDeploy.deployCount,
          target_environment: existingDeploy.targetEnvironment,
          deployed_commit_sha: existingDeploy.deployedCommitSha,
          expected_artifact_digest: existingDeploy.expectedArtifactDigest,
          expected_release_id: existingDeploy.expectedReleaseId,
          status: existingDeploy.status,
        },
        replayed: true,
        secondary_deploy_triggered: false as const,
      };
    }

    const [gate] = await tx
      .select()
      .from(deploymentGates)
      .where(
        and(
          eq(deploymentGates.id, input.gate_id),
          eq(deploymentGates.deliveryBatchId, deliveryId),
          eq(deploymentGates.projectId, projectId),
          eq(deploymentGates.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!gate) throw AppError.notFound("pre-merge deployment gate not found");
    if (gate.deployTrigger !== "deploy_on_merge") {
      throw AppError.conflict("Gate is not a deploy_on_merge pre-merge gate");
    }
    if (gate.status !== "approved") {
      throw AppError.conflict(`STALE_OR_USED_GATE: gate ${gate.id} is '${gate.status}'`, {
        code: "STALE_OR_USED_GATE",
        status: gate.status,
      });
    }

    const [auth] = await tx
      .select()
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      );
    if (!auth || auth.status !== "active" || auth.version !== gate.authorizationVersion) {
      await tx
        .update(deploymentGates)
        .set({
          status: "invalidated",
          invalidationReason: "Authorization version changed or revoked",
          updatedAt: ctx.clock.nowIso(),
        })
        .where(eq(deploymentGates.id, gate.id));
      throw AppError.conflict("AUTHORIZATION_VERSION_CHANGED: pre-merge gate invalidated; re-authorize", {
        code: "AUTHORIZATION_VERSION_CHANGED",
      });
    }

    // Critical baseline drift check: if main moved after verification/approval, reject with 0 deployments!
    if (input.current_base_branch_sha !== gate.baseBranchSha) {
      await tx
        .update(deploymentGates)
        .set({
          status: "invalidated",
          invalidationReason: `Base branch moved from ${gate.baseBranchSha} to ${input.current_base_branch_sha}`,
          updatedAt: ctx.clock.nowIso(),
        })
        .where(eq(deploymentGates.id, gate.id));
      throw AppError.conflict(
        `BASE_BRANCH_MOVED_REVERIFY_REQUIRED: main moved from ${gate.baseBranchSha} to ${input.current_base_branch_sha}; re-integrate, re-verify, and re-approve before merging`,
        {
          code: "BASE_BRANCH_MOVED_REVERIFY_REQUIRED",
          approved_base_sha: gate.baseBranchSha,
          current_base_sha: input.current_base_branch_sha,
          deployments_triggered: 0,
        },
      );
    }

    const [delivery] = await tx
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
    if (!delivery) throw AppError.notFound("delivery batch not found");
    const ci = delivery.ciSummaryJson ? CiCheckSummaryV1Schema.safeParse(delivery.ciSummaryJson) : null;
    if (!ci?.success || ci.data.state !== "passing") {
      throw AppError.conflict("CI_NOT_PASSING: required CI checks must pass before deploy-on-merge", {
        code: "CI_NOT_PASSING",
      });
    }

    const now = ctx.clock.nowIso();
    await tx.update(deploymentGates).set({ status: "consumed", updatedAt: now }).where(eq(deploymentGates.id, gate.id));

    await tx
      .update(deliveryBatches)
      .set({ state: "merged", mergeCommitSha: input.observed_merge_commit_sha, updatedAt: now })
      .where(eq(deliveryBatches.id, deliveryId));

    const links = await tx
      .select({ requirementId: deliveryBatchRequirements.requirementId })
      .from(deliveryBatchRequirements)
      .where(eq(deliveryBatchRequirements.deliveryBatchId, deliveryId));
    const reqIds = links.map((l) => l.requirementId);
    if (reqIds.length) {
      await tx
        .update(projectRequirements)
        .set({ stage: "merged", deliveryRef: input.observed_merge_commit_sha, updatedAt: now })
        .where(inArray(projectRequirements.id, reqIds));
    }

    // Track previous healthy deployment so PR 18 can roll back safely if external probe fails.
    const [prevHealthy] = await tx
      .select({ id: liveDeployments.id })
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.targetEnvironment, gate.targetEnvironment),
          eq(liveDeployments.status, "healthy_verified"),
        ),
      )
      .orderBy(desc(liveDeployments.createdAt))
      .limit(1);

    const deployId = ctx.idGen.generate("dep");
    const releaseId = `rel_${input.observed_merge_commit_sha.slice(0, 12)}_${deployId.slice(-6)}`;
    const [deployed] = await tx
      .insert(liveDeployments)
      .values({
        id: deployId,
        organizationId: ctx.organizationId,
        projectId,
        deliveryBatchId: deliveryId,
        gateId: gate.id,
        triggerSource: "merge_pipeline",
        idempotencyKey: idemKey,
        deployCount: 1,
        targetEnvironment: gate.targetEnvironment,
        deployedCommitSha: input.observed_merge_commit_sha,
        expectedArtifactDigest: gate.artifactDigest,
        expectedReleaseId: releaseId,
        pipelineRunId: input.pipeline_run_id ?? null,
        status: "triggered",
        externalProbeJson: null,
        businessAcceptanceJson: null,
        previousHealthyDeploymentId: prevHealthy?.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.merge_pipeline.recorded",
        actorType: "system",
        actorId: "deploy_on_merge_gate",
        correlationId: deployId,
        projectId,
        payload: {
          deployment_id: deployId,
          gate_id: gate.id,
          delivery_id: deliveryId,
          deployed_commit_sha: input.observed_merge_commit_sha,
          expected_artifact_digest: gate.artifactDigest,
          deploy_count: 1,
          secondary_deploy_triggered: false,
        },
      }),
    );

    return {
      deployment: {
        id: deployed!.id,
        delivery_batch_id: deployed!.deliveryBatchId,
        gate_id: deployed!.gateId,
        trigger_source: deployed!.triggerSource,
        deploy_count: deployed!.deployCount,
        target_environment: deployed!.targetEnvironment,
        deployed_commit_sha: deployed!.deployedCommitSha,
        expected_artifact_digest: deployed!.expectedArtifactDigest,
        expected_release_id: deployed!.expectedReleaseId,
        status: deployed!.status,
      },
      replayed: false,
      secondary_deploy_triggered: false as const,
    };
  });
}

/**
 * Post-merge release gate for projects where merging to main does NOT auto-deploy
 * (`deploy_trigger === "post_merge_manual"`):
 * - Requires the delivery batch to already be merged with a confirmed `merge_commit_sha`.
 * - Strictly requires `merged_commit_sha === delivery.mergeCommitSha` so a pre-merge PR
 *   candidate SHA cannot be silently substituted for the actual merged commit.
 */
export async function approvePostMergeDeployGate(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: {
    merged_commit_sha: string;
    artifact_digest: string;
    target_environment?: string;
    decider_kind?: "user" | "decision_maker_agent";
    decider_agent_id?: string | null;
    requires_human_approval?: boolean;
    rationale?: string;
    revision?: number;
  },
) {
  if (!GIT_SHA_RE.test(input.merged_commit_sha)) {
    throw AppError.validation("merged_commit_sha must be a 40-char git SHA");
  }
  if (!SHA256_RE.test(input.artifact_digest)) {
    throw AppError.validation("artifact_digest must be a sha256:<64-hex> digest");
  }

  const [auth] = await ctx.db.db
    .select()
    .from(projectAuthorizations)
    .where(
      and(eq(projectAuthorizations.projectId, projectId), eq(projectAuthorizations.organizationId, ctx.organizationId)),
    );
  const scope = auth && auth.status === "active" ? ProjectAuthorizationScopeV1Schema.parse(auth.scope ?? {}) : null;
  if (!auth || !scope || scope.deploy_trigger !== "post_merge_manual") {
    throw AppError.conflict(
      `DEPLOY_TRIGGER_MISMATCH: post-merge gate requires active project deploy_trigger='post_merge_manual' (got '${scope?.deploy_trigger ?? "unconfigured"}')`,
      { code: "DEPLOY_TRIGGER_MISMATCH", deploy_trigger: scope?.deploy_trigger ?? "unconfigured" },
    );
  }
  const targetEnvironment = input.target_environment?.trim() || scope.target_environment;
  if (!targetEnvironment) {
    throw AppError.validation("target_environment must be configured in project authorization or request");
  }
  if (scope.target_environment && targetEnvironment !== scope.target_environment) {
    throw AppError.conflict(
      `ENVIRONMENT_OUT_OF_SCOPE: '${targetEnvironment}' does not match authorized target '${scope.target_environment}'`,
      { code: "ENVIRONMENT_OUT_OF_SCOPE" },
    );
  }

  const [delivery] = await ctx.db.db
    .select()
    .from(deliveryBatches)
    .where(
      and(
        eq(deliveryBatches.id, deliveryId),
        eq(deliveryBatches.projectId, projectId),
        eq(deliveryBatches.organizationId, ctx.organizationId),
      ),
    );
  if (!delivery) throw AppError.notFound("delivery batch not found");
  if ((delivery.state !== "merged" && delivery.state !== "released") || !delivery.mergeCommitSha) {
    throw AppError.conflict(
      `MERGE_REQUIRED_BEFORE_POST_MERGE_GATE: delivery ${deliveryId} must be merged with confirmed merge_commit_sha first`,
      { code: "MERGE_REQUIRED_BEFORE_POST_MERGE_GATE", state: delivery.state },
    );
  }
  if (input.merged_commit_sha !== delivery.mergeCommitSha) {
    throw AppError.conflict(
      `MERGED_COMMIT_MISMATCH: expected actual merged commit ${delivery.mergeCommitSha}, received ${input.merged_commit_sha}; verify the actual merged commit artifact before approving deployment`,
      {
        code: "MERGED_COMMIT_MISMATCH",
        actual_merge_commit_sha: delivery.mergeCommitSha,
        submitted_sha: input.merged_commit_sha,
      },
    );
  }

  const existingGates = await ctx.db.db
    .select({ id: deploymentGates.id })
    .from(deploymentGates)
    .where(
      and(eq(deploymentGates.deliveryBatchId, deliveryId), eq(deploymentGates.organizationId, ctx.organizationId)),
    );
  const subjectRevision = input.revision ?? existingGates.length + 1;

  const { decision } = await recordProjectDecision(ctx, projectId, {
    authorization_version: auth.version,
    decider_kind: input.decider_kind ?? "user",
    decider_agent_id: input.decider_agent_id ?? null,
    subject_kind: "release_gate",
    subject_id: `post_merge:${deliveryId}`,
    subject_revision: subjectRevision,
    outcome: "approved",
    rationale:
      input.rationale?.trim() ||
      `Approve post-merge deployment of merged commit ${input.merged_commit_sha.slice(0, 12)} to ${targetEnvironment}`,
    requires_human_approval: input.requires_human_approval,
  });

  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.nowIso();
    const id = ctx.idGen.generate("gate");
    const [inserted] = await tx
      .insert(deploymentGates)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId,
        deliveryBatchId: deliveryId,
        deployTrigger: "post_merge_manual",
        authorizationVersion: auth.version,
        decisionId: decision.id,
        baseBranchSha: delivery.mergeCommitSha!,
        candidateSha: delivery.mergeCommitSha!,
        artifactDigest: input.artifact_digest,
        targetEnvironment,
        status: "approved",
        invalidationReason: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.post_merge_gate.approved",
        actorType: decision.decider_kind === "user" ? "user" : "agent",
        actorId: decision.decider_kind === "user" ? decision.decider_user_id! : decision.decider_agent_id!,
        correlationId: id,
        projectId,
        payload: {
          gate_id: id,
          delivery_id: deliveryId,
          merged_commit_sha: delivery.mergeCommitSha,
          artifact_digest: input.artifact_digest,
          target_environment: targetEnvironment,
        },
      }),
    );

    return {
      gate: {
        id: inserted!.id,
        delivery_batch_id: deliveryId,
        deploy_trigger: inserted!.deployTrigger,
        authorization_version: inserted!.authorizationVersion,
        decision_id: inserted!.decisionId,
        merged_commit_sha: inserted!.candidateSha,
        artifact_digest: inserted!.artifactDigest,
        target_environment: inserted!.targetEnvironment,
        status: inserted!.status,
      },
      decision,
    };
  });
}

/**
 * Trigger exactly ONE deployment of an approved post-merge verified artifact.
 * Replays return the existing deployment record without triggering a second deploy.
 */
export async function triggerPostMergeDeploy(
  ctx: ServerContext,
  projectId: string,
  deliveryId: string,
  input: {
    gate_id: string;
    idempotency_key?: string;
    pipeline_run_id?: string;
  },
) {
  const idemKey = input.idempotency_key?.trim() || `pmd:${deliveryId}:${input.gate_id}`;

  return ctx.db.transaction(async (tx) => {
    const [existingDeploy] = await tx
      .select()
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.organizationId, ctx.organizationId),
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.idempotencyKey, idemKey),
        ),
      );
    if (existingDeploy) {
      return {
        deployment: {
          id: existingDeploy.id,
          delivery_batch_id: existingDeploy.deliveryBatchId,
          gate_id: existingDeploy.gateId,
          trigger_source: existingDeploy.triggerSource,
          deploy_count: existingDeploy.deployCount,
          target_environment: existingDeploy.targetEnvironment,
          deployed_commit_sha: existingDeploy.deployedCommitSha,
          expected_artifact_digest: existingDeploy.expectedArtifactDigest,
          expected_release_id: existingDeploy.expectedReleaseId,
          status: existingDeploy.status,
        },
        replayed: true,
      };
    }

    const [gate] = await tx
      .select()
      .from(deploymentGates)
      .where(
        and(
          eq(deploymentGates.id, input.gate_id),
          eq(deploymentGates.deliveryBatchId, deliveryId),
          eq(deploymentGates.projectId, projectId),
          eq(deploymentGates.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!gate) throw AppError.notFound("post-merge deployment gate not found");
    if (gate.deployTrigger !== "post_merge_manual") {
      throw AppError.conflict("Gate is not a post_merge_manual gate");
    }
    if (gate.status !== "approved") {
      throw AppError.conflict(`STALE_OR_USED_GATE: gate ${gate.id} is '${gate.status}'`, {
        code: "STALE_OR_USED_GATE",
        status: gate.status,
      });
    }

    const [auth] = await tx
      .select()
      .from(projectAuthorizations)
      .where(
        and(
          eq(projectAuthorizations.projectId, projectId),
          eq(projectAuthorizations.organizationId, ctx.organizationId),
        ),
      );
    if (!auth || auth.status !== "active" || auth.version !== gate.authorizationVersion) {
      await tx
        .update(deploymentGates)
        .set({
          status: "invalidated",
          invalidationReason: "Authorization version changed or revoked",
          updatedAt: ctx.clock.nowIso(),
        })
        .where(eq(deploymentGates.id, gate.id));
      throw AppError.conflict("AUTHORIZATION_VERSION_CHANGED: post-merge gate invalidated; re-authorize", {
        code: "AUTHORIZATION_VERSION_CHANGED",
      });
    }

    const [delivery] = await tx
      .select()
      .from(deliveryBatches)
      .where(and(eq(deliveryBatches.id, deliveryId), eq(deliveryBatches.organizationId, ctx.organizationId)));
    if (!delivery || !delivery.mergeCommitSha || delivery.mergeCommitSha !== gate.candidateSha) {
      throw AppError.conflict("MERGED_COMMIT_MISMATCH: delivery merged commit no longer matches approved gate");
    }

    const now = ctx.clock.nowIso();
    await tx.update(deploymentGates).set({ status: "consumed", updatedAt: now }).where(eq(deploymentGates.id, gate.id));

    const [prevHealthy] = await tx
      .select({ id: liveDeployments.id })
      .from(liveDeployments)
      .where(
        and(
          eq(liveDeployments.projectId, projectId),
          eq(liveDeployments.targetEnvironment, gate.targetEnvironment),
          eq(liveDeployments.status, "healthy_verified"),
        ),
      )
      .orderBy(desc(liveDeployments.createdAt))
      .limit(1);

    const deployId = ctx.idGen.generate("dep");
    const releaseId = `rel_${gate.candidateSha.slice(0, 12)}_${deployId.slice(-6)}`;
    const [deployed] = await tx
      .insert(liveDeployments)
      .values({
        id: deployId,
        organizationId: ctx.organizationId,
        projectId,
        deliveryBatchId: deliveryId,
        gateId: gate.id,
        triggerSource: "explicit_trigger",
        idempotencyKey: idemKey,
        deployCount: 1,
        targetEnvironment: gate.targetEnvironment,
        deployedCommitSha: gate.candidateSha,
        expectedArtifactDigest: gate.artifactDigest,
        expectedReleaseId: releaseId,
        pipelineRunId: input.pipeline_run_id ?? null,
        status: "triggered",
        externalProbeJson: null,
        businessAcceptanceJson: null,
        previousHealthyDeploymentId: prevHealthy?.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "deployment.explicit_trigger.recorded",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: deployId,
        projectId,
        payload: {
          deployment_id: deployId,
          gate_id: gate.id,
          delivery_id: deliveryId,
          deployed_commit_sha: gate.candidateSha,
          expected_artifact_digest: gate.artifactDigest,
          deploy_count: 1,
        },
      }),
    );

    return {
      deployment: {
        id: deployed!.id,
        delivery_batch_id: deployed!.deliveryBatchId,
        gate_id: deployed!.gateId,
        trigger_source: deployed!.triggerSource,
        deploy_count: deployed!.deployCount,
        target_environment: deployed!.targetEnvironment,
        deployed_commit_sha: deployed!.deployedCommitSha,
        expected_artifact_digest: deployed!.expectedArtifactDigest,
        expected_release_id: deployed!.expectedReleaseId,
        status: deployed!.status,
      },
      replayed: false,
    };
  });
}
