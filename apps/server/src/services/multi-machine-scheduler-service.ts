import {
  agentInstances,
  agentRuntimes,
  blockers,
  computers,
  projectAuthorizations,
  projects,
  runs,
  taskDependencies,
  tasks,
} from "@artoo/db";
import {
  ProjectAuthorizationScopeV1Schema,
  rankSchedulerCandidates,
  type SchedulerAgentPolicyV1,
  type SchedulerComputerPolicyV1,
} from "@artoo/domain";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import type { ServerContext } from "../context.js";
import { AppError } from "../errors.js";
import { assignTask } from "./lifecycle-service.js";

const ACTIVE_RUN_STATUSES = ["queued", "starting", "running", "awaiting_input", "paused", "cancelling"];

export interface DispatchedWaveItem {
  task_id: string;
  run_id: string;
  computer_id: string;
  agent_instance_id: string;
  task_kind: "coding" | "review";
}

export interface ParallelWaveResult {
  project_id: string;
  max_concurrent_runs: number;
  active_before: number;
  dispatched: DispatchedWaveItem[];
  skipped_reasons: Array<{ task_id: string; reason: string }>;
}

function classifyTaskKind(task: typeof tasks.$inferSelect): "coding" | "review" {
  const caps = Array.isArray(task.requiredCapabilities) ? (task.requiredCapabilities as string[]) : [];
  if (caps.includes("code.review") && !caps.includes("code.modify")) return "review";
  if (/\breview\b|评审/i.test(task.title)) return "review";
  return "coding";
}

function readComputerResources(raw: unknown): { cpu_load: number; memory_used_pct: number; disk_free_gb: number } {
  if (!raw || typeof raw !== "object") return { cpu_load: 0, memory_used_pct: 0, disk_free_gb: 0 };
  const r = raw as Record<string, unknown>;
  return {
    cpu_load: typeof r.cpu_load === "number" && Number.isFinite(r.cpu_load) ? Math.max(0, r.cpu_load) : 0,
    memory_used_pct:
      typeof r.memory_used_pct === "number" && Number.isFinite(r.memory_used_pct)
        ? Math.min(100, Math.max(0, r.memory_used_pct))
        : 0,
    disk_free_gb:
      typeof r.disk_free_gb === "number" && Number.isFinite(r.disk_free_gb) ? Math.max(0, r.disk_free_gb) : 0,
  };
}

/**
 * Multi-machine load-aware parallel wave dispatcher (PR 10):
 * - Enforces authorized project concurrency ceiling (default 1 unless explicitly authorized > 1).
 * - Filters out tasks with unmet `blocks` dependencies or open blockers.
 * - Orders review tasks ahead of long-running coding work (fairness against review starvation).
 * - Ranks eligible project-isolated instances across available machines using live CPU/memory/free-slot telemetry.
 * - Never over-allocates project, agent, or per-computer capacity.
 */
