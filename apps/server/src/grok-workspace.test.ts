import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRuntimes, computers, eventLog, runs } from "@artoo/db";
import type { CliDiscoveryInventoryV1 } from "@artoo/domain";
import { createInProcessChannel } from "@artoo/testkit";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createNodeFromConfig } from "../../artood/src/main.js";
import { buildAiDataSharingPolicy } from "./config/ai-data-sharing.js";
import { attachNodeBinding } from "./node-binding.js";
import { buildTestServer, type TestServer } from "./test-support.js";

const computerId = "computer_local_mock";
const capabilities = ["code.read", "code.modify", "code.review"];
const disclosure = buildAiDataSharingPolicy({
  mode: "external",
  providers: [{ id: "xai", name: "xAI", privacy_url: "https://x.ai/legal/privacy-policy" }],
});

async function prepareTask(server: TestServer, workspace: string, requiredCapabilities = ["code.read"]) {
  const instance = await server.app.inject({
    method: "POST",
    url: `/api/v1/computers/${computerId}/instances`,
    payload: {
      runtime: "grok",
      project_id: "proj_artoo",
      workspace_root: workspace,
      display_name: "Grok fixture",
      capabilities,
      execution_config: { version: 1, model: "grok-fixture", thinking_effort: "high", workspace_access: "readonly" },
    },
  });
  expect(instance.statusCode, instance.body).toBe(201);
  const created = await server.app.inject({
    method: "POST",
    url: "/api/v1/tasks",
    payload: {
      project_id: "proj_artoo",
      title: "Read the fixture workspace",
      acceptance_criteria: ["Summarize"],
      required_capabilities: requiredCapabilities,
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const task = created.json().task;
  const ready = await server.app.inject({ method: "POST", url: `/api/v1/tasks/${task.id}/ready` });
  expect(ready.statusCode, ready.body).toBe(200);
  return {
    roomId: task.room_id as string,
    assign: () =>
      server.app.inject({
        method: "POST",
        url: `/api/v1/tasks/${task.id}/assign`,
        payload: { mode: "manual", agent_instance_id: instance.json().agent_instance.id },
      }),
  };
}

it("requires both xAI disclosure and an available Grok entry on the current node session", async () => {
  const server = await buildTestServer({ mvpMode: true });
  const channel = createInProcessChannel();
  const binding = attachNodeBinding(server.ctx, channel.serverTransport, computerId);
  server.nodeRegistry.register(computerId, binding);
  try {
    const now = server.ctx.clock.nowIso();
    await server.db.db.insert(agentRuntimes).values({
      id: "rt_grok",
      organizationId: server.ctx.organizationId,
      computerId,
      runtime: "grok",
      version: "0.1.2",
      status: "available",
      capabilities,
      lastSeenAt: now,
      metadata: {},
    });
    const discovery: CliDiscoveryInventoryV1 = {
      version: 1,
      observed_at: now,
      entries: [
        {
          id: "grok",
          display_name: "Grok Build CLI",
          runtime_tier: "tier2_workspace_rw",
          version: "0.1.2",
          install_status: "installed",
          execution_status: "existing_runtime",
          reason_code: "existing_runtime",
          reason: "Available",
          can_verify: false,
          can_dispatch: true,
        },
      ],
    };
    binding.setCliDiscovery?.(discovery);
    const { assign } = await prepareTask(server, "C:/workspaces/fixture");
    const undisclosed = await assign();
    expect(undisclosed.statusCode, undisclosed.body).toBe(409);
    expect(undisclosed.json().error.message).toContain("xAI");
    server.ctx.aiDataSharingPolicy = disclosure;
    expect((await assign()).statusCode).toBe(428);
    const consent = await server.app.inject({
      method: "POST",
      url: "/api/v1/privacy/ai-sharing/consent",
      payload: { policy_version: disclosure.version, expected_user_id: "user_owner" },
    });
    expect(consent.statusCode, consent.body).toBe(200);
    await server.db.db
      .update(computers)
      .set({ capabilities: ["test.run"] })
      .where(eq(computers.id, computerId));
    const unsupported = await prepareTask(server, "C:/workspaces/test-runner", ["test.run"]);
    const rejected = await unsupported.assign();
    expect(rejected.statusCode, rejected.body).toBe(409);
    expect(rejected.json().error.details.required_capabilities).toEqual(["test.run"]);
    binding.setCliDiscovery?.(undefined);
    const stale = await assign();
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error.code).toBe("runtime_unavailable");
    expect(await server.db.db.select().from(runs)).toHaveLength(0);
  } finally {
    binding.close();
    await server.close();
  }
});

it.runIf(process.platform === "win32" && process.arch === "x64")(
  "returns a controlled Grok Build subprocess answer to the Portal over a real Windows daemon connection",
  async () => {
    const fixture = realpathSync.native(mkdtempSync(join(tmpdir(), "artoo grok fixture-")));
    const workspace = join(fixture, "workspace");
    mkdirSync(workspace);
    const binaryPath = join(fixture, "grok.cmd");
    const server = await buildTestServer({ workspaceRoot: workspace, mvpMode: true, aiDataSharingPolicy: disclosure });
    let node: ReturnType<typeof createNodeFromConfig> | undefined;
    try {
      copyFileSync(new URL("../../artood/test-fixtures/grok-build.mjs", import.meta.url), join(fixture, "grok.mjs"));
      writeFileSync(binaryPath, '@ECHO OFF\r\n"%dp0%\\grok.mjs" %*\r\n');
      const address = await server.app.listen({ port: 0, host: "127.0.0.1" });
      vi.stubEnv("PATH", fixture);
      vi.stubEnv("LOCALAPPDATA", fixture);
      node = createNodeFromConfig({
        url: `${address.replace("http:", "ws:")}/api/v1/node?token=dev`,
        nodeId: computerId,
        allowedRoots: [workspace],
        runtimes: ["grok"],
        grok: { binaryPath },
        reportArtifacts: "none",
        heartbeatIntervalMs: 500,
      });
      await node.start();
      await vi.waitFor(
        async () => {
          const inventory = await server.app.inject({ method: "GET", url: `/api/v1/computers/${computerId}/runtimes` });
          expect(inventory.json().runtimes).toContainEqual(
            expect.objectContaining({ runtime: "grok", status: "available", capabilities }),
          );
          expect(inventory.json().cli_discovery.entries).toContainEqual(
            expect.objectContaining({ id: "grok", can_dispatch: true }),
          );
          expect(inventory.body).not.toContain("grok.cmd");
        },
        { timeout: 10_000 },
      );
      const { roomId, assign } = await prepareTask(server, workspace);
      const consent = await server.app.inject({
        method: "POST",
        url: "/api/v1/privacy/ai-sharing/consent",
        payload: { policy_version: disclosure.version, expected_user_id: "user_owner" },
      });
      expect(consent.statusCode, consent.body).toBe(200);
      const assigned = await assign();
      expect(assigned.statusCode, assigned.body).toBe(200);
      const runId = assigned.json().run.id;
      await vi.waitFor(
        async () => {
          const result = await server.app.inject({ method: "GET", url: `/api/v1/runs/${runId}` });
          expect(result.json().run, result.body).toMatchObject({ runtime_id: "grok", status: "completed" });
        },
        { timeout: 10_000 },
      );
      const messages = await server.app.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/messages` });
      expect(messages.json().messages).toContainEqual(
        expect.objectContaining({ run_id: runId, kind: "text", body: "Fixture workspace checked." }),
      );
      const usage = await server.app.inject({ method: "GET", url: `/api/v1/runs/${runId}/usage` });
      expect(usage.json().usage).toMatchObject({
        input_tokens: 20,
        output_tokens: 6,
        provider_session_id: "grok-fixture-session",
      });
      const events = await server.db.db.select().from(eventLog).where(eq(eventLog.runId, runId));
      expect(JSON.stringify(events)).not.toContain("private-fixture-");
      expect(JSON.stringify(events)).toContain("read-1");
      expect(readdirSync(workspace)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await node?.stop();
      await server.close();
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);
