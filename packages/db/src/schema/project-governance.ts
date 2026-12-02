import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { jsonbObject, ts } from "./columns.js";
import { agents, organizations, users } from "./identity.js";
import { projects } from "./work.js";

export const projectAuthorizations = pgTable(
  "project_authorizations",
  {
    projectId: text("project_id")
      .primaryKey()
      .references(() => projects.id),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    version: integer("version").notNull(),
    mode: text("mode").notNull(),
    status: text("status").notNull(),
    decisionMakerAgentId: text("decision_maker_agent_id").references(() => agents.id),
    authorizedByUserId: text("authorized_by_user_id")
      .notNull()
      .references(() => users.id),
    scope: jsonbObject("scope"),
    revokedAt: ts("revoked_at"),
    revokedByUserId: text("revoked_by_user_id").references(() => users.id),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("project_authorizations_mode_chk", sql`${t.mode} in ('key_checkpoints','delegated_team')`),
    check("project_authorizations_status_chk", sql`${t.status} in ('active','revoked')`),
    index("project_authorizations_org_idx").on(t.organizationId, t.status),
  ],
);

export const projectDecisions = pgTable(
  "project_decisions",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    authorizationVersion: integer("authorization_version").notNull(),
    authorizedByUserId: text("authorized_by_user_id")
      .notNull()
      .references(() => users.id),
    deciderKind: text("decider_kind").notNull(),
    deciderUserId: text("decider_user_id").references(() => users.id),
    deciderAgentId: text("decider_agent_id").references(() => agents.id),
    subjectKind: text("subject_kind").notNull(),
    subjectId: text("subject_id").notNull(),
    subjectRevision: integer("subject_revision").notNull(),
    outcome: text("outcome").notNull(),
    rationale: text("rationale").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    unique("project_decisions_subject_uniq").on(
      t.organizationId,
      t.projectId,
      t.subjectKind,
      t.subjectId,
      t.subjectRevision,
    ),
    index("project_decisions_project_idx").on(t.organizationId, t.projectId, t.createdAt, t.id),
  ],
);
