import {
  agentInstances,
  agentRuntimes,
  agents,
  appendEvent,
  computers,
  discussions,
  logicalAgentConfigurations,
  projects,
  projectSquads,
  runs,
} from "@artoo/db";
import {
  CapabilitySchema,
  CreateComputerInstanceRequestSchema,
  ID_PREFIXES,
  LogicalAgentConfigurationV1Schema,
  PatchAgentInstanceRequestSchema,
  ProvisionProjectTeamRequestSchema,
  SINGLE_TURN_TEXT_RUNTIME_FEATURE_V1,
  WorktreeBaseConfigurationSchema,
  extractInstanceExecutionConfig,
  isSingleTurnTextRuntime,
  isWorkspaceCapableCliId,
  normalizeRuntimeExecutionConfig,
  type Capability,
  type RuntimeExecutionConfigV1,
  type WorktreeBaseConfiguration,
} from "@artoo/domain";
import { validateWorktreeBaseConfiguration, WorkspaceAllocationError } from "@artoo/protocol";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { posix, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { requestContext } from "./auth/auth-routes.js";
import { requireAdministrator } from "./auth/request-auth.js";
import type { ServerContext } from "./context.js";
import { AppError } from "./errors.js";
import { buildEvent } from "./events.js";
import { mapAgent, mapAgentInstance } from "./mappers.js";
import { unconfirmedDisconnectRunIds, unsettledStandaloneExecutions } from "./services/execution-state.js";
import { deleteResource } from "./services/resource-deletion-service.js";
import { isWorkspaceTierRuntime } from "./services/runtime-tier.js";
import { lockSchedulerConfiguration } from "./services/scheduler-configuration-fence.js";
import { readProjectSquad } from "./services/team-resource-service.js";

const WORKTREE_BASE_KEY = "worktree_workspace_base";
const WORKTREE_FEATURE = "workspace-allocation.per-run-v1";

function buildMemoryScope(projectId: string | null, instanceId: string, stamp?: string): string {
  const suffix = stamp ? `:${stamp}` : "";
  return projectId
    ? `project:${projectId}:instance:${instanceId}${suffix}`
    : `unassigned:instance:${instanceId}${suffix}`;
}

function buildIsolatedCloneWorkspace(
  sourceRoot: string | null,
  computerOs: string,
  projectId: string,
  instanceId: string,
): string {
  const safeProject = projectId.replace(/[^A-Za-z0-9._-]/g, "_");
  const safeInstance = instanceId.replace(/[^A-Za-z0-9._-]/g, "_");
  if (
    computerOs === "windows" ||
    computerOs === "win32" ||
    (sourceRoot && win32.isAbsolute(sourceRoot) && !posix.isAbsolute(sourceRoot))
  ) {
    const base = sourceRoot || "C:\\ArtooWorkspaces";
    return win32.join(base, ".artoo-isolated", safeProject, safeInstance);
  }
  const base = sourceRoot || "/var/lib/artoo/workspaces";
  return posix.join(base, ".artoo-isolated", safeProject, safeInstance);
}

async function changeWorktreeBase(c: ServerContext, id: string, setting: WorktreeBaseConfiguration | undefined) {
  return c.db.transaction(async (tx) => {
    await lockSchedulerConfiguration(c, tx);
    // Serializes configuration edits. Allocation assignment must share this lock
    // when that separate integration is enabled.
    const [instance] = await tx
      .select()
      .from(agentInstances)
      .where(
        and(
          eq(agentInstances.id, id),
          eq(agentInstances.organizationId, c.organizationId),
          isNull(agentInstances.deletedAt),
        ),
      )
      .for("update");
    if (!instance) throw AppError.notFound("agent instance not found");
    // Lock order: instance FOR UPDATE, then actor FOR SHARE. Recheck after any
    // instance wait; the actor lock protects authorization through this commit.
    await requireAdministrator(c, tx);
    const [computer] = await tx
      .select()
      .from(computers)
      .where(and(eq(computers.id, instance.computerId), eq(computers.organizationId, c.organizationId)));
    if (!computer) throw AppError.notFound("computer not found");
    if (instance.config === null || typeof instance.config !== "object" || Array.isArray(instance.config)) {
      throw AppError.conflict("Stored agent instance configuration is invalid");
    }
    const currentConfig = instance.config as Record<string, unknown>;
    if (setting !== undefined && isSingleTurnTextRuntime(instance.runtime)) {
      const [registered] = await tx
        .select({ status: agentRuntimes.status, capabilities: agentRuntimes.capabilities })
        .from(agentRuntimes)
        .where(
          and(
            eq(agentRuntimes.computerId, instance.computerId),
            eq(agentRuntimes.organizationId, c.organizationId),
            eq(agentRuntimes.runtime, instance.runtime),
          ),
        );
      if (
        !isWorkspaceTierRuntime(
          c,
          instance.computerId,
          instance.runtime,
          registered?.status ?? null,
          registered?.capabilities as string[] | null,
        )
      ) {
        throw AppError.validation("Single-turn CLI runtimes do not support per-run worktree allocation");
      }
    }
    if (setting !== undefined) {
      try {
        validateWorktreeBaseConfiguration(setting, computer.os);
      } catch (error) {
        if (error instanceof WorkspaceAllocationError) throw AppError.validation(error.message, { reason: error.code });
        throw error;
      }
    }
    const active = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.agentInstanceId, id),
          eq(runs.organizationId, c.organizationId),
          inArray(runs.status, ["queued", "starting", "running", "awaiting_input", "paused"]),
        ),
      );
    if (active.length > 0) throw AppError.conflict("Stop the active run before changing this agent instance");
    if ((await unconfirmedDisconnectRunIds(c, tx, { agentInstanceId: id })).length > 0) {
      throw AppError.conflict("Confirm the disconnected process has stopped before changing this agent instance");
    }
    // Check the current session after the asynchronous database guards. Clearing
    // a setting does not need an online node or a feature claim.
    if (setting !== undefined && c.supportsExecutionFeature?.(computer.id, WORKTREE_FEATURE) !== true) {
      throw AppError.conflict("The current execution computer session does not support per-run workspace allocation");
    }
    const hadSetting = Object.hasOwn(currentConfig, WORKTREE_BASE_KEY);
    const before = currentConfig[WORKTREE_BASE_KEY];
    if (setting === undefined ? !hadSetting : hadSetting && isDeepStrictEqual(before, setting)) {
      return { agent_instance: mapAgentInstance(instance) };
    }
    const config = { ...currentConfig };
    if (setting === undefined) delete config[WORKTREE_BASE_KEY];
    else config[WORKTREE_BASE_KEY] = setting;
    const [updated] = await tx
      .update(agentInstances)
      .set({ config })
      .where(and(eq(agentInstances.id, id), eq(agentInstances.organizationId, c.organizationId)))
      .returning();
    await appendEvent(
      tx,
      buildEvent(c, {
        type: "agent_instance.updated",
        actorType: "user",
        actorId: c.actorUserId,
        correlationId: id,
        payload: {
          agent_instance_id: id,
          computer_id: computer.id,
          worktree_workspace_base: { before: hadSetting ? before : null, after: setting ?? null },
        },
      }),
    );
    return { agent_instance: mapAgentInstance(updated!) };
  });
}

