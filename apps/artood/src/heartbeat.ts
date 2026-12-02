import { existsSync, statfsSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import type { NodeHeartbeat, RuntimeStatus } from "@artoo/protocol";

import type { AdapterRegistry } from "./adapter-registry.js";

export interface SystemResourceSamplerOptions {
  workspaceRoots?: readonly string[];
  statfs?: typeof statfsSync;
}

/**
 * Samples live host CPU load, memory usage percentage, and free disk space (GiB)
 * for the first accessible workspace root. Falls back gracefully if OS counters
 * are unavailable so heartbeats never fail due to telemetry read errors.
 */
export function createSystemResourceSampler(
  options: SystemResourceSamplerOptions = {},
): () => NodeHeartbeat["resources"] {
  const statfs = options.statfs ?? statfsSync;
  const roots = options.workspaceRoots ?? [];
  return () => {
    let cpuLoad = 0;
    try {
      const load1m = loadavg()[0] ?? 0;
      const coreCount = Math.max(1, cpus().length);
      cpuLoad = Number.isFinite(load1m) && load1m >= 0 ? Math.round((load1m / coreCount) * 100) / 100 : 0;
    } catch {
      cpuLoad = 0;
    }
    let memoryUsedPct = 0;
    try {
      const total = totalmem();
      const free = freemem();
      if (total > 0) {
        memoryUsedPct = Math.min(100, Math.max(0, Math.round(((total - free) / total) * 1000) / 10));
      }
    } catch {
      memoryUsedPct = 0;
    }
    let diskFreeGb = 0;
    try {
      const target = roots.find((root) => root && existsSync(root)) ?? process.cwd();
      const stats = statfs(target);
      const bytes = Number(stats.bavail) * Number(stats.bsize);
      if (Number.isFinite(bytes) && bytes >= 0) {
        diskFreeGb = Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10;
      }
    } catch {
      diskFreeGb = 0;
    }
    return { cpu_load: cpuLoad, memory_used_pct: memoryUsedPct, disk_free_gb: diskFreeGb };
  };
}

/**
 * Default `node.heartbeat` producer for registry-mode nodes. It advertises every
 * registered runtime together with its capability tags (from
 * {@link AdapterRegistry.runtimes}) so the server can persist runtime capabilities
 * and the scheduler can route capability-gated tasks to the right runtime.
 *
 * The returned closure is called on the transport's heartbeat interval; it keeps a
 * monotonically increasing `sequence` per node process. Capabilities are always a
 * concrete array (never `undefined`). `status` defaults to `available` (the runtime
 * is registered/usable); live binary probing is a later concern. `resources` and
 * `running_instances` are injectable samplers, defaulting to zeros / empty.
 */
export interface RegistryHeartbeatOptions {
  nodeId: string;
  registry: AdapterRegistry;
  /** Status reported for each registered runtime. Defaults to "available". */
  status?: RuntimeStatus["status"];
  statusForRuntime?: (runtime: string) => RuntimeStatus["status"];
  nativeSkillsForRuntime?: (runtime: string) => RuntimeStatus["native_skills"];
  /** Optional cached single-machine CLI discovery inventory. */
  cliDiscovery?: () => NonNullable<NodeHeartbeat["cli_discovery"]>;
  /** Resource sampler; defaults to zeros. */
  resources?: () => NodeHeartbeat["resources"];
  /** Active agent-instance ids; defaults to []. */
  runningInstances?: () => readonly string[];
}

export function createRegistryHeartbeat(options: RegistryHeartbeatOptions): () => NodeHeartbeat {
  const status = options.status ?? "available";
  let sequence = 0;
  return () => {
    const cliDiscovery = options.cliDiscovery?.();
    return {
      kind: "node.heartbeat",
      node_id: options.nodeId,
      sequence: sequence++,
      resources: options.resources?.() ?? { cpu_load: 0, memory_used_pct: 0, disk_free_gb: 0 },
      runtimes: options.registry.runtimes().map(
        (rt): RuntimeStatus => ({
          runtime: rt.runtime,
          status: options.statusForRuntime?.(rt.runtime) ?? status,
          ...(options.nativeSkillsForRuntime ? { native_skills: options.nativeSkillsForRuntime(rt.runtime) } : {}),
          capabilities: [...rt.capabilities],
        }),
      ),
      ...(cliDiscovery ? { cli_discovery: cliDiscovery } : {}),
      running_instances: [...(options.runningInstances?.() ?? [])],
    };
  };
}
