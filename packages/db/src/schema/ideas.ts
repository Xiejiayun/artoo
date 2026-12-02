import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { jsonbArray, ts } from "./columns.js";
import { agents, organizations, users } from "./identity.js";
import { projectDecisions } from "./project-governance.js";
import { projects, tasks } from "./work.js";

export const projectIdeas = pgTable(
  "project_ideas",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    status: text("status").notNull(),
    discussionMode: text("discussion_mode").notNull(),
    currentRound: integer("current_round").notNull().default(1),
    maxRounds: integer("max_rounds").notNull().default(5),
    proposalSummary: text("proposal_summary"),
    splitDraftJson: jsonbArray("split_draft_json"),
    revision: integer("revision").notNull().default(1),
    sourceTaskId: text("source_task_id").references(() => tasks.id),
    sourceRequirementId: text("source_requirement_id"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("project_ideas_status_chk", sql`${t.status} in ('discussing','paused','ready_to_split','materialized')`),
    check("project_ideas_mode_chk", sql`${t.discussionMode} in ('auto','step')`),
    index("project_ideas_project_idx").on(t.organizationId, t.projectId, t.updatedAt, t.id),
  ],
);

export const ideaMessages = pgTable(
  "idea_messages",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    ideaId: text("idea_id")
      .notNull()
      .references(() => projectIdeas.id),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    round: integer("round").notNull(),
    body: text("body").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    check("idea_messages_actor_type_chk", sql`${t.actorType} in ('user','agent','system')`),
    index("idea_messages_idea_idx").on(t.organizationId, t.ideaId, t.createdAt, t.id),
  ],
);

export const ideaDisagreements = pgTable(
  "idea_disagreements",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    ideaId: text("idea_id")
      .notNull()
      .references(() => projectIdeas.id),
    ideaRevision: integer("idea_revision").notNull(),
    question: text("question").notNull(),
    positionsSummary: text("positions_summary").notNull().default(""),
    optionsJson: jsonbArray("options_json"),
    status: text("status").notNull(),
    resolutionText: text("resolution_text"),
    resolutionDecisionId: text("resolution_decision_id").references(() => projectDecisions.id),
    resolvedByUserId: text("resolved_by_user_id").references(() => users.id),
    resolvedByAgentId: text("resolved_by_agent_id").references(() => agents.id),
    resolvedAt: ts("resolved_at"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    check("idea_disagreements_status_chk", sql`${t.status} in ('open','resolved')`),
    index("idea_disagreements_idea_idx").on(t.organizationId, t.ideaId, t.status, t.createdAt),
  ],
);

export const projectRequirements = pgTable(
  "project_requirements",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    sourceIdeaId: text("source_idea_id").references(() => projectIdeas.id),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    acceptanceCriteria: jsonbArray("acceptance_criteria"),
    priority: text("priority").notNull().default("p2"),
    ownerRole: text("owner_role").notNull().default("coding"),
    stage: text("stage").notNull().default("planned"),
    latestVerificationId: text("latest_verification_id"),
    deliveryRef: text("delivery_ref"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("project_requirements_priority_chk", sql`${t.priority} in ('p0','p1','p2','p3')`),
    check(
      "project_requirements_stage_chk",
      sql`${t.stage} in ('planned','dev','review','ready_to_ship','pr_open','merged','released')`,
    ),
    unique("project_requirements_code_uniq").on(t.organizationId, t.projectId, t.code),
    index("project_requirements_project_idx").on(t.organizationId, t.projectId, t.createdAt, t.id),
  ],
);
