import { randomUUID } from "node:crypto";
import {
  appendEvent,
  computers,
  devices,
  deviceTokens,
  skillRollouts,
  skillRolloutTargets as targets,
} from "@artoo/db";
import {
  SkillRuntimeSchema,
  type CreateSkillRollout,
  type SkillBundleV1,
  type SkillMachine,
  type SkillRollout,
  type SkillRuntime,
  type SkillTargetStatus,
} from "@artoo/domain";
import { skillInstallCommandSchema, type SkillInstallResult } from "@artoo/protocol";
import type { DrizzleDb } from "@artoo/storage";
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lte, ne, not, or, sql } from "drizzle-orm";
import { requireAdministrator } from "../auth/request-auth.js";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";
import type { NodeRegistry } from "../ws/node-registry.js";
import { isMemberSuspended } from "./member-status.js";

const queuedStatuses = ["queued", "installing"];
const lifetimeMs = 24 * 60 * 60_000;
const toIso = (value: string) => new Date(value).toISOString();

function hasPendingTargets(db: DrizzleDb) {
  return exists(
    db
      .select({ id: targets.rolloutId })
      .from(targets)
      .where(and(eq(targets.rolloutId, skillRollouts.id), inArray(targets.status, queuedStatuses))),
  );
}

async function discardCompletedBundle(tx: DrizzleDb, rolloutId: string) {
  await tx
    .update(skillRollouts)
    .set({ bundle: null })
    .where(and(eq(skillRollouts.id, rolloutId), not(hasPendingTargets(tx))));
}

async function machineSnapshot(ctx: ServerContext, registry: NodeRegistry, db: DrizzleDb) {
  const rows = await db
    .select({ computerId: computers.id, name: computers.displayName, status: computers.status, deviceId: devices.id })
    .from(computers)
    .leftJoin(
      devices,
      and(
        eq(devices.computerId, computers.id),
        eq(devices.organizationId, ctx.organizationId),
        eq(devices.trust, "active"),
        isNull(devices.revokedAt),
      ),
    )
    .where(and(eq(computers.organizationId, ctx.organizationId), isNull(computers.deletedAt)))
    .orderBy(asc(computers.displayName), asc(computers.id));
  return rows.map((row) => {
    const binding = registry.get(row.computerId);
    const channel = binding?.skillInstall;
    const state: SkillMachine["state"] =
      row.status === "disabled"
        ? "disabled"
        : !row.deviceId
          ? "not_paired"
          : !binding
            ? "offline"
            : !channel || channel.deviceId !== row.deviceId || channel.enabled === undefined
              ? "unsupported"
              : !channel.enabled
                ? "not_enabled"
                : "ready";
    return {
      computer_id: row.computerId,
      name: row.name,
      state,
      runtimes: channel?.runtimes() ?? [],
      deviceId: row.deviceId,
    };
  });
}

export async function listSkillMachines(ctx: ServerContext, registry: NodeRegistry): Promise<SkillMachine[]> {
  const rows = await machineSnapshot(ctx, registry, ctx.db.db);
  return rows.map(({ deviceId: _, ...machine }) => machine);
}

export async function startSkillRollout(
  ctx: ServerContext,
  registry: NodeRegistry,
  request: CreateSkillRollout,
  bundle: SkillBundleV1,
): Promise<string> {
  const now = ctx.clock.nowIso();
  const id = ctx.idGen.generate("skillrollout");
  await ctx.db.transaction(async (tx) => {
    await requireAdministrator(ctx, tx);
    const machines = await machineSnapshot(ctx, registry, tx);
    const selected = request.computer_ids.map((computerId) => {
      const machine = machines.find((entry) => entry.computer_id === computerId);
      if (!machine) throw AppError.notFound("Selected machine not found.");
      if (
        !machine.deviceId ||
        !(machine.state === "offline" || (machine.state === "ready" && machine.runtimes.includes(request.runtime)))
      ) {
        throw AppError.conflict("Machine availability changed. Refresh the targets and review your selection.");
      }
      return { rolloutId: id, computerId, deviceId: machine.deviceId, status: "queued", updatedAt: now };
    });
    await tx
      .update(skillRollouts)
      .set({ bundle: null })
      .where(
        and(
          eq(skillRollouts.organizationId, ctx.organizationId),
          isNotNull(skillRollouts.bundle),
          or(lte(skillRollouts.expiresAt, now), not(hasPendingTargets(tx))),
        ),
      );
    await tx.insert(skillRollouts).values({
      id,
      organizationId: ctx.organizationId,
      requestedBy: ctx.actorUserId,
      source: bundle.source,
      skillId: bundle.skill_id,
      revision: bundle.revision,
      sha256: request.sha256,
      bundle,
      runtime: request.runtime,
      createdAt: now,
      expiresAt: new Date(Date.parse(now) + lifetimeMs).toISOString(),
    });
    await tx.insert(targets).values(selected);
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "skill.rollout.requested",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: id,
        payload: {
          rollout_id: id,
          source: bundle.source,
          skill_id: bundle.skill_id,
          revision: bundle.revision,
          sha256: request.sha256,
          runtime: request.runtime,
          computer_ids: request.computer_ids,
        },
      }),
    );
  });
  for (const computerId of request.computer_ids) registry.get(computerId)?.skillInstall?.wake();
  return id;
}

