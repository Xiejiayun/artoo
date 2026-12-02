import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, unique } from "drizzle-orm/pg-core";
import { ts } from "./columns.js";
import { deliveryBatches } from "./delivery.js";
import { organizations } from "./identity.js";
import { projectDecisions } from "./project-governance.js";
import { projects } from "./work.js";

export const deploymentGates = pgTable(
  "deployment_gates",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    deliveryBatchId: text("delivery_batch_id")
      .notNull()
      .references(() => deliveryBatches.id),
    deployTrigger: text("deploy_trigger").notNull(),
    authorizationVersion: integer("authorization_version").notNull(),
    decisionId: text("decision_id")
      .notNull()
      .references(() => projectDecisions.id),
    baseBranchSha: text("base_branch_sha").notNull(),
    candidateSha: text("candidate_sha").notNull(),
    artifactDigest: text("artifact_digest").notNull(),
    targetEnvironment: text("target_environment").notNull(),
    status: text("status").notNull(),
    invalidationReason: text("invalidation_reason"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("deployment_gates_trigger_chk", sql`${t.deployTrigger} in ('deploy_on_merge','post_merge_manual')`),
    check("deployment_gates_status_chk", sql`${t.status} in ('approved','consumed','invalidated')`),
    index("deployment_gates_delivery_idx").on(t.organizationId, t.deliveryBatchId, t.createdAt),
  ],
);

export const liveDeployments = pgTable(
  "live_deployments",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    deliveryBatchId: text("delivery_batch_id")
      .notNull()
      .references(() => deliveryBatches.id),
    gateId: text("gate_id")
      .notNull()
      .references(() => deploymentGates.id),
    triggerSource: text("trigger_source").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    deployCount: integer("deploy_count").notNull().default(1),
    targetEnvironment: text("target_environment").notNull(),
    deployedCommitSha: text("deployed_commit_sha").notNull(),
    expectedArtifactDigest: text("expected_artifact_digest").notNull(),
    expectedReleaseId: text("expected_release_id").notNull(),
    pipelineRunId: text("pipeline_run_id"),
    status: text("status").notNull(),
    externalProbeJson: jsonb("external_probe_json"),
    businessAcceptanceJson: jsonb("business_acceptance_json"),
    previousHealthyDeploymentId: text("previous_healthy_deployment_id"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check(
      "live_deployments_trigger_source_chk",
      sql`${t.triggerSource} in ('merge_pipeline','explicit_trigger','rollback')`,
    ),
    check(
      "live_deployments_status_chk",
      sql`${t.status} in ('triggered','healthy_verified','version_mismatch','version_unproven','failed','rolled_back')`,
    ),
    unique("live_deployments_idempotency_uniq").on(t.organizationId, t.projectId, t.idempotencyKey),
    index("live_deployments_project_idx").on(t.organizationId, t.projectId, t.createdAt, t.id),
  ],
);
