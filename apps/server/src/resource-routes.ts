import { agentInstances, agentRuntimes, agents, appendEvent, computers, discussions, projects, runs } from "@artoo/db";
import {
  ID_PREFIXES,
  SINGLE_TURN_TEXT_RUNTIME_FEATURE_V1,
  WorktreeBaseConfigurationSchema,
  isSingleTurnTextRuntime,
  type WorktreeBaseConfiguration,
} from "@artoo/domain";
import { validateWorktreeBaseConfiguration, WorkspaceAllocationError } from "@artoo/protocol";
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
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
import { lockSchedulerConfiguration } from "./services/scheduler-configuration-fence.js";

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
      throw AppError.validation("Single-turn CLI runtimes do not support per-run worktree allocation");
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
    const body = (request.body ?? {}) as { members?: unknown };
    if (!Array.isArray(body.members) || body.members.length === 0 || body.members.length > 16) {
      throw AppError.validation("members must be a non-empty array of up to 16 entries");
    }
    const entries = body.members as Array<Record<string, unknown>>;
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
      const now = c.clock.nowIso();
      for (const entry of entries) {
        if (typeof entry.computer_id !== "string" || !entry.computer_id.trim())
          throw AppError.validation("each member requires computer_id");
        if (typeof entry.runtime !== "string" || !entry.runtime.trim())
          throw AppError.validation("each member requires runtime");
        const computerId = entry.computer_id.trim();
        const runtime = entry.runtime.trim();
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
        const existingAgentId = typeof entry.agent_id === "string" ? entry.agent_id.trim() : undefined;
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
          const displayName =
            typeof entry.display_name === "string" && entry.display_name.trim()
              ? entry.display_name.trim().slice(0, 160)
              : `${runtime}-${project.name}`.slice(0, 160);
          const kind =
            typeof entry.kind === "string" &&
            ["coding", "reviewer", "planner", "integrator", "qa", "memory_curator", "mock"].includes(entry.kind)
              ? entry.kind
              : "coding";
          const [insertedAgent] = await tx
            .insert(agents)
            .values({
              id: c.idGen.generate(ID_PREFIXES.agent),
              organizationId: c.organizationId,
              displayName,
              kind,
              status: "idle",
              capabilities: [...new Set((registered.capabilities as string[]) ?? [])],
              createdAt: now,
            })
            .returning();
          agentRow = insertedAgent!;
          createdAgents.push(mapAgent(agentRow));
        }
        const newId = c.idGen.generate(ID_PREFIXES.agentInstance);
        const memoryScope = buildMemoryScope(projectId, newId, c.idGen.generate("ms"));
        const workspaceRoot =
          typeof entry.workspace_root === "string" &&
          (posix.isAbsolute(entry.workspace_root) || win32.isAbsolute(entry.workspace_root))
            ? entry.workspace_root
            : buildIsolatedCloneWorkspace(project.defaultWorkspace, computer.os, projectId, newId);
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
            config: {},
            createdAt: now,
          })
          .returning();
        createdInstances.push(mapAgentInstance(insertedInstance!));
      }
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
          },
        }),
      );
      return { agents: createdAgents, agent_instances: createdInstances };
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
      const singleTurnRuntime = isSingleTurnTextRuntime(runtime);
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
      const available = registered.capabilities as string[];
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
      const agent =
        existingAgent ??
        (
          await tx
            .insert(agents)
            .values({
              id: c.idGen.generate(ID_PREFIXES.agent),
              organizationId: c.organizationId,
              displayName,
              kind: "coding",
              status: "idle",
              capabilities: [...new Set(capabilities)],
              createdAt: now,
            })
            .returning()
        )[0]!;
      const newInstanceId = c.idGen.generate(ID_PREFIXES.agentInstance);
      const memoryScope = buildMemoryScope(projectId, newInstanceId);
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
          config: {},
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
    const input = (request.body ?? {}) as { enabled?: unknown };
    if (typeof input.enabled !== "boolean") throw AppError.validation("enabled must be a boolean");
    const enabled = input.enabled;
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
      const [updated] = await tx
        .update(agentInstances)
        .set({ status: enabled ? "idle" : "disabled" })
        .where(eq(agentInstances.id, id))
        .returning();
      await appendEvent(
        tx,
        buildEvent(c, {
          type: "agent_instance.updated",
          actorType: "user",
          actorId: c.actorUserId,
          correlationId: id,
          payload: { agent_instance_id: id, enabled },
        }),
      );
      return { agent_instance: mapAgentInstance(updated!) };
    });
  });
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
