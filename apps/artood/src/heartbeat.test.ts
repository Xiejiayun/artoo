import { nodeHeartbeatSchema } from "@artoo/protocol";
import { describe, expect, it } from "vitest";

import { createAdapterRegistry } from "./adapter-registry.js";
import { createRegistryHeartbeat, createSystemResourceSampler } from "./heartbeat.js";
import { claudeCodeRuntime, codexRuntime } from "./runtimes.js";

describe("createRegistryHeartbeat", () => {
  const registry = createAdapterRegistry([
    codexRuntime({ allowedRoots: ["/ws"] }),
    claudeCodeRuntime({ allowedRoots: ["/ws"] }),
  ]);

  it("emits a schema-valid heartbeat carrying each runtime's capability tags", () => {
    const beat = createRegistryHeartbeat({ nodeId: "computer_1", registry });
    const hb = beat();
    expect(nodeHeartbeatSchema.safeParse(hb).success).toBe(true);
    expect(hb.node_id).toBe("computer_1");
    expect(hb.runtimes).toEqual([
      { runtime: "codex", status: "available", capabilities: ["code.read", "code.modify", "code.review", "test.run"] },
      {
        runtime: "claude-code",
        status: "available",
        capabilities: ["code.read", "code.modify", "code.review", "test.run"],
      },
    ]);
  });

  it("never emits undefined capabilities", () => {
    const beat = createRegistryHeartbeat({ nodeId: "n", registry });
    for (const rt of beat().runtimes) {
      expect(Array.isArray(rt.capabilities)).toBe(true);
    }
  });

  it("includes optional native skill observations without changing advertised capabilities", () => {
    const native = {
      version: 1 as const,
      observed_at: "2026-11-12T00:00:00.000Z",
      skills: [],
      truncated: false,
      unreadable_count: 0,
    };
    const hb = createRegistryHeartbeat({ nodeId: "n", registry, nativeSkillsForRuntime: () => native })();
    expect(nodeHeartbeatSchema.parse(hb).runtimes[0]?.native_skills).toEqual(native);
    expect(hb.runtimes[0]?.capabilities).toEqual(["code.read", "code.modify", "code.review", "test.run"]);
  });

  it("generates a monotonically increasing sequence per process", () => {
    const beat = createRegistryHeartbeat({ nodeId: "n", registry });
    expect(beat().sequence).toBe(0);
    expect(beat().sequence).toBe(1);
    expect(beat().sequence).toBe(2);
  });

  it("defaults resources to zeros and running instances to []", () => {
    const hb = createRegistryHeartbeat({ nodeId: "n", registry })();
    expect(hb.resources).toEqual({ cpu_load: 0, memory_used_pct: 0, disk_free_gb: 0 });
    expect(hb.running_instances).toEqual([]);
  });

  it("uses injected resources and running instances when provided", () => {
    const hb = createRegistryHeartbeat({
      nodeId: "n",
      registry,
      resources: () => ({ cpu_load: 0.5, memory_used_pct: 40, disk_free_gb: 12 }),
      runningInstances: () => ["ai_1", "ai_2"],
    })();
    expect(hb.resources).toEqual({ cpu_load: 0.5, memory_used_pct: 40, disk_free_gb: 12 });
    expect(hb.running_instances).toEqual(["ai_1", "ai_2"]);
  });

  it("omits cli_discovery unless supplied, and keeps existing runtimes intact when included", () => {
    expect(createRegistryHeartbeat({ nodeId: "n", registry })().cli_discovery).toBeUndefined();
    const cliDiscovery = {
      version: 1 as const,
      observed_at: "2026-11-18T00:00:00.000Z",
      entries: [
        {
          id: "copilot" as const,
          display_name: "GitHub Copilot CLI",
          install_status: "installed" as const,
          execution_status: "unsupported" as const,
          version: "1.0.109",
          reason_code: "execution_unsupported_in_mvp" as const,
          reason: "已安装，暂不支持执行",
          can_verify: false,
          can_dispatch: false,
        },
      ],
    };
    const hb = createRegistryHeartbeat({ nodeId: "n", registry, cliDiscovery: () => cliDiscovery })();
    expect(nodeHeartbeatSchema.parse(hb).cli_discovery).toEqual(cliDiscovery);
    expect(hb.runtimes).toHaveLength(2);
  });
});

describe("createSystemResourceSampler", () => {
  it("reports real non-negative telemetry and computes free disk space from statfs", () => {
    const sample = createSystemResourceSampler({
      workspaceRoots: [process.cwd()],
      statfs: (() => ({ bavail: 1024 * 1024, bsize: 4096 })) as unknown as typeof import("node:fs").statfsSync,
    });
    const res = sample();
    expect(res.cpu_load).toBeGreaterThanOrEqual(0);
    expect(res.memory_used_pct).toBeGreaterThanOrEqual(0);
    expect(res.memory_used_pct).toBeLessThanOrEqual(100);
    expect(res.disk_free_gb).toBe(4);
  });

  it("falls back to 0 disk_free_gb when statfs fails", () => {
    const sample = createSystemResourceSampler({
      workspaceRoots: [process.cwd()],
      statfs: (() => {
        throw new Error("EACCES");
      }) as unknown as typeof import("node:fs").statfsSync,
    });
    const res = sample();
    expect(res.disk_free_gb).toBe(0);
  });
});
