import { appendEvent, runEpochLeases, runs, tasks } from "@artoo/db";
import { and, desc, eq } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import { assignTask } from "./lifecycle-service.js";

export interface RunEpochLeaseView {
  id: string;
  organization_id: string;
  project_id: string;
  task_id: string;
  run_id: string;
  computer_id: string;
  agent_instance_id: string;
  epoch: number;
  status: "active" | "stop_requested" | "expired_uncertain" | "closed_confirmed" | "fenced";
  lease_expires_at: string;
  stop_requested_at: string | null;
  process_closure_confirmed: boolean;
  closure_confirmed_at: string | null;
  last_heartbeat_at: string;
  created_at: string;
  updated_at: string;
}

function mapLease(row: typeof runEpochLeases.$inferSelect): RunEpochLeaseView {
  return {
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    run_id: row.runId,
    computer_id: row.computerId,
    agent_instance_id: row.agentInstanceId,
    epoch: row.epoch,
    status: row.status as RunEpochLeaseView["status"],
    lease_expires_at: row.leaseExpiresAt,
    stop_requested_at: row.stopRequestedAt,
    process_closure_confirmed: row.processClosureConfirmed,
    closure_confirmed_at: row.closureConfirmedAt,
    last_heartbeat_at: row.lastHeartbeatAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export async function issueRunEpochLease(
  ctx: ServerContext,
  input: { runId: string; ttlMs?: number },
): Promise<RunEpochLeaseView> {
  const ttlMs = Math.max(5_000, Math.min(300_000, input.ttlMs ?? 30_000));
  return ctx.db.transaction(async (tx) => {
    const [run] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.id, input.runId), eq(runs.organizationId, ctx.organizationId)));
    if (!run) throw AppError.notFound("run not found");

    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, run.taskId), eq(tasks.organizationId, ctx.organizationId)))
      .for("update");
    if (!task) throw AppError.notFound("task not found");

    const priorLeases = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.taskId, task.id), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .orderBy(desc(runEpochLeases.epoch));

    const uncertain = priorLeases.find((l) => !l.processClosureConfirmed);
    if (uncertain) {
      throw AppError.conflict(
        `UNCERTAIN_PROCESS_CLOSURE: epoch ${uncertain.epoch} (run ${uncertain.runId}, status ${uncertain.status}) has unconfirmed process closure; failover is fenced`,
        { code: "UNCERTAIN_PROCESS_CLOSURE", blocking_epoch: uncertain.epoch, blocking_run_id: uncertain.runId },
      );
    }

    const nextEpoch = (priorLeases[0]?.epoch ?? 0) + 1;
    const nowMs = Date.parse(ctx.clock.nowIso());
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + ttlMs).toISOString();

    const [inserted] = await tx
      .insert(runEpochLeases)
      .values({
        id: ctx.idGen.generate("rel"),
        organizationId: ctx.organizationId,
        projectId: task.projectId,
        taskId: task.id,
        runId: run.id,
        computerId: run.computerId,
        agentInstanceId: run.agentInstanceId,
        epoch: nextEpoch,
        status: "active",
        leaseExpiresAt: expiresIso,
        stopRequestedAt: null,
        processClosureConfirmed: false,
        closureConfirmedAt: null,
        lastHeartbeatAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning();

    return mapLease(inserted!);
  });
}

export async function heartbeatRunEpoch(
  ctx: ServerContext,
  input: { runId: string; epoch: number; extendTtlMs?: number },
): Promise<RunEpochLeaseView> {
  const ttlMs = Math.max(5_000, Math.min(300_000, input.extendTtlMs ?? 30_000));
  return ctx.db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.runId, input.runId), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .for("update");
    if (!lease) throw AppError.notFound("epoch lease not found for run");

    const latestForTask = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.taskId, lease.taskId), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .orderBy(desc(runEpochLeases.epoch))
      .limit(1);

    const latestEpoch = latestForTask[0]?.epoch ?? lease.epoch;
    if (
      lease.epoch !== input.epoch ||
      lease.epoch < latestEpoch ||
      lease.status === "fenced" ||
      lease.status === "closed_confirmed" ||
      lease.status === "expired_uncertain"
    ) {
      throw AppError.conflict(
        `STALE_EPOCH_FENCED: epoch ${input.epoch} is fenced or expired (current task epoch=${latestEpoch}, lease status=${lease.status})`,
        { code: "STALE_EPOCH_FENCED", submitted_epoch: input.epoch, latest_epoch: latestEpoch, status: lease.status },
      );
    }

    const nowMs = Date.parse(ctx.clock.nowIso());
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + ttlMs).toISOString();
    const [updated] = await tx
      .update(runEpochLeases)
      .set({ lastHeartbeatAt: nowIso, leaseExpiresAt: expiresIso, updatedAt: nowIso })
      .where(eq(runEpochLeases.id, lease.id))
      .returning();
    return mapLease(updated!);
  });
}