export async function listSkillRollouts(ctx: ServerContext): Promise<SkillRollout[]> {
  const recent = ctx.db.db
    .select({ id: skillRollouts.id })
    .from(skillRollouts)
    .where(eq(skillRollouts.organizationId, ctx.organizationId))
    .orderBy(desc(skillRollouts.createdAt), desc(skillRollouts.id))
    .limit(50);
  const rows = await ctx.db.db
    .select({
      id: skillRollouts.id,
      source: skillRollouts.source,
      skill_id: skillRollouts.skillId,
      revision: skillRollouts.revision,
      sha256: skillRollouts.sha256,
      runtime: skillRollouts.runtime,
      requested_by: skillRollouts.requestedBy,
      created_at: skillRollouts.createdAt,
      expires_at: skillRollouts.expiresAt,
    })
    .from(skillRollouts)
    .where(
      and(
        eq(skillRollouts.organizationId, ctx.organizationId),
        or(
          inArray(skillRollouts.id, recent),
          and(gt(skillRollouts.expiresAt, ctx.clock.nowIso()), hasPendingTargets(ctx.db.db)),
        ),
      ),
    )
    .orderBy(desc(skillRollouts.createdAt), desc(skillRollouts.id));
  if (!rows.length) return [];
  const details = await ctx.db.db
    .select({
      rolloutId: targets.rolloutId,
      computer_id: targets.computerId,
      name: computers.displayName,
      status: targets.status,
      updated_at: targets.updatedAt,
    })
    .from(targets)
    .innerJoin(computers, eq(computers.id, targets.computerId))
    .where(
      and(
        eq(computers.organizationId, ctx.organizationId),
        inArray(
          targets.rolloutId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(computers.displayName), asc(targets.computerId));
  const now = ctx.clock.now().getTime();
  return rows.map((row) => ({
    ...row,
    runtime: SkillRuntimeSchema.parse(row.runtime),
    created_at: toIso(row.created_at),
    expires_at: toIso(row.expires_at),
    targets: details
      .filter((target) => target.rolloutId === row.id)
      .map(({ rolloutId, ...item }) => ({
        ...item,
        updated_at: toIso(item.updated_at),
        status:
          queuedStatuses.includes(item.status) && Date.parse(row.expires_at) <= now
            ? item.status === "queued"
              ? "expired"
              : "unconfirmed"
            : (item.status as SkillTargetStatus),
      })),
  }));
}

export async function cancelQueuedSkillInstalls(ctx: ServerContext, id: string): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    await requireAdministrator(ctx, tx);
    const [row] = await tx
      .select({ id: skillRollouts.id })
      .from(skillRollouts)
      .where(
        and(
          eq(skillRollouts.organizationId, ctx.organizationId),
          eq(skillRollouts.id, id),
          gt(skillRollouts.expiresAt, ctx.clock.nowIso()),
        ),
      );
    if (!row) throw AppError.notFound("Active rollout not found.");
    const cancelled = await tx
      .update(targets)
      .set({ status: "cancelled", updatedAt: ctx.clock.nowIso() })
      .where(and(eq(targets.rolloutId, id), eq(targets.status, "queued")))
      .returning({ computerId: targets.computerId });
    if (!cancelled.length)
      throw AppError.conflict("There are no remaining queued installs. In-flight installs cannot be recalled.");
    await discardCompletedBundle(tx, id);
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "skill.rollout.cancelled",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: id,
        payload: { rollout_id: id, computer_ids: cancelled.map((row) => row.computerId) },
      }),
    );
    return cancelled.length;
  });
}

export interface SkillNodeIdentity {
  computerId: string;
  deviceId: string;
  tokenLookup: string;
}

async function activePair(ctx: ServerContext, tx: DrizzleDb, node: SkillNodeIdentity) {
  const [pair] = await tx
    .select({ owner: devices.enrolledByUserId })
    .from(devices)
    .innerJoin(computers, eq(devices.computerId, computers.id))
    .innerJoin(deviceTokens, eq(deviceTokens.deviceId, devices.id))
    .where(
      and(
        eq(devices.id, node.deviceId),
        eq(devices.organizationId, ctx.organizationId),
        eq(devices.trust, "active"),
        isNull(devices.revokedAt),
        eq(computers.id, node.computerId),
        eq(computers.organizationId, ctx.organizationId),
        isNull(computers.deletedAt),
        ne(computers.status, "disabled"),
        eq(deviceTokens.organizationId, ctx.organizationId),
        eq(deviceTokens.tokenLookup, node.tokenLookup),
        eq(deviceTokens.kind, "node"),
        eq(deviceTokens.status, "active"),
        isNull(deviceTokens.revokedAt),
        or(isNull(deviceTokens.expiresAt), gt(deviceTokens.expiresAt, ctx.clock.nowIso())),
      ),
    )
    .for("share");
  return pair && !(await isMemberSuspended(ctx, pair.owner, tx));
}