export function registerResourceRoutes(
  app: FastifyInstance,
  ctx: ServerContext,
  disconnect: (computerId: string, deviceIds: string[]) => void = () => {},
): void {
  for (const [path, kind] of [
    ["computers", "computer"],
    ["agents", "agent"],
    ["agent-instances", "agent_instance"],
  ] as const) {
    app.delete(`/api/v1/${path}/:id`, async (request) => {
      const { id } = request.params as { id: string };
      const result = await deleteResource(requestContext(ctx, request), kind, id);
      if (result.computer_id) disconnect(result.computer_id, result.device_ids);
      return { deleted: result.deleted, id: result.id };
    });
  }
  app.patch("/api/v1/agent-instances/:id/project", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const projectId = readProjectId(request.body, true);
    return c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      // Assignment takes the same instance lock, then rechecks squad membership.
      const [instance] = await tx
        .select()
        .from(agentInstances)
        .where(
          and(
            eq(agentInstances.id, id),
            eq(agentInstances.organizationId, c.organizationId),
            isNull(agentInstances.deletedAt),
          ),
        )
        .for("update");
      if (!instance) throw AppError.notFound("agent instance not found");
      if (projectId !== null) {
        const [project] = await tx
          .select()
          .from(projects)
          .where(and(eq(projects.id, projectId), eq(projects.organizationId, c.organizationId)));
        if (!project) throw AppError.notFound("project not found");
      }
      await requireAdministrator(c, tx);
      if (instance.projectId === projectId) return { agent_instance: mapAgentInstance(instance) };
      const active = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.organizationId, c.organizationId),
            eq(runs.agentInstanceId, id),
            notInArray(runs.status, ["completed", "failed", "cancelled"]),
          ),
        );
      const planning = await tx
        .select({ participants: discussions.participants })
        .from(discussions)
        .where(
          and(eq(discussions.organizationId, c.organizationId), inArray(discussions.status, ["running", "stopping"])),
        );
      if (
        active.length ||
        (await unconfirmedDisconnectRunIds(c, tx, { agentInstanceId: id })).length ||
        (await unsettledStandaloneExecutions(c, tx, { agentInstanceId: id })).length ||
        planning.some((row) =>
          (row.participants as { agent_instance_id: string }[]).some((member) => member.agent_instance_id === id),
        )
      ) {
        throw AppError.conflict(
          "Stop active work and confirm processes have exited before changing this instance's project",
        );
      }
      const nextMemoryScope = buildMemoryScope(projectId, id, c.idGen.generate("ms"));
      const [updated] = await tx
        .update(agentInstances)
        .set({ projectId, memoryScope: nextMemoryScope })
        .where(eq(agentInstances.id, id))
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.updated",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: id,
          projectId: projectId ?? instance.projectId,
          payload: {
            agent_instance_id: id,
            project_id: projectId,
            previous_project_id: instance.projectId,
            memory_scope: nextMemoryScope,
            previous_memory_scope: instance.memoryScope,
          },
        }),
      );
      return { agent_instance: mapAgentInstance(updated!) };
    });
  });

  app.post("/api/v1/agent-instances/:id/claim", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const projectId = readProjectId(request.body, true);
    if (!projectId) throw AppError.validation("project_id is required to claim an instance");
    return c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      const [instance] = await tx
        .select()
        .from(agentInstances)
        .where(
          and(
            eq(agentInstances.id, id),
            eq(agentInstances.organizationId, c.organizationId),
            isNull(agentInstances.deletedAt),
          ),
        )
        .for("update");
      if (!instance) throw AppError.notFound("agent instance not found");
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.organizationId, c.organizationId)));
      if (!project) throw AppError.notFound("project not found");
      await requireAdministrator(c, tx);
      if (instance.projectId === projectId) return { agent_instance: mapAgentInstance(instance) };
      if (instance.projectId !== null) {
        throw AppError.conflict(
          "INSTANCE_PROJECT_EXCLUSIVE: instance is exclusively bound to another project; release it or clone a new isolated instance",
          { code: "INSTANCE_PROJECT_EXCLUSIVE", bound_project_id: instance.projectId },
        );
      }
      const nextMemoryScope = buildMemoryScope(projectId, id, c.idGen.generate("ms"));
      const [updated] = await tx
        .update(agentInstances)
        .set({ projectId, memoryScope: nextMemoryScope })
        .where(eq(agentInstances.id, id))
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.claimed",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: id,
          projectId,
          payload: { agent_instance_id: id, project_id: projectId, memory_scope: nextMemoryScope },
        }),
      );
      return { agent_instance: mapAgentInstance(updated!) };
    });
  });

  app.post("/api/v1/agent-instances/:id/release", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    return c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      const [instance] = await tx
        .select()
        .from(agentInstances)
        .where(
          and(
            eq(agentInstances.id, id),
            eq(agentInstances.organizationId, c.organizationId),
            isNull(agentInstances.deletedAt),
          ),
        )
        .for("update");
      if (!instance) throw AppError.notFound("agent instance not found");
      await requireAdministrator(c, tx);
      const active = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.organizationId, c.organizationId),
            eq(runs.agentInstanceId, id),
            notInArray(runs.status, ["completed", "failed", "cancelled"]),
          ),
        );
      const planning = await tx
        .select({ participants: discussions.participants })
        .from(discussions)
        .where(
          and(eq(discussions.organizationId, c.organizationId), inArray(discussions.status, ["running", "stopping"])),
        );
      if (
        active.length ||
        (await unconfirmedDisconnectRunIds(c, tx, { agentInstanceId: id })).length ||
        (await unsettledStandaloneExecutions(c, tx, { agentInstanceId: id })).length ||
        planning.some((row) =>
          (row.participants as { agent_instance_id: string }[]).some((member) => member.agent_instance_id === id),
        )
      ) {
        throw AppError.conflict("Stop active work and confirm processes have exited before releasing this instance");
      }
      const previousProjectId = instance.projectId;
      const previousMemoryScope = instance.memoryScope;
      const archivedScope = buildMemoryScope(null, id, `released_${c.idGen.generate("ms")}`);
      const [updated] = await tx
        .update(agentInstances)
        .set({ projectId: null, memoryScope: archivedScope })
        .where(eq(agentInstances.id, id))
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.released",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: id,
          projectId: previousProjectId,
          payload: {
            agent_instance_id: id,
            previous_project_id: previousProjectId,
            archived_memory_scope: previousMemoryScope,
            memory_scope: archivedScope,
          },
        }),
      );
      return { agent_instance: mapAgentInstance(updated!) };
    });
  });

  app.post("/api/v1/projects/:id/team/clone-instance", async (request, reply) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id: projectId } = request.params as { id: string };
    const input = (request.body ?? {}) as Record<string, unknown>;
    if (typeof input.source_instance_id !== "string" || !input.source_instance_id.trim()) {
      throw AppError.validation("source_instance_id is required");
    }
    const sourceInstanceId = input.source_instance_id.trim();
    const explicitRoot = input.workspace_root;
    if (
      explicitRoot !== undefined &&
      (typeof explicitRoot !== "string" ||
        explicitRoot.includes("\0") ||
        explicitRoot.length > 4096 ||
        !(posix.isAbsolute(explicitRoot) || win32.isAbsolute(explicitRoot)))
    ) {
      throw AppError.validation("workspace_root must be an absolute path on the execution computer");
    }
    const result = await c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.organizationId, c.organizationId)));
      if (!project) throw AppError.notFound("project not found");
      const [source] = await tx
        .select()
        .from(agentInstances)
        .where(
          and(
            eq(agentInstances.id, sourceInstanceId),
            eq(agentInstances.organizationId, c.organizationId),
            isNull(agentInstances.deletedAt),
          ),
        )
        .for("share");
      if (!source) throw AppError.notFound("source agent instance not found");
      const [computer] = await tx
        .select()
        .from(computers)
        .where(
          and(
            eq(computers.id, source.computerId),
            eq(computers.organizationId, c.organizationId),
            isNull(computers.deletedAt),
          ),
        )
        .for("share");
      if (!computer || computer.status === "disabled") throw AppError.conflict("computer is unavailable");
      await requireAdministrator(c, tx);
      const newId = c.idGen.generate(ID_PREFIXES.agentInstance);
      const memoryScope = buildMemoryScope(projectId, newId, c.idGen.generate("ms"));
      const workspaceRoot =
        typeof explicitRoot === "string"
          ? explicitRoot
          : buildIsolatedCloneWorkspace(source.workspaceRoot, computer.os, projectId, newId);
      const now = c.clock.nowIso();
      const [created] = await tx
        .insert(agentInstances)
        .values({
          id: newId,
          organizationId: c.organizationId,
          projectId,
          computerId: source.computerId,
          agentId: source.agentId,
          runtime: source.runtime,
          modelProfileId: source.modelProfileId,
          effortProfileId: source.effortProfileId,
          status: "idle",
          workspaceRoot,
          memoryScope,
          config: {},
          createdAt: now,
        })
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.cloned",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: newId,
          projectId,
          payload: {
            agent_instance_id: newId,
            source_instance_id: source.id,
            computer_id: source.computerId,
            agent_id: source.agentId,
            project_id: projectId,
            workspace_root: workspaceRoot,
            memory_scope: memoryScope,
          },
        }),
      );
      return { agent_instance: mapAgentInstance(created!) };
    });
    return reply.status(201).send(result);
  });

  app.post("/api/v1/projects/:id/team/provision", async (request, reply) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id: projectId } = request.params as { id: string };
    const parsedBody = ProvisionProjectTeamRequestSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) {
      throw AppError.validation("members must be a non-empty array of up to 16 valid entries", {
        issues: parsedBody.error.issues,
      });
    }
    const entries = parsedBody.data.members;
    const result = await c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.organizationId, c.organizationId)));
      if (!project) throw AppError.notFound("project not found");
      await requireAdministrator(c, tx);
      const createdAgents = [];
      const createdInstances = [];
      const provisionedAgentIds: string[] = [];
      const now = c.clock.nowIso();
      for (const entry of entries) {
        const computerId = entry.computer_id;
        const runtime = entry.runtime;
        const [computer] = await tx
          .select()
          .from(computers)
          .where(
            and(
              eq(computers.id, computerId),
              eq(computers.organizationId, c.organizationId),
              isNull(computers.deletedAt),
            ),
          )
          .for("share");
        if (!computer || computer.status === "disabled")
          throw AppError.conflict(`computer ${computerId} is unavailable`);
        const [registered] = await tx
          .select()
          .from(agentRuntimes)
          .where(
            and(
              eq(agentRuntimes.computerId, computerId),
              eq(agentRuntimes.organizationId, c.organizationId),
              eq(agentRuntimes.runtime, runtime),
            ),
          );
        if (!registered || registered.status !== "available") {
          throw AppError.conflict(`runtime ${runtime} is not available on computer ${computerId}`);
        }
        const available = (registered.capabilities as string[]) ?? [];
        const singleTurnOnly =
          isSingleTurnTextRuntime(runtime) &&
          !isWorkspaceTierRuntime(c, computerId, runtime, registered.status, available);
        if (singleTurnOnly) {
          if (
            c.supportsExecutionFeature?.(computerId, SINGLE_TURN_TEXT_RUNTIME_FEATURE_V1) !== true ||
            c.isSingleTurnRuntimeReady?.(computerId, runtime) !== true
          ) {
            throw AppError.conflict(
              "Single-turn CLI runtime must be verified on the connected node before configuring an agent instance",
            );
          }
        }
        const executionConfig = resolveExecutionConfigInput(entry);
        const existingAgentId = entry.agent_id;
        let agentRow = existingAgentId
          ? (
              await tx
                .select()
                .from(agents)
                .where(
                  and(
                    eq(agents.id, existingAgentId),
                    eq(agents.organizationId, c.organizationId),
                    isNull(agents.deletedAt),
                  ),
                )
            )[0]
          : undefined;
        if (existingAgentId && !agentRow) throw AppError.notFound(`agent ${existingAgentId} not found`);
        if (!agentRow) {
          const displayName = entry.display_name
            ? entry.display_name.slice(0, 160)
            : `${runtime}-${project.name}`.slice(0, 160);
          const kind = entry.kind ?? "coding";
          const requestedCaps = entry.capabilities ?? available;
          if (requestedCaps.some((cap) => !available.includes(cap))) {
            throw AppError.validation(`capabilities for ${displayName} must be supported by runtime ${runtime}`);
          }
          if (singleTurnOnly && requestedCaps.length > 0) {
            throw AppError.validation("Single-turn CLI runtimes must declare empty capabilities");
          }
          const uniqueCaps = [...new Set(requestedCaps)];
          const [insertedAgent] = await tx
            .insert(agents)
            .values({
              id: c.idGen.generate(ID_PREFIXES.agent),
              organizationId: c.organizationId,
              displayName,
              kind,
              status: "idle",
              capabilities: uniqueCaps,
              createdAt: now,
            })
            .returning();
          agentRow = insertedAgent!;
          createdAgents.push(mapAgent(agentRow));

          const hasLogicalConfig =
            entry.role !== undefined ||
            entry.description !== undefined ||
            entry.instructions !== undefined ||
            executionConfig !== null;
          if (hasLogicalConfig) {
            const validCaps = uniqueCaps.filter((cap): cap is Capability => CapabilitySchema.safeParse(cap).success);
            const logicalConfig = LogicalAgentConfigurationV1Schema.parse({
              version: 1,
              display_name: displayName,
              kind,
              capabilities: validCaps,
              role: entry.role ?? kind,
              description: entry.description ?? "",
              instructions: entry.instructions ?? "",
              ...(executionConfig && isWorkspaceCapableCliId(runtime) ? { default_runtime: runtime } : {}),
              ...(executionConfig?.model !== undefined ? { default_model: executionConfig.model } : {}),
              ...(executionConfig?.thinking_effort !== undefined
                ? { default_thinking_effort: executionConfig.thinking_effort }
                : {}),
              ...(executionConfig?.workspace_access !== undefined
                ? { default_workspace_access: executionConfig.workspace_access }
                : {}),
            });
            await tx
              .insert(logicalAgentConfigurations)
              .values({
                agentId: agentRow.id,
                organizationId: c.organizationId,
                revision: 1,
                updatedByUserId: c.actorUserId,
                updatedAt: now,
                configuration: logicalConfig,
              })
              .onConflictDoUpdate({
                target: logicalAgentConfigurations.agentId,
                set: {
                  updatedByUserId: c.actorUserId,
                  updatedAt: now,
                  configuration: logicalConfig,
                  revision: sql`${logicalAgentConfigurations.revision}+1`,
                },
              });
          }
        }
        provisionedAgentIds.push(agentRow.id);
        const newId = c.idGen.generate(ID_PREFIXES.agentInstance);
        const memoryScope = buildMemoryScope(projectId, newId, c.idGen.generate("ms"));
        if (
          entry.workspace_root !== undefined &&
          (entry.workspace_root.includes("\0") ||
            !(posix.isAbsolute(entry.workspace_root) || win32.isAbsolute(entry.workspace_root)))
        ) {
          throw AppError.validation("workspace_root must be an absolute path on the execution computer");
        }
        const workspaceRoot =
          entry.workspace_root !== undefined
            ? entry.workspace_root
            : buildIsolatedCloneWorkspace(project.defaultWorkspace, computer.os, projectId, newId);
        const instanceConfig: Record<string, unknown> = executionConfig ? { execution: executionConfig } : {};
        const [insertedInstance] = await tx
          .insert(agentInstances)
          .values({
            id: newId,
            organizationId: c.organizationId,
            projectId,
            computerId,
            agentId: agentRow.id,
            runtime,
            status: "idle",
            workspaceRoot,
            memoryScope,
            config: instanceConfig,
            createdAt: now,
          })
          .returning();
        createdInstances.push(mapAgentInstance(insertedInstance!));
      }
      const priorSquad = await readProjectSquad(c, tx, projectId);
      const mergedAgentIds = [...new Set([...priorSquad.agent_ids, ...provisionedAgentIds])].sort();
      if (mergedAgentIds.length > 128) {
        throw AppError.conflict("Project squad exceeds maximum of 128 agents");
      }
      await tx
        .insert(projectSquads)
        .values({
          projectId,
          organizationId: c.organizationId,
          revision: 1,
          updatedByUserId: c.actorUserId,
          updatedAt: now,
          agentIds: mergedAgentIds,
        })
        .onConflictDoUpdate({
          target: projectSquads.projectId,
          set: {
            updatedByUserId: c.actorUserId,
            updatedAt: now,
            agentIds: mergedAgentIds,
            revision: sql`${projectSquads.revision}+1`,
          },
        });
      const squad = await readProjectSquad(c, tx, projectId);
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "project.team.provisioned",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: projectId,
          projectId,
          payload: {
            project_id: projectId,
            instance_ids: createdInstances.map((i) => i.id),
            agent_ids: provisionedAgentIds,
          },
        }),
      );
      return { agents: createdAgents, agent_instances: createdInstances, squad };
    });
    return reply.status(201).send(result);
  });

  app.patch("/api/v1/agent-instances/:id/worktree-workspace-base", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const parsed = WorktreeBaseConfigurationSchema.safeParse(request.body);
    if (!parsed.success)
      throw AppError.validation("worktree workspace base requires only version 1, per-run strategy and basePath");
    return changeWorktreeBase(c, id, parsed.data);
  });

  app.delete("/api/v1/agent-instances/:id/worktree-workspace-base", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    if (
      request.body !== undefined &&
      (request.body === null ||
        typeof request.body !== "object" ||
        Array.isArray(request.body) ||
        Object.keys(request.body).length !== 0)
    ) {
      throw AppError.validation("Deleting a worktree workspace base does not accept configuration data");
    }
    return changeWorktreeBase(c, id, undefined);
  });

  app.post("/api/v1/computers/:id/instances", async (request, reply) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id: computerId } = request.params as { id: string };
    const input = (request.body ?? {}) as Record<string, unknown>;
    const projectId = readProjectId(request.body, false);
    if (typeof input.runtime !== "string" || !input.runtime.trim()) throw AppError.validation("runtime is required");
    if (
      typeof input.workspace_root !== "string" ||
      input.workspace_root.includes("\0") ||
      input.workspace_root.length > 4096 ||
      !(posix.isAbsolute(input.workspace_root) || win32.isAbsolute(input.workspace_root))
    ) {
      throw AppError.validation("workspace_root must be an absolute path on the execution computer");
    }
    const runtime = input.runtime.trim();
    const workspaceRoot = input.workspace_root;
    const existingAgentId = input.agent_id;
    if (
      existingAgentId !== undefined &&
      (typeof existingAgentId !== "string" || !existingAgentId.trim() || existingAgentId.length > 128)
    ) {
      throw AppError.validation("agent_id must identify an existing agent");
    }
    if (existingAgentId !== undefined && (input.display_name !== undefined || input.capabilities !== undefined)) {
      throw AppError.validation("An existing agent retains its name and declared capabilities");
    }
    const displayName = typeof input.display_name === "string" ? input.display_name.trim() : runtime;
    if (!displayName || displayName.length > 160)
      throw AppError.validation("display_name must contain between 1 and 160 characters");

    const parsedOptional = CreateComputerInstanceRequestSchema.pick({
      kind: true,
      role: true,
      description: true,
      instructions: true,
      execution_config: true,
      model: true,
      thinking_effort: true,
      workspace_access: true,
    }).safeParse(input);
    if (!parsedOptional.success) {
      throw AppError.validation("invalid agent instance configuration", { issues: parsedOptional.error.issues });
    }
    const agentKind = parsedOptional.data.kind ?? "coding";
    const executionConfig = resolveExecutionConfigInput(parsedOptional.data);

    const result = await c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      if (projectId !== null) {
        const [project] = await tx
          .select()
          .from(projects)
          .where(and(eq(projects.id, projectId), eq(projects.organizationId, c.organizationId)));
        if (!project) throw AppError.notFound("project not found");
      }
      const [computer] = await tx
        .select()
        .from(computers)
        .where(
          and(
            eq(computers.id, computerId),
            eq(computers.organizationId, c.organizationId),
            isNull(computers.deletedAt),
          ),
        )
        .for("share");
      if (!computer) throw AppError.notFound("computer not found");
      if (computer.status === "disabled") throw AppError.conflict("computer is disabled");
      const [registered] = await tx
        .select()
        .from(agentRuntimes)
        .where(
          and(
            eq(agentRuntimes.computerId, computerId),
            eq(agentRuntimes.organizationId, c.organizationId),
            eq(agentRuntimes.runtime, runtime),
          ),
        );
      if (!registered || registered.status !== "available")
        throw AppError.conflict("The computer must advertise an available runtime before it can be configured");
      const available = registered.capabilities as string[];
      const singleTurnRuntime =
        isSingleTurnTextRuntime(runtime) &&
        !isWorkspaceTierRuntime(c, computerId, runtime, registered.status, available);
      if (singleTurnRuntime) {
        if (
          c.supportsExecutionFeature?.(computerId, SINGLE_TURN_TEXT_RUNTIME_FEATURE_V1) !== true ||
          c.isSingleTurnRuntimeReady?.(computerId, runtime) !== true
        ) {
          throw AppError.conflict(
            "Single-turn CLI runtime must be verified on the connected node before configuring an agent instance",
          );
        }
        if (input[WORKTREE_BASE_KEY] !== undefined) {
          throw AppError.validation("Single-turn CLI runtimes do not support per-run worktree allocation");
        }
      }
      // Separate workspaces can retain the same logical contributor. Selecting
      // an existing identity never edits its declarations or crosses an org.
      const [existingAgent] =
        typeof existingAgentId === "string"
          ? await tx
              .select()
              .from(agents)
              .where(
                and(
                  eq(agents.id, existingAgentId),
                  eq(agents.organizationId, c.organizationId),
                  isNull(agents.deletedAt),
                ),
              )
              .for("share")
          : [];
      if (existingAgentId !== undefined && !existingAgent) throw AppError.notFound("agent not found");
      const capabilities = existingAgent?.capabilities ?? input.capabilities ?? available;
      if (
        !Array.isArray(capabilities) ||
        capabilities.some((value) => typeof value !== "string" || !available.includes(value))
      ) {
        throw AppError.validation("capabilities must be supported by the advertised runtime");
      }
      if (singleTurnRuntime && capabilities.length > 0) {
        throw AppError.validation("Single-turn CLI runtimes must declare empty capabilities");
      }
      await requireAdministrator(c, tx);
      const now = c.clock.nowIso();
      const uniqueCaps = [...new Set(capabilities)];
      const agent =
        existingAgent ??
        (
          await tx
            .insert(agents)
            .values({
              id: c.idGen.generate(ID_PREFIXES.agent),
              organizationId: c.organizationId,
              displayName,
              kind: agentKind,
              status: "idle",
              capabilities: uniqueCaps,
              createdAt: now,
            })
            .returning()
        )[0]!;
      if (
        !existingAgent &&
        (parsedOptional.data.role !== undefined ||
          parsedOptional.data.description !== undefined ||
          parsedOptional.data.instructions !== undefined)
      ) {
        const validCaps = uniqueCaps.filter((cap): cap is Capability => CapabilitySchema.safeParse(cap).success);
        const logicalConfig = LogicalAgentConfigurationV1Schema.parse({
          version: 1,
          display_name: displayName,
          kind: agentKind,
          capabilities: validCaps,
          role: parsedOptional.data.role ?? agentKind,
          description: parsedOptional.data.description ?? "",
          instructions: parsedOptional.data.instructions ?? "",
        });
        await tx.insert(logicalAgentConfigurations).values({
          agentId: agent.id,
          organizationId: c.organizationId,
          revision: 1,
          updatedByUserId: c.actorUserId,
          updatedAt: now,
          configuration: logicalConfig,
        });
      }
      const newInstanceId = c.idGen.generate(ID_PREFIXES.agentInstance);
      const memoryScope = buildMemoryScope(projectId, newInstanceId);
      const instanceConfig: Record<string, unknown> = executionConfig ? { execution: executionConfig } : {};
      const [instance] = await tx
        .insert(agentInstances)
        .values({
          id: newInstanceId,
          organizationId: c.organizationId,
          projectId,
          computerId,
          agentId: agent.id,
          runtime,
          status: "idle",
          workspaceRoot,
          memoryScope,
          config: instanceConfig,
          createdAt: now,
        })
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.created",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: instance!.id,
          projectId,
          payload: {
            agent_instance_id: instance!.id,
            computer_id: computerId,
            runtime,
            project_id: projectId,
            ...(existingAgent ? { agent_id: existingAgent.id } : {}),
            ...(executionConfig ? { execution_config: executionConfig } : {}),
          },
        }),
      );
      return { agent: mapAgent(agent!), agent_instance: mapAgentInstance(instance!) };
    });
    return reply.status(201).send(result);
  });

  app.patch("/api/v1/agent-instances/:id", async (request) => {
    const c = requestContext(ctx, request);
    await requireAdministrator(c);
    const { id } = request.params as { id: string };
    const parsed = PatchAgentInstanceRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw AppError.validation("invalid agent instance update payload", { issues: parsed.error.issues });
    }
    const patch = parsed.data;
    if (
      patch.workspace_root !== undefined &&
      (patch.workspace_root.includes("\0") ||
        !(posix.isAbsolute(patch.workspace_root) || win32.isAbsolute(patch.workspace_root)))
    ) {
      throw AppError.validation("workspace_root must be an absolute path on the execution computer");
    }
    return c.db.transaction(async (tx) => {
      await lockSchedulerConfiguration(c, tx);
      const [instance] = await tx
        .select()
        .from(agentInstances)
        .where(
          and(
            eq(agentInstances.id, id),
            eq(agentInstances.organizationId, c.organizationId),
            isNull(agentInstances.deletedAt),
          ),
        )
        .for("update");
      if (!instance) throw AppError.notFound("agent instance not found");
      await requireAdministrator(c, tx);
      const active = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.agentInstanceId, id),
            eq(runs.organizationId, c.organizationId),
            inArray(runs.status, ["queued", "starting", "running", "awaiting_input", "paused"]),
          ),
        );
      if (active.length > 0) throw AppError.conflict("Stop the active run before changing this agent instance");
      if (
        (patch.workspace_root !== undefined ||
          patch.execution_config !== undefined ||
          patch.model !== undefined ||
          patch.thinking_effort !== undefined ||
          patch.workspace_access !== undefined) &&
        (await unconfirmedDisconnectRunIds(c, tx, { agentInstanceId: id })).length > 0
      ) {
        throw AppError.conflict("Confirm the disconnected process has stopped before changing this agent instance");
      }

      const currentConfig =
        instance.config !== null && typeof instance.config === "object" && !Array.isArray(instance.config)
          ? { ...(instance.config as Record<string, unknown>) }
          : {};
      const updates: Partial<typeof agentInstances.$inferInsert> = {};
      if (patch.enabled !== undefined) {
        updates.status = patch.enabled ? "idle" : "disabled";
      }
      if (patch.workspace_root !== undefined) {
        updates.workspaceRoot = patch.workspace_root;
      }

      let nextExecutionConfig: RuntimeExecutionConfigV1 | null | undefined;
      const updatingExecution =
        patch.execution_config !== undefined ||
        patch.model !== undefined ||
        patch.thinking_effort !== undefined ||
        patch.workspace_access !== undefined;
      if (updatingExecution) {
        const existingExecution = extractInstanceExecutionConfig(currentConfig);
        if (
          patch.execution_config === null &&
          patch.model === undefined &&
          patch.thinking_effort === undefined &&
          patch.workspace_access === undefined
        ) {
          currentConfig.execution = null;
          nextExecutionConfig = null;
        } else {
          const base: Partial<RuntimeExecutionConfigV1> =
            patch.execution_config !== undefined && patch.execution_config !== null
              ? { ...patch.execution_config }
              : patch.execution_config === null
                ? {}
                : { ...(existingExecution ?? {}) };
          if (patch.model !== undefined) base.model = patch.model;
          if (patch.thinking_effort !== undefined) base.thinking_effort = patch.thinking_effort;
          if (patch.workspace_access !== undefined) base.workspace_access = patch.workspace_access;
          const normalized = normalizeRuntimeExecutionConfig(base);
          if (normalized) {
            currentConfig.execution = normalized;
            nextExecutionConfig = normalized;
          } else {
            currentConfig.execution = null;
            nextExecutionConfig = null;
          }
        }
        updates.config = currentConfig;
      }

      const [updated] = await tx.update(agentInstances).set(updates).where(eq(agentInstances.id, id)).returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.updated",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: id,
          payload: {
            agent_instance_id: id,
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.workspace_root !== undefined ? { workspace_root: patch.workspace_root } : {}),
            ...(nextExecutionConfig !== undefined ? { execution_config: nextExecutionConfig } : {}),
          },
        }),
      );
      return { agent_instance: mapAgentInstance(updated!) };
    });
  });
}

