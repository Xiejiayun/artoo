import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { devices } from "../schema.js";
import { ts } from "./columns.js";
import { computers } from "./execution.js";
import { organizations, users } from "./identity.js";

export const skillRollouts = pgTable(
  "skill_rollouts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    source: text("source").notNull(),
    skillId: text("skill_id").notNull(),
    revision: text("revision").notNull(),
    sha256: text("sha256").notNull(),
    runtime: text("runtime").notNull(),
    bundle: jsonb("bundle"),
    createdAt: ts("created_at").notNull(),
    expiresAt: ts("expires_at").notNull(),
  },
  (table) => [
    index("skill_rollouts_org_idx").on(table.organizationId, table.createdAt.desc(), table.id.desc()),
    check("skill_rollouts_runtime_chk", sql`${table.runtime} in ('codex', 'claude-code')`),
    check(
      "skill_rollouts_bundle_chk",
      sql`(${table.bundle} is null or (${table.bundle} -> 'version' = '1'::jsonb) is true) and ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

export const skillRolloutTargets = pgTable(
  "skill_rollout_targets",
  {
    rolloutId: text("rollout_id")
      .notNull()
      .references(() => skillRollouts.id),
    computerId: text("computer_id")
      .notNull()
      .references(() => computers.id),
    deviceId: text("device_id")
      .notNull()
      .references(() => devices.id),
    status: text("status").notNull(),
    requestId: text("request_id"),
    attempts: integer("attempts").notNull().default(0),
    updatedAt: ts("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.rolloutId, table.computerId] }),
    index("skill_rollout_targets_pending_idx").on(table.computerId, table.status, table.updatedAt),
    check(
      "skill_rollout_targets_status_chk",
      sql`${table.status} in ('queued','installing','installed','unchanged','conflict','not_enabled','runtime_unavailable','invalid_bundle','write_failed','cancelled','not_authorized','unconfirmed')`,
    ),
  ],
);
