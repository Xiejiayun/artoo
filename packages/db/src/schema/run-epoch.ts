import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { ts } from "./columns.js";
import { agentInstances, computers, runs } from "./execution.js";
import { organizations } from "./identity.js";
import { projects, tasks } from "./work.js";

export const runEpochLeases = pgTable(
  "run_epoch_leases",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    computerId: text("computer_id")
      .notNull()
      .references(() => computers.id),
    agentInstanceId: text("agent_instance_id")
      .notNull()
      .references(() => agentInstances.id),
    epoch: integer("epoch").notNull(),
    status: text("status").notNull(),
    leaseExpiresAt: ts("lease_expires_at").notNull(),
    stopRequestedAt: ts("stop_requested_at"),
    processClosureConfirmed: boolean("process_closure_confirmed").notNull().default(false),
    closureConfirmedAt: ts("closure_confirmed_at"),
    lastHeartbeatAt: ts("last_heartbeat_at").notNull(),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    check(
      "run_epoch_leases_status_chk",
      sql`${t.status} in ('active','stop_requested','expired_uncertain','closed_confirmed','fenced')`,
    ),
    unique("run_epoch_leases_task_epoch_uniq").on(t.organizationId, t.taskId, t.epoch),
    unique("run_epoch_leases_run_uniq").on(t.runId),
    index("run_epoch_leases_task_idx").on(t.organizationId, t.taskId, t.epoch),
  ],
);
