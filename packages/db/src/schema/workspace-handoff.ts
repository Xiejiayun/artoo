import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { jsonbObject, ts } from "./columns.js";
import { computers } from "./execution.js";
import { organizations, users } from "./identity.js";
import { projectRequirements } from "./ideas.js";
import { projects, tasks } from "./work.js";

export const projectWorkspaceSources = pgTable(
  "project_workspace_sources",
  {
    projectId: text("project_id")
      .primaryKey()
      .references(() => projects.id),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    sourceKind: text("source_kind").notNull(),
    workspaceSourceJson: jsonbObject("workspace_source_json"),
    updatedByUserId: text("updated_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check("project_workspace_sources_kind_chk", sql`${t.sourceKind} in ('git_remote','local_folder','vcs_plugin')`),
    index("project_workspace_sources_org_idx").on(t.organizationId, t.sourceKind),
  ],
);

export const versionHandoffs = pgTable(
  "version_handoffs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: text("task_id").references(() => tasks.id),
    requirementId: text("requirement_id").references(() => projectRequirements.id),
    runId: text("run_id"),
    computerId: text("computer_id").references(() => computers.id),
    baseVersionJson: jsonbObject("base_version_json"),
    sealedVersionJson: jsonbObject("sealed_version_json"),
    manifestDigest: text("manifest_digest").notNull(),
    filesCount: integer("files_count").notNull(),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull(),
    closureConfirmed: boolean("closure_confirmed").notNull(),
    sealedAt: ts("sealed_at").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("version_handoffs_project_idx").on(t.organizationId, t.projectId, t.createdAt, t.id)],
);
