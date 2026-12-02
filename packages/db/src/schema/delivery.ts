import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import { ts } from "./columns.js";
import { computers } from "./execution.js";
import { organizations, users } from "./identity.js";
import { projectRequirements } from "./ideas.js";
import { projects } from "./work.js";

export const deliveryBatches = pgTable(
  "delivery_batches",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    executorKind: text("executor_kind").notNull(),
    state: text("state").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull().default("main"),
    candidateSha: text("candidate_sha").notNull(),
    candidateManifestDigest: text("candidate_manifest_digest").notNull(),
    executorComputerId: text("executor_computer_id")
      .notNull()
      .references(() => computers.id),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    ciSummaryJson: jsonb("ci_summary_json"),
    mergeCommitSha: text("merge_commit_sha"),
    releaseTag: text("release_tag"),
    releaseUrl: text("release_url"),
    checksumsSha256: text("checksums_sha256"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("delivery_batches_kind_chk", sql`${t.executorKind} in ('git_pr','github_release','live_deploy')`),
    check(
      "delivery_batches_state_chk",
      sql`${t.state} in ('queued','pr_open','merged','released','withdrawn','failed')`,
    ),
    unique("delivery_batches_idempotency_uniq").on(t.organizationId, t.projectId, t.idempotencyKey),
    index("delivery_batches_project_idx").on(t.organizationId, t.projectId, t.createdAt, t.id),
  ],
);

export const deliveryBatchRequirements = pgTable(
  "delivery_batch_requirements",
  {
    deliveryBatchId: text("delivery_batch_id")
      .notNull()
      .references(() => deliveryBatches.id),
    requirementId: text("requirement_id")
      .notNull()
      .references(() => projectRequirements.id),
  },
  (t) => [primaryKey({ columns: [t.deliveryBatchId, t.requirementId] })],
);
