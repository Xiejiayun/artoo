import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { jsonbObject, ts } from "./columns.js";
import { computers } from "./execution.js";
import { organizations } from "./identity.js";
import { projectRequirements } from "./ideas.js";
import { projects } from "./work.js";

export const requirementVerifications = pgTable(
  "requirement_verifications",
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
    versionRefJson: jsonbObject("version_ref_json"),
    manifestDigest: text("manifest_digest").notNull(),
    profileId: text("profile_id").notNull(),
    state: text("state").notNull(),
    passedCount: integer("passed_count").notNull(),
    totalCount: integer("total_count").notNull(),
    repairAttempt: integer("repair_attempt").notNull().default(0),
    failingLogExcerpt: text("failing_log_excerpt"),
    recordedByComputerId: text("recorded_by_computer_id").references(() => computers.id),
    verifiedAt: ts("verified_at").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    check("requirement_verifications_state_chk", sql`${t.state} in ('pending','passed','failed')`),
    index("requirement_verifications_req_idx").on(t.organizationId, t.requirementId, t.createdAt, t.id),
  ],
);
