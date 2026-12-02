import { appendEvent, projects, projectWorkspaceSources, versionHandoffs } from "@artoo/db";
import {
  isSupportedWorkspaceSourceV1,
  SealedChangeManifestV1Schema,
  VersionRefV1Schema,
  WorkspaceSourceV1Schema,
  type SealedChangeManifestV1,
  type VersionRefV1,
  type WorkspaceSourceV1,
} from "@artoo/domain";
import { and, desc, eq } from "drizzle-orm";
import { requireAdministrator } from "../auth/request-auth.js";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { buildEvent } from "../events.js";

export interface VersionHandoffRecord {
  id: string;
  organization_id: string;
  project_id: string;
  task_id: string | null;
  requirement_id: string | null;
  run_id: string | null;
  computer_id: string | null;
  base_version: VersionRefV1;
  sealed_version: VersionRefV1;
  manifest_digest: string;
  files_count: number;
  total_bytes: number;
  closure_confirmed: boolean;
  sealed_at: string;
  created_at: string;
}

function mapHandoff(row: typeof versionHandoffs.$inferSelect): VersionHandoffRecord {
  return {
    id: row.id,
    organization_id: row.organizationId,
    project_id: row.projectId,
    task_id: row.taskId,
    requirement_id: row.requirementId,
    run_id: row.runId,
    computer_id: row.computerId,
    base_version: VersionRefV1Schema.parse(row.baseVersionJson),
    sealed_version: VersionRefV1Schema.parse(row.sealedVersionJson),
    manifest_digest: row.manifestDigest,
    files_count: row.filesCount,
    total_bytes: Number(row.totalBytes),
    closure_confirmed: row.closureConfirmed,
    sealed_at: row.sealedAt,
    created_at: row.createdAt,
  };
}

export async function getProjectWorkspaceSource(
  ctx: ServerContext,
  projectId: string,
): Promise<WorkspaceSourceV1 | null> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const [row] = await ctx.db.db
    .select()
    .from(projectWorkspaceSources)
    .where(
      and(
        eq(projectWorkspaceSources.projectId, projectId),
        eq(projectWorkspaceSources.organizationId, ctx.organizationId),
      ),
    );
  return row ? WorkspaceSourceV1Schema.parse(row.workspaceSourceJson) : null;
}

export async function setProjectWorkspaceSource(
  ctx: ServerContext,
  projectId: string,
  rawSource: unknown,
): Promise<WorkspaceSourceV1> {
  const parsed = WorkspaceSourceV1Schema.safeParse(rawSource);
  if (!parsed.success) throw AppError.validation("Invalid workspace source", parsed.error.flatten());
  if (!isSupportedWorkspaceSourceV1(parsed.data)) {
    throw AppError.validation(
      `UNSUPPORTED_WORKSPACE_SOURCE: workspace source kind '${parsed.data.kind}' is not enabled in v1`,
      { code: "UNSUPPORTED_WORKSPACE_SOURCE", kind: parsed.data.kind },
    );
  }
  const source = parsed.data;
  return ctx.db.transaction(async (tx) => {
    await requireAdministrator(ctx, tx);
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
    if (!project) throw AppError.notFound("project not found");
    const now = ctx.clock.nowIso();
    const [existing] = await tx
      .select({ projectId: projectWorkspaceSources.projectId })
      .from(projectWorkspaceSources)
      .where(eq(projectWorkspaceSources.projectId, projectId));
    if (!existing) {
      await tx.insert(projectWorkspaceSources).values({
        projectId,
        organizationId: ctx.organizationId,
        sourceKind: source.kind,
        workspaceSourceJson: source,
        updatedByUserId: ctx.actorUserId,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await tx
        .update(projectWorkspaceSources)
        .set({
          sourceKind: source.kind,
          workspaceSourceJson: source,
          updatedByUserId: ctx.actorUserId,
          updatedAt: now,
        })
        .where(eq(projectWorkspaceSources.projectId, projectId));
    }
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.workspace_source.updated",
        actorType: "user",
        actorId: ctx.actorUserId,
        correlationId: projectId,
        projectId,
        payload: { kind: source.kind, default_branch: source.default_branch, provider: source.provider },
      }),
    );
    return source;
  });
}

export async function recordVersionHandoff(
  ctx: ServerContext,
  projectId: string,
  input: {
    manifest: SealedChangeManifestV1;
    task_id?: string | null;
    requirement_id?: string | null;
    computer_id?: string | null;
  },
): Promise<VersionHandoffRecord> {
  const manifest = SealedChangeManifestV1Schema.parse(input.manifest);
  if (!isSupportedWorkspaceSourceV1(manifest.workspace_source)) {
    throw AppError.validation(`UNSUPPORTED_WORKSPACE_SOURCE: '${manifest.workspace_source.kind}'`, {
      code: "UNSUPPORTED_WORKSPACE_SOURCE",
    });
  }
  return ctx.db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
    if (!project) throw AppError.notFound("project not found");
    const id = ctx.idGen.generate("hof");
    const now = ctx.clock.nowIso();
    const [row] = await tx
      .insert(versionHandoffs)
      .values({
        id,
        organizationId: ctx.organizationId,
        projectId,
        taskId: input.task_id ?? null,
        requirementId: input.requirement_id ?? null,
        runId: manifest.run_id,
        computerId: input.computer_id ?? null,
        baseVersionJson: manifest.base_version,
        sealedVersionJson: manifest.sealed_version,
        manifestDigest: manifest.manifest_digest,
        filesCount: manifest.files_count,
        totalBytes: manifest.total_bytes,
        closureConfirmed: manifest.closure_confirmed,
        sealedAt: manifest.sealed_at,
        createdAt: now,
      })
      .returning();
    await appendEvent(
      tx,
      buildEvent(ctx, {
        type: "project.version_handoff.recorded",
        actorType: "system",
        actorId: "node_sync",
        correlationId: id,
        projectId,
        payload: {
          handoff_id: id,
          run_id: manifest.run_id,
          sealed_version: manifest.sealed_version,
          manifest_digest: manifest.manifest_digest,
        },
      }),
    );
    return mapHandoff(row!);
  });
}

export async function listVersionHandoffs(ctx: ServerContext, projectId: string): Promise<VersionHandoffRecord[]> {
  const [project] = await ctx.db.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");
  const rows = await ctx.db.db
    .select()
    .from(versionHandoffs)
    .where(and(eq(versionHandoffs.projectId, projectId), eq(versionHandoffs.organizationId, ctx.organizationId)))
    .orderBy(desc(versionHandoffs.createdAt), desc(versionHandoffs.id))
    .limit(100);
  return rows.map(mapHandoff);
}

export async function verifyVersionHandoffDigest(
  ctx: ServerContext,
  projectId: string,
  handoffId: string,
  observedManifestDigest: string,
): Promise<{ verified: boolean; handoff: VersionHandoffRecord }> {
  const [row] = await ctx.db.db
    .select()
    .from(versionHandoffs)
    .where(
      and(
        eq(versionHandoffs.id, handoffId),
        eq(versionHandoffs.projectId, projectId),
        eq(versionHandoffs.organizationId, ctx.organizationId),
      ),
    );
  if (!row) throw AppError.notFound("version handoff not found");
  if (row.manifestDigest !== observedManifestDigest) {
    throw AppError.conflict(
      `MANIFEST_DIGEST_MISMATCH: expected ${row.manifestDigest}, observed ${observedManifestDigest}`,
      { code: "MANIFEST_DIGEST_MISMATCH", expected: row.manifestDigest, observed: observedManifestDigest },
    );
  }
  return { verified: true, handoff: mapHandoff(row) };
}
