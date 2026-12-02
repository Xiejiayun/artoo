import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { jsonbArray, jsonbObject, ts } from "./columns.js";
import { agents, organizations } from "./identity.js";
import { projectIdeas, projectRequirements } from "./ideas.js";
import { requirementVerifications } from "./requirement-verification.js";
import { projects, tasks } from "./work.js";

export const requirementIndependentReviews = pgTable(
  "requirement_independent_reviews",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    requirementId: text("requirement_id")
      .notNull()
      .references(() => projectRequirements.id),
    verificationId: text("verification_id")
      .notNull()
      .references(() => requirementVerifications.id),
    versionRefJson: jsonbObject("version_ref_json"),
    manifestDigest: text("manifest_digest").notNull(),
    authorAgentId: text("author_agent_id")
      .notNull()
      .references(() => agents.id),
    reviewerAgentId: text("reviewer_agent_id")
      .notNull()
      .references(() => agents.id),
    outcome: text("outcome").notNull(),
    findingsSummary: text("findings_summary").notNull(),
    criteriaCoverageJson: jsonbArray("criteria_coverage_json"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    check("requirement_independent_reviews_outcome_chk", sql`${t.outcome} in ('approved','changes_requested')`),
    check("requirement_independent_reviews_distinct_chk", sql`${t.authorAgentId} <> ${t.reviewerAgentId}`),
    index("requirement_independent_reviews_req_idx").on(t.organizationId, t.requirementId, t.createdAt),
  ],
);

export const requirementRepairAttempts = pgTable(
  "requirement_repair_attempts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    requirementId: text("requirement_id")
      .notNull()
      .references(() => projectRequirements.id),
    attemptNumber: integer("attempt_number").notNull(),
    sourceVerificationId: text("source_verification_id").references(() => requirementVerifications.id),
    triggerReason: text("trigger_reason").notNull(),
    status: text("status").notNull(),
    repairTaskId: text("repair_task_id").references(() => tasks.id),
    escalatedIdeaId: text("escalated_idea_id").references(() => projectIdeas.id),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    check("requirement_repair_attempts_status_chk", sql`${t.status} in ('queued','repaired','exhausted_escalated')`),
    unique("requirement_repair_attempts_uniq").on(t.organizationId, t.requirementId, t.attemptNumber),
    index("requirement_repair_attempts_req_idx").on(t.organizationId, t.requirementId, t.attemptNumber),
  ],
);