async function auditResult(
  ctx: ServerContext,
  tx: DrizzleDb,
  rolloutId: string,
  computerId: string,
  status: SkillTargetStatus,
) {
  await discardCompletedBundle(tx, rolloutId);
  await appendEvent(
    tx,
    buildEvent(ctx, {
      type: "skill.rollout.result",
      actorType: "system",
      actorId: "skill_dispatch",
      correlationId: rolloutId,
      payload: { rollout_id: rolloutId, computer_id: computerId, status },
    }),
  );
}

export async function takeSkillInstall(
  ctx: ServerContext,
  node: SkillNodeIdentity,
  enabled: boolean,
  runtimes: SkillRuntime[],
  current: () => boolean,
) {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.nowIso();
    const [next] = await tx
      .select({ job: skillRollouts, target: targets })
      .from(targets)
      .innerJoin(skillRollouts, eq(skillRollouts.id, targets.rolloutId))
      .where(
        and(
          eq(skillRollouts.organizationId, ctx.organizationId),
          eq(targets.computerId, node.computerId),
          eq(targets.deviceId, node.deviceId),
          gt(skillRollouts.expiresAt, now),
          inArray(targets.status, queuedStatuses),
        ),
      )
      .orderBy(asc(skillRollouts.createdAt), asc(targets.rolloutId))
      .limit(1)
      .for("update", { of: targets });
    if (!next || !current()) return null;
    const { job, target } = next;
    const runtime = SkillRuntimeSchema.parse(job.runtime);
    const targetKey = and(eq(targets.rolloutId, job.id), eq(targets.computerId, node.computerId));
    let stopped: SkillTargetStatus | undefined;
    try {
      await requireAdministrator({ ...ctx, actorUserId: job.requestedBy }, tx);
      if (!(await activePair(ctx, tx, node))) stopped = "not_authorized";
      else if (!enabled) stopped = "not_enabled";
      else if (!runtimes.includes(runtime)) stopped = "runtime_unavailable";
      else if (target.attempts >= 3) stopped = "unconfirmed";
    } catch (error) {
      if (!(error instanceof AppError && error.httpStatus === 403)) throw error;
      stopped = "not_authorized";
    }
    if (!current()) return null;
    if (stopped) {
      await tx.update(targets).set({ status: stopped, updatedAt: now }).where(targetKey);
      await auditResult(ctx, tx, job.id, node.computerId, stopped);
      return "next" as const;
    }
    const requestId = randomUUID();
    const command = skillInstallCommandSchema.parse({
      kind: "command",
      type: "skill.install.v1",
      id: requestId,
      idempotency_key: `${job.id}:${node.computerId}`,
      deadline_at: new Date(Math.min(Date.parse(job.expiresAt), Date.parse(now) + 30_000)).toISOString(),
      payload: {
        version: 1,
        node_id: node.computerId,
        rollout_id: job.id,
        request_id: requestId,
        runtime,
        sha256: job.sha256,
        bundle: job.bundle,
      },
    });
    await tx
      .update(targets)
      .set({ requestId, status: "installing", attempts: sql`${targets.attempts} + 1`, updatedAt: now })
      .where(targetKey);
    return command;
  });
}

export async function recordSkillReceipt(
  ctx: ServerContext,
  node: SkillNodeIdentity,
  receipt: SkillInstallResult,
  current: () => boolean,
): Promise<void> {
  if (receipt.node_id !== node.computerId) return;
  await ctx.db.transaction(async (tx) => {
    if (!current() || !(await activePair(ctx, tx, node)) || !current()) return;
    const matching = tx
      .select({ id: skillRollouts.id })
      .from(skillRollouts)
      .where(
        and(
          eq(skillRollouts.organizationId, ctx.organizationId),
          eq(skillRollouts.id, receipt.rollout_id),
          eq(skillRollouts.runtime, receipt.runtime),
          eq(skillRollouts.sha256, receipt.sha256),
        ),
      );
    const rows = await tx
      .update(targets)
      .set({ status: receipt.outcome, updatedAt: ctx.clock.nowIso() })
      .where(
        and(
          inArray(targets.rolloutId, matching),
          eq(targets.computerId, node.computerId),
          eq(targets.deviceId, node.deviceId),
          eq(targets.status, "installing"),
          eq(targets.requestId, receipt.request_id),
        ),
      )
      .returning({ id: targets.rolloutId });
    if (rows.length) await auditResult(ctx, tx, receipt.rollout_id, node.computerId, receipt.outcome);
  });
}