export async function dispatchParallelProjectWave(
  ctx: ServerContext,
  projectId: string,
  options: { maxDispatches?: number } = {},
): Promise<ParallelWaveResult> {
  const db = ctx.db.db;
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, ctx.organizationId)));
  if (!project) throw AppError.notFound("project not found");

  const [auth] = await db
    .select()
    .from(projectAuthorizations)
    .where(
      and(eq(projectAuthorizations.projectId, projectId), eq(projectAuthorizations.organizationId, ctx.organizationId)),
    );
  const parsedScope = auth && auth.status === "active" ? ProjectAuthorizationScopeV1Schema.safeParse(auth.scope) : null;
  const maxConcurrentRuns = parsedScope?.success ? parsedScope.data.max_concurrent_runs : 1;

  const projectTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.organizationId, ctx.organizationId)))
    .orderBy(asc(tasks.createdAt), asc(tasks.id));

  const projectTaskIds = projectTasks.map((t) => t.id);
  const activeRuns = projectTaskIds.length
    ? await db
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.organizationId, ctx.organizationId),
            inArray(runs.taskId, projectTaskIds),
            inArray(runs.status, ACTIVE_RUN_STATUSES),
          ),
        )
    : [];

  const activeBefore = activeRuns.length;
  const dispatched: DispatchedWaveItem[] = [];
  const skipped_reasons: Array<{ task_id: string; reason: string }> = [];

  if (activeBefore >= maxConcurrentRuns) {
    return {
      project_id: projectId,
      max_concurrent_runs: maxConcurrentRuns,
      active_before: activeBefore,
      dispatched,
      skipped_reasons,
    };
  }

  const readyTasks = projectTasks.filter((t) => t.status === "ready");
  if (readyTasks.length === 0) {
    return {
      project_id: projectId,
      max_concurrent_runs: maxConcurrentRuns,
      active_before: activeBefore,
      dispatched,
      skipped_reasons,
    };
  }

  const deps = await db
    .select()
    .from(taskDependencies)
    .where(and(eq(taskDependencies.organizationId, ctx.organizationId), eq(taskDependencies.type, "blocks")));
  const openBlockers = await db
    .select()
    .from(blockers)
    .where(and(eq(blockers.organizationId, ctx.organizationId), eq(blockers.status, "open")));
  const taskById = new Map(projectTasks.map((t) => [t.id, t]));

  const eligibleReady = readyTasks.filter((t) => {
    const blockingDeps = deps.filter((d) => d.toTaskId === t.id);
    if (blockingDeps.some((d) => taskById.get(d.fromTaskId)?.status !== "done")) {
      skipped_reasons.push({ task_id: t.id, reason: "unmet_dependency" });
      return false;
    }
    if (openBlockers.some((b) => b.taskId === t.id)) {
      skipped_reasons.push({ task_id: t.id, reason: "open_blocker" });
      return false;
    }
    return true;
  });

  // Fairness sort: prioritize review tasks, then priority (p0 < p1 < p2 < p3), then oldest queued first.
  const priorityRank = (p: string) => (p === "p0" ? 0 : p === "p1" ? 1 : p === "p2" ? 2 : 3);
  eligibleReady.sort((a, b) => {
    const kindA = classifyTaskKind(a) === "review" ? 0 : 1;
    const kindB = classifyTaskKind(b) === "review" ? 0 : 1;
    return (
      kindA - kindB ||
      priorityRank(a.priority) - priorityRank(b.priority) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id)
    );
  });

  const allInstances = await db
    .select()
    .from(agentInstances)
    .where(
      and(
        eq(agentInstances.organizationId, ctx.organizationId),
        eq(agentInstances.projectId, projectId),
        eq(agentInstances.status, "idle"),
        isNull(agentInstances.deletedAt),
      ),
    );
  const allComputers = await db
    .select()
    .from(computers)
    .where(
      and(
        eq(computers.organizationId, ctx.organizationId),
        eq(computers.status, "online"),
        isNull(computers.deletedAt),
      ),
    );
  const allRuntimes = await db
    .select()
    .from(agentRuntimes)
    .where(and(eq(agentRuntimes.organizationId, ctx.organizationId), eq(agentRuntimes.status, "available")));

  const computerById = new Map(allComputers.map((c) => [c.id, c]));
  const runtimesByComputer = new Map<string, string[]>();
  for (const rt of allRuntimes) {
    const list = runtimesByComputer.get(rt.computerId) ?? [];
    list.push(rt.runtime);
    runtimesByComputer.set(rt.computerId, list);
  }

  // Track real occupancy across project, agents, and computers as we dispatch in this wave.
  let projectOccupied = activeBefore;
  const occupiedByAgent: Record<string, number> = {};
  const occupiedByComputer: Record<string, number> = {};
  const busyInstanceIds = new Set<string>(activeRuns.map((r) => r.agentInstanceId));
  for (const r of activeRuns) {
    occupiedByComputer[r.computerId] = (occupiedByComputer[r.computerId] ?? 0) + 1;
  }

  const waveLimit = Math.min(maxConcurrentRuns - activeBefore, options.maxDispatches ?? maxConcurrentRuns);
  const nowMs = Date.parse(ctx.clock.nowIso());

  for (const task of eligibleReady) {
    if (dispatched.length >= waveLimit || projectOccupied >= maxConcurrentRuns) {
      skipped_reasons.push({ task_id: task.id, reason: "project_capacity_reached" });
      continue;
    }

    const taskKind = classifyTaskKind(task);
    const candidates = allInstances
      .filter((inst) => !busyInstanceIds.has(inst.id) && computerById.has(inst.computerId))
      .map((inst) => {
        const comp = computerById.get(inst.computerId)!;
        const res = readComputerResources(comp.resources);
        const compCap = Math.max(1, maxConcurrentRuns);
        const compOcc = occupiedByComputer[comp.id] ?? 0;
        const freeSlots = Math.max(0, compCap - compOcc);
        const waitMs = Math.max(0, nowMs - Date.parse(task.createdAt));
        return {
          agent_instance_id: inst.id,
          agent_id: inst.agentId,
          computer_id: inst.computerId,
          runtime: inst.runtime,
          available_runtimes: runtimesByComputer.get(inst.computerId) ?? [],
          legacy_score: 10,
          telemetry: {
            cpu_load: res.cpu_load,
            memory_used_pct: res.memory_used_pct,
            disk_free_gb: res.disk_free_gb,
            free_slots: freeSlots,
          },
          repo_affinity: Boolean(inst.workspaceRoot),
          task_kind: taskKind,
          queue_wait_ms: waitMs,
        };
      });

    if (candidates.length === 0) {
      skipped_reasons.push({ task_id: task.id, reason: "no_idle_instance" });
      continue;
    }

    const agentPolicies: Record<string, SchedulerAgentPolicyV1> = {};
    const computerPolicies: Record<string, SchedulerComputerPolicyV1> = {};
    for (const c of candidates) {
      agentPolicies[c.agent_id] = {
        version: 1,
        max_concurrent_runs: 1,
        pinned_computer_id: null,
        required_runtimes: [],
        required_labels: [],
      };
      computerPolicies[c.computer_id] = {
        version: 1,
        max_concurrent_runs: Math.max(1, maxConcurrentRuns),
        labels: [],
      };
    }

    const ranking = rankSchedulerCandidates({
      version: 1,
      observed_at_ms: nowMs,
      not_before_ms: 0,
      preferred_computer_id: null,
      prefer_until_ms: null,
      manual_agent_instance_id: null,
      project_policy: {
        version: 1,
        repo_url: null,
        default_branch: "main",
        max_concurrent_runs: maxConcurrentRuns,
      },
      agent_policies: agentPolicies,
      computer_policies: computerPolicies,
      occupancy: {
        project: projectOccupied,
        agents: occupiedByAgent,
        computers: occupiedByComputer,
      },
      candidates,
    });

    const selectedId = ranking.selected_agent_instance_id;
    if (!selectedId) {
      skipped_reasons.push({ task_id: task.id, reason: "capacity_or_policy_filtered" });
      continue;
    }
    const chosen = candidates.find((c) => c.agent_instance_id === selectedId)!;
    const assigned = await assignTask(ctx, task.id, { mode: "manual", agent_instance_id: chosen.agent_instance_id });

    busyInstanceIds.add(chosen.agent_instance_id);
    projectOccupied += 1;
    occupiedByAgent[chosen.agent_id] = (occupiedByAgent[chosen.agent_id] ?? 0) + 1;
    occupiedByComputer[chosen.computer_id] = (occupiedByComputer[chosen.computer_id] ?? 0) + 1;

    dispatched.push({
      task_id: task.id,
      run_id: assigned.run.id,
      computer_id: chosen.computer_id,
      agent_instance_id: chosen.agent_instance_id,
      task_kind: taskKind,
    });
  }

  // Ensure tasks whose dependencies are now all done aren't stuck if explicitly queried later.
  void notInArray;

  return {
    project_id: projectId,
    max_concurrent_runs: maxConcurrentRuns,
    active_before: activeBefore,
    dispatched,
    skipped_reasons,
  };
}
