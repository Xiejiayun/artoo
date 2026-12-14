import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { agentInstances, agentRuntimes, logicalAgentConfigurations, projects, runs } from "@artoo/db";
import {
  MULTI_CLI_WORKSPACE_FEATURE_V1,
  RECOMMENDED_TEAM_PRESETS_V1,
  RUNTIME_EXECUTION_CONFIG_FEATURE_V1,
  type CliDiscoveryInventoryV1,
} from "@artoo/domain";
import type { NodeToServerMessage, NodeTransport, ServerToNodeMessage, Unsubscribe } from "@artoo/protocol";
import { attachNodeBinding } from "./node-binding.js";
import { buildTestServer, type TestServer } from "./test-support.js";

function createInMemoryNodeTransport() {
  const sent: ServerToNodeMessage[] = [];
  const handlers = new Set<(message: NodeToServerMessage) => void>();
  const transport: NodeTransport = {
    async send(message) {
      sent.push(message);
    },
    subscribe(handler): Unsubscribe {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    async close() {
      handlers.clear();
    },
  };
  return { transport, sent };
}

function makeTier2Discovery(): CliDiscoveryInventoryV1 {
  return {
    version: 1,
    observed_at: "2026-12-07T00:00:00.000Z",
    entries: [
      {
        id: "codex",
        display_name: "Codex",
        runtime_tier: "tier2_workspace_rw",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "0.173.0",
        reason_code: "existing_runtime",
        reason: "Registered Tier-2 runtime",
        can_verify: false,
        can_dispatch: true,
      },
      {
        id: "agy",
        display_name: "Antigravity CLI",
        runtime_tier: "tier2_workspace_rw",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "1.5.25",
        reason_code: "existing_runtime",
        reason: "Registered Tier-2 runtime",
        can_verify: false,
        can_dispatch: true,
      },
      {
        id: "copilot",
        display_name: "GitHub Copilot CLI",
        runtime_tier: "tier2_workspace_rw",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "1.0.117",
        reason_code: "existing_runtime",
        reason: "Registered Tier-2 runtime",
        can_verify: false,
        can_dispatch: true,
      },
    ],
  };
}

describe("Multi-CLI Tier-2 execution config, PATCH instance config, team provisioning & dispatch", () => {
  let server: TestServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function seedTier2Runtimes(s: TestServer) {
    const now = s.ctx.clock.nowIso();
    const baselineCaps = ["code.read", "code.modify", "code.review", "test.run"];
    for (const runtime of ["codex", "agy", "copilot"]) {
      await s.db.db
        .insert(agentRuntimes)
        .values({
          id: `rt_${runtime}`,
          organizationId: s.ctx.organizationId,
          computerId: "computer_local_mock",
          runtime,
          version: "1.0.0",
          status: "available",
          capabilities: baselineCaps,
          lastSeenAt: now,
          metadata: {},
        })
        .onConflictDoUpdate({
          target: [agentRuntimes.computerId, agentRuntimes.runtime],
          set: { status: "available", capabilities: baselineCaps, lastSeenAt: now },
        });
    }
  }

  it("provisions curated team preset atomically (logical agent configs, instances with execution_config, squad) and dispatches Tier-2 agy/codex runs with execution_config precedence", async () => {
    server = await buildTestServer();
    await seedTier2Runtimes(server);

    const { transport, sent } = createInMemoryNodeTransport();
    const binding = attachNodeBinding(
      server.ctx,
      transport,
      "computer_local_mock",
      [RUNTIME_EXECUTION_CONFIG_FEATURE_V1, MULTI_CLI_WORKSPACE_FEATURE_V1],
      () => true,
      [],
      [],
      [],
      () => false,
      "win32",
    );
    binding.setCliDiscovery?.(makeTier2Discovery());
    server.nodeRegistry.register("computer_local_mock", binding);

    await server.db.db.insert(projects).values({
      id: "proj_preset",
      organizationId: server.ctx.organizationId,
      name: "Preset App",
      defaultWorkspace: "C:\\workspaces\\preset-app",
      createdAt: server.ctx.clock.nowIso(),
    });

    const preset = RECOMMENDED_TEAM_PRESETS_V1[0]!;
    const provisionRes = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_preset/team/provision",
      payload: {
        members: preset.members.map((m) => ({
          computer_id: "computer_local_mock",
          runtime: m.default_runtime,
          display_name: m.display_name,
          kind: m.kind,
          capabilities: m.capabilities,
          role: m.role,
          description: m.description,
          instructions: m.instructions,
          workspace_root: "C:\\workspaces\\preset-app",
          execution_config: {
            ...m.execution_config,
            model: m.default_runtime === "agy" ? "gemini-4-neon" : "gpt-6.1-sol",
          },
        })),
      },
    });
    expect(provisionRes.statusCode, provisionRes.body).toBe(201);
    const provisioned = provisionRes.json();
    expect(provisioned.agents).toHaveLength(4);
    expect(provisioned.agent_instances).toHaveLength(4);
    expect(provisioned.squad.agent_ids).toHaveLength(4);

    // Logical agent configurations were persisted with role/instructions/defaults.
    const uiAgent = provisioned.agents.find((a: { display_name: string }) => a.display_name === "UI Designer");
    const [uiConfig] = await server.db.db
      .select()
      .from(logicalAgentConfigurations)
      .where(eq(logicalAgentConfigurations.agentId, uiAgent.id));
    expect(uiConfig?.configuration).toMatchObject({
      role: "UI/UX Design & Frontend Styling",
      default_runtime: "agy",
      default_model: "gemini-4-neon",
      default_thinking_effort: "medium",
      default_workspace_access: "workspace_rw",
    });

    const architectInstance = provisioned.agent_instances.find(
      (i: { agent_id: string }) => i.agent_id === provisioned.agents[0].id,
    );
    expect(architectInstance.execution_config).toEqual({
      version: 1,
      model: "gpt-6.1-sol",
      thinking_effort: "high",
      workspace_access: "readonly",
    });

    // PATCH /api/v1/agent-instances/:id updates model, thinking_effort, workspace_access cleanly.
    const coderInstance = provisioned.agent_instances.find(
      (i: { agent_id: string }) => i.agent_id === provisioned.agents[2].id,
    );
    const patchRes = await server.app.inject({
      method: "PATCH",
      url: `/api/v1/agent-instances/${coderInstance.id}`,
      payload: {
        model: "gemini-4-carbon",
        thinking_effort: "xhigh",
        workspace_root: "C:\\workspaces\\preset-app-v2",
      },
    });
    expect(patchRes.statusCode, patchRes.body).toBe(200);
    expect(patchRes.json().agent_instance.workspace_root).toBe("C:\\workspaces\\preset-app-v2");
    expect(patchRes.json().agent_instance.execution_config).toEqual({
      version: 1,
      model: "gemini-4-carbon",
      thinking_effort: "xhigh",
      workspace_access: "workspace_rw",
    });

    // Auto-scheduling picks Tier-2 `agy` coder instance with code.modify capability (no T17 single-turn ban!).
    // (All runtimes on the machine are Tier-2; test manual pin to agy coder + auto scheduling for test.run when only agy has it.)
    const createTaskRes = await server.app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      payload: {
        project_id: "proj_preset",
        title: "Build dashboard header",
        required_capabilities: ["code.modify", "test.run"],
        acceptance_criteria: ["Tests pass"],
      },
    });
    const taskId = createTaskRes.json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${taskId}/ready` });

    // Disable codex instances temporarily so auto-scheduler selects from Tier-2 agy instances (proving agy is eligible for auto-scheduling!).
    const codexInstances = provisioned.agent_instances.filter((i: { runtime: string }) => i.runtime === "codex");
    for (const inst of codexInstances) {
      await server.app.inject({
        method: "PATCH",
        url: `/api/v1/agent-instances/${inst.id}`,
        payload: { enabled: false },
      });
    }

    // Assign with a one-off thinking_effort override -> precedence: assign > instance > logical defaults.
    const assignRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/assign`,
      payload: { mode: "auto", thinking_effort: "max" },
    });
    expect(assignRes.statusCode, assignRes.body).toBe(200);
    const assignedRun = assignRes.json().run;
    // Only UI Designer & Coding Engineer remain enabled; Coding Engineer is the ONLY one with test.run, wait—let's verify!
    // Re-check: both UI Designer & Coding Engineer are `agy` (and both share agy runtime caps), so let's also confirm
    // auto-scheduling picks `agy` even when `agent_instance_id` is NOT manually specified, and verify precedence explicitly
    // on the Coding Engineer instance via manual pin as well.
    expect(assignedRun.runtime_id).toBe("agy");
    expect(assignedRun.execution_config?.thinking_effort).toBe("max");

    // Re-enable codex instances for the readonly architect test below.
    for (const inst of codexInstances) {
      await server.app.inject({
        method: "PATCH",
        url: `/api/v1/agent-instances/${inst.id}`,
        payload: { enabled: true },
      });
    }

    // Verify manual assign on patched Coding Engineer merges instance (gemini-4-carbon, workspace_rw) + assign override (max).
    const coderTask = (
      await server.app.inject({
        method: "POST",
        url: "/api/v1/tasks",
        payload: {
          project_id: "proj_preset",
          title: "Implement metrics endpoint",
          required_capabilities: ["code.modify", "test.run"],
          acceptance_criteria: ["Tests pass"],
        },
      })
    ).json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${coderTask}/ready` });
    sent.length = 0;
    const coderAssign = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${coderTask}/assign`,
      payload: { mode: "manual", agent_instance_id: coderInstance.id, thinking_effort: "max" },
    });
    expect(coderAssign.statusCode, coderAssign.body).toBe(200);
    expect(coderAssign.json().run.execution_config).toEqual({
      version: 1,
      model: "gemini-4-carbon",
      thinking_effort: "max",
      workspace_access: "workspace_rw",
    });

    const startCmd = sent.find((m) => m.type === "run.start");
    expect(startCmd).toBeDefined();
    if (startCmd && startCmd.type === "run.start") {
      expect(startCmd.payload.runtime).toBe("agy");
      expect(startCmd.payload.execution_config).toEqual({
        version: 1,
        model: "gemini-4-carbon",
        thinking_effort: "max",
        workspace_access: "workspace_rw",
      });
      expect(startCmd.payload.policy_snapshot.filesystem_write_scope).toEqual(["C:\\workspaces\\preset-app-v2"]);
    }

    // Readonly architect run sets empty filesystem_write_scope on run.start.
    sent.length = 0;
    const archTask = (
      await server.app.inject({
        method: "POST",
        url: "/api/v1/tasks",
        payload: {
          project_id: "proj_preset",
          title: "Design API schema",
          required_capabilities: ["code.read", "code.review"],
          acceptance_criteria: ["Clear spec"],
        },
      })
    ).json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${archTask}/ready` });
    const readOnlyWorktree = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${archTask}/assign`,
      payload: { mode: "manual", agent_instance_id: architectInstance.id, branch_backed: true },
    });
    expect(readOnlyWorktree.statusCode, readOnlyWorktree.body).toBe(409);
    expect(readOnlyWorktree.json().error.details.reason).toBe("readonly_workspace_conflict");
    expect(sent.some((message) => message.type === "run.start")).toBe(false);
    const archAssign = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${archTask}/assign`,
      payload: { mode: "manual", agent_instance_id: architectInstance.id },
    });
    expect(archAssign.statusCode, archAssign.body).toBe(200);
    const archStart = sent.find((m) => m.type === "run.start");
    expect(archStart?.type === "run.start" && archStart.payload.policy_snapshot.filesystem_write_scope).toEqual([]);
    expect(
      archStart?.type === "run.start" && archStart.payload.context_pack.payload?.policy.filesystem_write_scope,
    ).toEqual([]);
    expect(archStart?.type === "run.start" && archStart.payload.artifact_rules.paths).toEqual([]);
    expect(archStart?.type === "run.start" && archStart.payload.execution_config?.workspace_access).toBe("readonly");

    const alternateInstance = await server.app.inject({
      method: "POST",
      url: "/api/v1/computers/computer_local_mock/instances",
      payload: {
        agent_id: architectInstance.agent_id,
        project_id: "proj_preset",
        runtime: "agy",
        workspace_root: "C:\\workspaces\\alternate-architect",
      },
    });
    expect(alternateInstance.statusCode, alternateInstance.body).toBe(201);
    const alternateTask = await server.app.inject({
      method: "POST",
      url: "/api/v1/tasks",
      payload: { project_id: "proj_preset", title: "Review API schema", acceptance_criteria: ["Report findings"] },
    });
    expect(alternateTask.statusCode, alternateTask.body).toBe(201);
    const alternateTaskUrl = `/api/v1/tasks/${alternateTask.json().task.id}`;
    expect((await server.app.inject({ method: "POST", url: `${alternateTaskUrl}/ready` })).statusCode).toBe(200);
    sent.length = 0;
    const alternateAssign = await server.app.inject({
      method: "POST",
      url: `${alternateTaskUrl}/assign`,
      payload: { mode: "manual", agent_instance_id: alternateInstance.json().agent_instance.id },
    });
    expect(alternateAssign.statusCode, alternateAssign.body).toBe(200);
    const alternateStart = sent.find((message) => message.type === "run.start");
    expect(alternateStart?.payload.runtime).toBe("agy");
    expect(alternateStart?.payload.execution_config).toEqual({ version: 1, workspace_access: "readonly" });
  });

  it("fails closed with 409 when explicit execution_config is used against a daemon without runtime-execution-config.v1", async () => {
    server = await buildTestServer();
    await seedTier2Runtimes(server);

    const { transport, sent } = createInMemoryNodeTransport();
    const legacyBinding = attachNodeBinding(
      server.ctx,
      transport,
      "computer_local_mock",
      [], // legacy daemon: does NOT advertise runtime-execution-config.v1
      () => true,
      [],
      [],
      [],
      () => false,
      "win32",
    );
    server.nodeRegistry.register("computer_local_mock", legacyBinding);

    // Create a codex instance with explicit model/effort.
    const instRes = await server.app.inject({
      method: "POST",
      url: "/api/v1/computers/computer_local_mock/instances",
      payload: {
        runtime: "codex",
        project_id: "proj_artoo",
        workspace_root: "C:\\workspaces\\demo",
        display_name: "Custom Codex",
        kind: "coding",
        role: "Senior Engineer",
        instructions: "Write clean TypeScript",
        execution_config: { version: 1, model: "gpt-6.1-sol", thinking_effort: "high" },
      },
    });
    expect(instRes.statusCode, instRes.body).toBe(201);
    const instanceId = instRes.json().agent_instance.id as string;
    expect(instRes.json().agent_instance.execution_config).toEqual({
      version: 1,
      model: "gpt-6.1-sol",
      thinking_effort: "high",
    });

    const taskId = (
      await server.app.inject({
        method: "POST",
        url: "/api/v1/tasks",
        payload: { project_id: "proj_artoo", title: "Run with model override", acceptance_criteria: ["ok"] },
      })
    ).json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${taskId}/ready` });

    const assignRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/assign`,
      payload: { mode: "manual", agent_instance_id: instanceId },
    });
    expect(assignRes.statusCode).toBe(409);
    expect(assignRes.json().error.details.reason).toBe("runtime_execution_config_unsupported");
    expect(sent).toHaveLength(0);

    // Clearing execution_config allows assignment against legacy daemon.
    const cleared = await server.app.inject({
      method: "PATCH",
      url: `/api/v1/agent-instances/${instanceId}`,
      payload: { execution_config: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().agent_instance.execution_config).toBeUndefined();

    const assignDefaultRes = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/assign`,
      payload: { mode: "manual", agent_instance_id: instanceId },
    });
    expect(assignDefaultRes.statusCode).toBe(200);
    const [runRow] = await server.db.db.select().from(runs).where(eq(runs.id, assignDefaultRes.json().run.id));
    expect(runRow?.executionConfig).toBeNull();
    const startCmd = sent.find((m) => m.type === "run.start");
    expect(startCmd?.type === "run.start" && startCmd.payload.execution_config).toBeUndefined();
  });

  it("rejects PATCH /agent-instances/:id while a run is active", async () => {
    server = await buildTestServer();
    const taskId = (
      await server.app.inject({
        method: "POST",
        url: "/api/v1/tasks",
        payload: { project_id: "proj_artoo", title: "Busy instance task", acceptance_criteria: ["ok"] },
      })
    ).json().task.id as string;
    await server.app.inject({ method: "POST", url: `/api/v1/tasks/${taskId}/ready` });
    const assigned = await server.app.inject({
      method: "POST",
      url: `/api/v1/tasks/${taskId}/assign`,
      payload: { mode: "manual", agent_instance_id: "instance_mock_coder" },
    });
    expect(assigned.statusCode).toBe(200);

    const patchBusy = await server.app.inject({
      method: "PATCH",
      url: "/api/v1/agent-instances/instance_mock_coder",
      payload: { model: "gpt-6.1-sol" },
    });
    expect(patchBusy.statusCode).toBe(409);

    // Verify instance was untouched.
    const [row] = await server.db.db.select().from(agentInstances).where(eq(agentInstances.id, "instance_mock_coder"));
    expect((row?.config as Record<string, unknown>).execution).toBeUndefined();
  });
});