function resolveExecutionConfigInput(input: {
  execution_config?: RuntimeExecutionConfigV1 | null;
  model?: string | null;
  thinking_effort?: RuntimeExecutionConfigV1["thinking_effort"];
  workspace_access?: RuntimeExecutionConfigV1["workspace_access"];
}): RuntimeExecutionConfigV1 | null {
  if (
    input.execution_config === undefined &&
    input.model === undefined &&
    input.thinking_effort === undefined &&
    input.workspace_access === undefined
  ) {
    return null;
  }
  const base: Partial<RuntimeExecutionConfigV1> =
    input.execution_config && typeof input.execution_config === "object" ? { ...input.execution_config } : {};
  if (input.model !== undefined) base.model = input.model;
  if (input.thinking_effort !== undefined) base.thinking_effort = input.thinking_effort;
  if (input.workspace_access !== undefined) base.workspace_access = input.workspace_access;
  return normalizeRuntimeExecutionConfig(base);
}

/** Older clients may register inventory without a project; it remains unassigned. */
function readProjectId(body: unknown, required: boolean): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw AppError.validation("project fields must be an object");
  const value = (body as Record<string, unknown>).project_id;
  if ((value === undefined && !required) || value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.length > 128)
    throw AppError.validation("project_id must identify a project or be null");
  return value;
}