export async function markLeaseExpiredUncertain(
  ctx: ServerContext,
  input: { runId: string },
): Promise<RunEpochLeaseView> {
  return ctx.db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.runId, input.runId), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .for("update");
    if (!lease) throw AppError.notFound("epoch lease not found");
    if (lease.processClosureConfirmed) return mapLease(lease);
    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(runEpochLeases)
      .set({ status: "expired_uncertain", updatedAt: now })
      .where(eq(runEpochLeases.id, lease.id))
      .returning();
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "run.lease.expired_uncertain",
        actorType: "system",
        actorId: "recovery_guard",
        correlationId: lease.runId,
        projectId: lease.projectId,
        taskId: lease.taskId,
        runId: lease.runId,
        payload: {
          epoch: lease.epoch,
          process_closure_confirmed: false,
          slot_retained: true,
        },
      }),
    );
    return mapLease(updated!);
  });
}

export async function requestEmergencyStop(ctx: ServerContext, runId: string): Promise<RunEpochLeaseView> {
  return ctx.db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.runId, runId), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .for("update");
    if (!lease) throw AppError.notFound("epoch lease not found");
    const now = ctx.clock.nowIso();
    if (lease.processClosureConfirmed) return mapLease(lease);
    const [updated] = await tx
      .update(runEpochLeases)
      .set({ status: "stop_requested", stopRequestedAt: lease.stopRequestedAt ?? now, updatedAt: now })
      .where(eq(runEpochLeases.id, lease.id))
      .returning();
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "run.stop.requested",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: runId,
        projectId: lease.projectId,
        taskId: lease.taskId,
        runId,
        payload: { epoch: lease.epoch, slot_retained_until_closure: true },
      }),
    );
    return mapLease(updated!);
  });
}

export async function confirmProcessClosureAndRelease(
  ctx: ServerContext,
  input: { runId: string; epoch: number; process_tree_gone: boolean; remaining_pids: number },
): Promise<RunEpochLeaseView> {
  if (!input.process_tree_gone || input.remaining_pids !== 0) {
    throw AppError.conflict(
      "UNCONFIRMED_PROCESS_CLOSURE: cannot release slot while descendant processes remain or closure is unconfirmed",
      { code: "UNCONFIRMED_PROCESS_CLOSURE", remaining_pids: input.remaining_pids },
    );
  }
  return ctx.db.transaction(async (tx) => {
    const [lease] = await tx
      .select()
      .from(runEpochLeases)
      .where(and(eq(runEpochLeases.runId, input.runId), eq(runEpochLeases.organizationId, ctx.organizationId)))
      .for("update");
    if (!lease) throw AppError.notFound("epoch lease not found");
    if (lease.epoch !== input.epoch) {
      throw AppError.conflict(`STALE_EPOCH_FENCED: expected epoch ${lease.epoch}, got ${input.epoch}`, {
        code: "STALE_EPOCH_FENCED",
      });
    }
    const now = ctx.clock.nowIso();
    const [updated] = await tx
      .update(runEpochLeases)
      .set({
        status: "closed_confirmed",
        processClosureConfirmed: true,
        closureConfirmedAt: now,
        updatedAt: now,
      })
      .where(eq(runEpochLeases.id, lease.id))
      .returning();

    // Now that physical process tree is confirmed 0 remaining PIDs, finalize run and release task back to ready.
    const nextRunStatus = lease.status === "stop_requested" ? "cancelled" : "failed";
    await tx.update(runs).set({ status: nextRunStatus, endedAt: now }).where(eq(runs.id, input.runId));
    await tx
      .update(tasks)
      .set({ status: "ready", updatedAt: now })
      .where(and(eq(tasks.id, lease.taskId), eq(tasks.organizationId, ctx.organizationId)));

    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "run.closure.confirmed",
        actorType: "system",
        actorId: "node_process_owner",
        correlationId: input.runId,
        projectId: lease.projectId,
        taskId: lease.taskId,
        runId: input.runId,
        payload: { epoch: lease.epoch, remaining_pids: 0, final_run_status: nextRunStatus },
      }),
    );
    return mapLease(updated!);
  });
}

export async function failoverTaskToInstance(
  ctx: ServerContext,
  input: { taskId: string; targetAgentInstanceId: string },
): Promise<{ run_id: string; lease: RunEpochLeaseView }> {
  // Check prior lease closure BEFORE assigning a replacement run!
  const priorLeases = await ctx.db.db
    .select()
    .from(runEpochLeases)
    .where(and(eq(runEpochLeases.taskId, input.taskId), eq(runEpochLeases.organizationId, ctx.organizationId)))
    .orderBy(desc(runEpochLeases.epoch));

  const unclosed = priorLeases.find((l) => !l.processClosureConfirmed);
  if (unclosed) {
    throw AppError.conflict(
      `UNCERTAIN_PROCESS_CLOSURE: cannot fail over task ${input.taskId} while epoch ${unclosed.epoch} has unconfirmed process closure`,
      { code: "UNCERTAIN_PROCESS_CLOSURE", blocking_epoch: unclosed.epoch, blocking_run_id: unclosed.runId },
    );
  }

  const assigned = await assignTask(ctx, input.taskId, {
    mode: "manual",
    agent_instance_id: input.targetAgentInstanceId,
  });
  const lease = await issueRunEpochLease(ctx, { runId: assigned.run.id });
  return { run_id: assigned.run.id, lease };
}
