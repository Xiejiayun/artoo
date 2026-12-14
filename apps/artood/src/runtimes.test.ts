import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { CommandAck, NodeToServerMessage, RunEventMessage, RunStartCommand } from "@artoo/protocol";
import { createInProcessChannel } from "@artoo/testkit";
import { describe, expect, it, vi } from "vitest";

import { createAdapterRegistry } from "./adapter-registry.js";
import { createNodeClient } from "./node-client.js";
import { agyRuntime, claudeCodeRuntime, codexRuntime, copilotRuntime, grokRuntime } from "./runtimes.js";
import { renderContextPack } from "./process-adapter-context.js";
import * as processAdapter from "./process-adapter.js";
import type { PreparedProductBootstrapGit } from "./product-bootstrap-git.js";
import { PRODUCT_VERIFICATION_LIFECYCLE_GUIDANCE } from "@artoo/domain";

const mockAgent = fileURLToPath(new URL("../test-fixtures/mock-agent.mjs", import.meta.url));
// Deterministic stand-in for the real CLI: same command both presets use in tests.
const mockCommand = [
  process.execPath,
  mockAgent,
  "--workspace",
  "{{workspace_root}}",
  "--context",
  "{{context_pack_path}}",
];

function runStartFor(runtime: string, workspace: string): RunStartCommand {
  return {
    kind: "command",
    id: "cmd_1",
    idempotency_key: "run_1:start",
    type: "run.start",
    payload: {
      run_id: "run_1",
      task_id: "task_1",
      agent_instance_id: "ai_1",
      runtime,
      workspace: { root: workspace },
      context_pack: { id: "ctx_1", uri: "inline" },
      policy_snapshot: { filesystem_write_scope: [workspace], requires_approval: [] },
      artifact_rules: { paths: ["*.patch"] },
    },
  };
}

function isRunEvent(m: NodeToServerMessage): m is RunEventMessage {
  return m.kind === "run.event";
}
function isAck(m: NodeToServerMessage): m is CommandAck {
  return m.kind === "command.ack";
}

describe("runtime presets", () => {
  it("passes the same node-local bootstrap choice to both runtime presets", () => {
    const token = Object.freeze({}) as PreparedProductBootstrapGit,
      create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({ allowedRoots: ["/ws"], initializeRepository: true, productBootstrapGit: token });
      claudeCodeRuntime({ allowedRoots: ["/ws"], initializeRepository: true, productBootstrapGit: token });
      for (const [options] of create.mock.calls) {
        expect(options.productBootstrapGit).toBe(token);
        expect(options.initializeRepository).toBe(true);
      }
    } finally {
      create.mockRestore();
    }
  });
  it("pages the complete author and reviewer context while preserving ordinary file-based prompts", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({ allowedRoots: ["/ws"] });
      claudeCodeRuntime({ allowedRoots: ["/ws"] });
      for (const [options] of create.mock.calls) {
        for (const argv of [options.productCommand!, options.reviewCommand!]) {
          const prompt = argv.find((arg) => arg.startsWith("First call mcp__artoo_workspace__context"));
          expect(prompt).toContain("offset:0 and limit:4096");
          expect(prompt).toContain("artoo-context-text-page.v1");
          expect(prompt).toContain("every page through eof:true");
          expect(prompt).toContain("first checksum as expected_checksum");
          expect(prompt).toContain("same checksum and size");
          expect(prompt).toContain("never guess omitted instructions");
          expect(prompt).not.toContain("Read the file {{context_pack_path}}");
        }
        for (const argv of [options.command, options.discussionCommand!]) {
          expect(
            argv.some((arg) =>
              arg.startsWith("Read the file {{context_pack_path}}. If its payload contains conversation"),
            ),
          ).toBe(true);
          expect(argv.join(" ")).not.toContain("artoo-context-text-page.v1");
        }
      }
    } finally {
      create.mockRestore();
    }
  });

  it("explains final evidence timing to authors and both review paths without changing manual prompts", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({ allowedRoots: ["/ws"] });
      claudeCodeRuntime({ allowedRoots: ["/ws"] });
      for (const [options] of create.mock.calls) {
        for (const argv of [options.productCommand!, options.readOnlyCommand!, options.reviewCommand!]) {
          const prompt = argv.find((arg) => arg.startsWith("First call mcp__artoo_workspace__context"));
          expect(prompt).toContain(PRODUCT_VERIFICATION_LIFECYCLE_GUIDANCE);
          expect(prompt).toContain("preview evidence is diagnostic, not final acceptance");
          expect(prompt).toContain("Missing coverage remains missing");
        }
        for (const argv of [options.command, options.discussionCommand!]) {
          expect(argv.join(" ")).not.toContain(PRODUCT_VERIFICATION_LIFECYCLE_GUIDANCE);
        }
      }
    } finally {
      create.mockRestore();
    }
  });

  it("gives product authors only scoped workspace and research tools without changing ordinary commands", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      claudeCodeRuntime({ allowedRoots: ["/ws"], trustedExecution: true });
      const options = create.mock.calls[0]![0],
        command = options.productCommand!;
      expect(options.command).toContain("bypassPermissions");
      expect(command).toEqual(
        expect.arrayContaining(["--permission-mode", "dontAsk", "--strict-mcp-config", "{{workspace_tools_mcp_path}}"]),
      );
      expect(command[command.indexOf("--tools") + 1]).toBe("");
      const allowed = command[command.indexOf("--allowedTools") + 1]!.split(",");
      expect(allowed).toEqual(
        ["context", "list", "read", "mkdir", "write", "edit", "remove", "verify", "read_evidence", "read_input"].map(
          (name) => `mcp__artoo_workspace__${name}`,
        ),
      );
      expect(options.reviewCommand![options.reviewCommand!.indexOf("--allowedTools") + 1]).toBe(
        "mcp__artoo_workspace__context,mcp__artoo_workspace__read_evidence",
      );
      expect(options.reviewCommand![options.reviewCommand!.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
      expect(command).not.toContain("bypassPermissions");
      for (const argv of [command, options.discussionCommand!]) {
        expect(argv).toEqual(
          expect.arrayContaining(["--setting-sources", "user", "--disable-slash-commands", "--no-session-persistence"]),
        );
        expect(JSON.parse(argv[argv.indexOf("--settings") + 1]!)).toMatchObject({
          disableAllHooks: true,
          disableClaudeAiConnectors: true,
        });
      }
      claudeCodeRuntime({ allowedRoots: ["/ws"], command: mockCommand });
      expect(create.mock.calls[1]![0].productCommand).toBeUndefined();
    } finally {
      create.mockRestore();
    }
  });
  it("wires opt-in broker tools for actual coding presets while keeping read-only discussions restricted", () => {
    const root = mkdtempSync(join(tmpdir(), "artoo-research-runtime-")),
      workspace = join(root, "workspace");
    mkdirSync(workspace);
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      const options = {
        allowedRoots: [workspace],
        research: { receiptDirectory: join(root, "receipts"), braveApiKeyEnv: "LOCAL_RESEARCH_KEY" },
        initializeRepository: true,
      };
      expect(codexRuntime(options).capabilities).toContain("research.web");
      expect(claudeCodeRuntime(options).capabilities).toContain("research.web");
      const codex = create.mock.calls[0]![0],
        claude = create.mock.calls[1]![0];
      expect(codex.command.join(" ")).toContain("mcp_servers.artoo_research.command");
      expect(codex.command.join(" ")).toContain("{{research_config_json}}");
      expect(codex.productCommand!.join(" ")).toContain("{{workspace_tools_config_json}}");
      expect(codex.productCommand!.join(" ")).toContain("mcp_servers.artoo_workspace.tool_timeout_sec=960");
      expect(codex.productCommand!.join(" ")).toContain("mcp__artoo_workspace__verify");
      expect(codex.productCommand!.join(" ")).toContain("{{research_config_json}}");
      const approvalSettings = codex.productCommand!.filter((arg) => arg.includes(".approval_mode="));
      expect(approvalSettings).toEqual([
        ...["context", "list", "read", "mkdir", "write", "edit", "remove", "verify", "read_evidence", "read_input"].map(
          (name) => `mcp_servers.artoo_workspace.tools.${name}.approval_mode="approve"`,
        ),
        ...["fetch", "search"].map((name) => `mcp_servers.artoo_research.tools.${name}.approval_mode="approve"`),
      ]);
      expect(codex.productCommand).toContain(
        'mcp_servers.artoo_workspace.enabled_tools=["context","list","read","mkdir","write","edit","remove","verify","read_evidence","read_input"]',
      );
      expect(codex.readOnlyCommand).toContain(
        'mcp_servers.artoo_workspace.enabled_tools=["context","list","read","read_evidence","read_input"]',
      );
      expect(claude.readOnlyCommand![claude.readOnlyCommand!.indexOf("--allowedTools") + 1]).toContain(
        "mcp__artoo_workspace__read_input",
      );
      expect(claude.readOnlyCommand![claude.readOnlyCommand!.indexOf("--tools") + 1]).toBe("");
      expect(codex.reviewCommand).toContain('mcp_servers.artoo_workspace.enabled_tools=["context","read_evidence"]');
      expect(codex.reviewCommand!.filter((arg) => arg.includes(".approval_mode="))).toEqual(
        ["context", "read_evidence"].map((name) => `mcp_servers.artoo_workspace.tools.${name}.approval_mode="approve"`),
      );
      expect(codex.productCommand).toContain('mcp_servers.artoo_research.enabled_tools=["fetch","search"]');
      expect(codex.productCommand).toContain('mcp_servers.artoo_workspace.default_tools_approval_mode="prompt"');
      expect(codex.productCommand).toContain('mcp_servers.artoo_research.default_tools_approval_mode="prompt"');
      expect(codex.command.join(" ")).not.toContain(".approval_mode=");
      expect(codex.discussionCommand!.join(" ")).not.toContain(".approval_mode=");
      expect(codex.command.join(" ")).not.toContain("mcp_servers.artoo_workspace");
      expect(codex.discussionCommand!.join(" ")).not.toContain("mcp_servers");
      expect(claude.command).toEqual(
        expect.arrayContaining([
          "--mcp-config",
          "{{research_mcp_path}}",
          "mcp__artoo_research__fetch,mcp__artoo_research__search",
        ]),
      );
      expect(claude.discussionCommand).toContain("mcp__*");
      expect(codex.initializeRepository).toBe(true);
      expect(codexRuntime({ ...options, command: mockCommand }).capabilities).not.toContain("research.web");
    } finally {
      create.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("uses the configured program and Responses provider for tasks and read-only discussions without putting a key in argv", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({
        allowedRoots: ["/ws"],
        codex: {
          binaryPath: process.execPath,
          model: 'model-"quoted"',
          baseUrl: "http://127.0.0.1:18181/v1",
          apiKeyEnv: "ARTOO_CODEX_PROVIDER_KEY",
        },
      });
      const options = create.mock.calls[0]![0];
      for (const argv of [options.command, options.productCommand!, options.discussionCommand!]) {
        expect(argv[0]).toBe(process.execPath);
        expect(argv).toEqual(
          expect.arrayContaining([
            "--json",
            "--ephemeral",
            'model_provider="artoo_desktop"',
            'model_providers.artoo_desktop.wire_api="responses"',
            'model_providers.artoo_desktop.env_key="ARTOO_CODEX_PROVIDER_KEY"',
            `model=${JSON.stringify('model-"quoted"')}`,
          ]),
        );
      }
      expect(options.command).toContain("workspace-write");
      expect(options.productCommand).toContain("read-only");
      expect(options.productCommand).not.toContain("workspace-write");
      expect(options.discussionCommand).toContain("read-only");
      expect(options.discussionCommand).not.toContain("workspace-write");
      expect(options.outputFormat).toBe("codex-json");
      codexRuntime({ allowedRoots: ["/ws"], codex: { model: "test", baseUrl: "https://example.test/v1" } });
      expect(create.mock.calls[1]![0].command.some((arg) => arg.includes("env_key"))).toBe(false);
    } finally {
      create.mockRestore();
    }
  });
  it("uses real CLI read-only controls for planning discussions even on a trusted node", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({ allowedRoots: ["/ws"], trustedExecution: true });
      claudeCodeRuntime({ allowedRoots: ["/ws"], trustedExecution: true });
      const codex = create.mock.calls[0]![0];
      const claude = create.mock.calls[1]![0];
      expect(codex.discussionCommand).toEqual(expect.arrayContaining(["exec", "--json", "-s", "read-only"]));
      expect(codex.discussionCommand).not.toContain("workspace-write");
      expect(claude.discussionCommand).toEqual(
        expect.arrayContaining([
          "--permission-mode",
          "dontAsk",
          "--tools",
          "Read,Glob,Grep",
          "--disallowedTools",
          "mcp__*",
          "--disable-slash-commands",
        ]),
      );
      expect(claude.discussionCommand).not.toContain("bypassPermissions");
      codexRuntime({ allowedRoots: ["/ws"], command: mockCommand });
      expect(create.mock.calls[2]![0].discussionCommand).toBeUndefined();
      expect(create.mock.calls[2]![0].productCommand).toBeUndefined();
    } finally {
      create.mockRestore();
    }
  });

  it("declares codex + claude-code runtimes with capability tags", () => {
    const registry = createAdapterRegistry([
      codexRuntime({ allowedRoots: ["/ws"] }),
      claudeCodeRuntime({ allowedRoots: ["/ws"] }),
    ]);
    expect(registry.runtimes()).toEqual([
      { runtime: "codex", capabilities: ["code.read", "code.modify", "code.review", "test.run"] },
      { runtime: "claude-code", capabilities: ["code.read", "code.modify", "code.review", "test.run"] },
    ]);
  });

  it.each(["codex", "claude-code", "agy", "copilot", "grok"])(
    "routes a workspace run.start to the registered %s preset with an artifact",
    async (runtime) => {
      const workspace = mkdtempSync(join(tmpdir(), "artoo-rt-"));
      try {
        const registry = createAdapterRegistry([
          codexRuntime({ allowedRoots: [workspace], command: mockCommand }),
          claudeCodeRuntime({ allowedRoots: [workspace], command: mockCommand }),
          agyRuntime({ allowedRoots: [workspace], command: mockCommand }),
          copilotRuntime({ allowedRoots: [workspace], command: mockCommand }),
          grokRuntime({ allowedRoots: [workspace], command: mockCommand }),
        ]);
        const channel = createInProcessChannel();
        const client = createNodeClient({ nodeId: "computer_1", transport: channel.node, registry });
        client.start();

        const received: NodeToServerMessage[] = [];
        const done = new Promise<void>((resolve) => {
          channel.serverTransport.subscribe((m) => {
            received.push(m);
            if (isRunEvent(m) && m.event.type === "run.lifecycle" && m.event.payload.phase === "completed") {
              resolve();
            }
          });
        });

        await channel.serverTransport.send(runStartFor(runtime, workspace));
        await done;
        await client.stop();

        expect(received.filter(isAck)[0]).toMatchObject({ status: "accepted" });
        const runEvents = received.filter(isRunEvent);
        expect(runEvents.some((e) => e.event.type === "artifact.created")).toBe(true);
        expect(runEvents.at(-1)?.event).toMatchObject({ type: "run.lifecycle", payload: { phase: "completed" } });
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each(["agy", "copilot", "grok"])(
    "rejects %s workspace starts without both local and server authorization",
    async (runtime) => {
      const workspace = mkdtempSync(join(tmpdir(), "artoo-scope-"));
      const resolveCommand = vi.fn(() => [process.execPath]);
      const adapter = processAdapter.createProcessAdapter({
        runtimeId: runtime,
        allowedRoots: [workspace],
        command: mockCommand,
        discussionCommand: mockCommand,
        resolveCommand,
      });
      const registry = createAdapterRegistry([{ runtime, adapter }]);
      const channel = createInProcessChannel();
      const client = createNodeClient({
        nodeId: "computer_1",
        transport: channel.node,
        registry,
        workspace: { allowedRoots: [workspace] },
      });
      const received: NodeToServerMessage[] = [];
      channel.serverTransport.subscribe((message) => received.push(message));
      client.start();
      try {
        for (const [scenario, access, root, scope] of [
          ["no_write_scope", "workspace_rw", workspace, []],
          ["outside_root", "readonly", tmpdir(), []],
          ["conflicting_scope", "readonly", workspace, [workspace]],
        ] as const) {
          const command = runStartFor(runtime, root);
          command.id = `cmd_${scenario}`;
          command.payload.run_id = `run_${scenario}`;
          command.idempotency_key = `${command.payload.run_id}:start`;
          command.payload.execution_config = { version: 1, workspace_access: access };
          command.payload.policy_snapshot.filesystem_write_scope = [...scope];
          await channel.serverTransport.send(command);
          await vi.waitFor(() =>
            expect(received.filter(isAck)).toContainEqual(
              expect.objectContaining({
                command_id: command.id,
                status: "rejected",
                error_code: "process_start_failed",
              }),
            ),
          );
        }
        expect(resolveCommand).not.toHaveBeenCalled();
        expect(readdirSync(workspace)).toEqual([]);
      } finally {
        await client.stop();
        rmSync(workspace, { recursive: true, force: true });
      }
    },
  );

  it("limits Grok Build to local file tools, with no edits in the read-only preset", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      const binaryPath = "C:\\Local Tools\\grok.exe";
      const grok = grokRuntime({ allowedRoots: ["/ws"], grok: { binaryPath } });
      expect(grok.capabilities).toEqual(["code.read", "code.modify", "code.review"]);
      const options = create.mock.calls[0]![0];
      expect(options.outputFormat).toBe("grok-json");
      for (const argv of [options.command, options.discussionCommand!]) {
        expect(argv.slice(0, 4)).toEqual([binaryPath, "--prompt-file", "{{context_pack_path}}", "--verbatim"]);
        expect(argv).toEqual(
          expect.arrayContaining(["--no-auto-update", "--rules", "--output-format", "streaming-json"]),
        );
        expect(argv.slice(-4)).toEqual(["--deny", "MCPTool(*)", "--deny", "Bash"]);
        expect(argv).not.toContain("--yolo");
      }
      expect(options.command.slice(-8, -4)).toEqual([
        "--tools",
        "read_file,grep,list_dir,search_replace,write",
        "--permission-mode",
        "acceptEdits",
      ]);
      expect(options.discussionCommand!.slice(-8, -4)).toEqual([
        "--tools",
        "read_file,grep,list_dir",
        "--permission-mode",
        "dontAsk",
      ]);
      const execution = { workspaceAccess: "readonly", mode: "run" } as const;
      expect(options.buildExecutionArgs!(execution)).toEqual([]);
      expect(
        options.buildExecutionArgs!({
          ...execution,
          executionConfig: { version: 1, model: "grok-fixture", thinking_effort: "high" },
        }),
      ).toEqual(["--model", "grok-fixture", "--reasoning-effort", "high"]);
    } finally {
      create.mockRestore();
    }
  });

  it("declares copilot and agy Tier-2 presets with matching baseline capabilities and verified CLI flags", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      const copilot = copilotRuntime({ allowedRoots: ["/ws"], copilot: { binaryPath: "C:\\Tools\\copilot.exe" } });
      const agy = agyRuntime({ allowedRoots: ["/ws"], agy: { binaryPath: "C:\\Tools\\agy.exe" } });

      expect(copilot.runtime).toBe("copilot");
      expect(copilot.capabilities).toEqual(["code.read", "code.modify", "code.review", "test.run"]);
      expect(agy.runtime).toBe("agy");
      expect(agy.capabilities).toEqual(["code.read", "code.modify", "code.review", "test.run"]);

      const copilotOpts = create.mock.calls[0]![0];
      expect(copilotOpts.command[0]).toBe("C:\\Tools\\copilot.exe");
      expect(copilotOpts.command).toEqual(
        expect.arrayContaining([
          "-p",
          "-C",
          "{{workspace_root}}",
          "--output-format",
          "json",
          "--stream",
          "on",
          "--no-ask-user",
          "--no-auto-update",
          "--no-color",
          "--trust-folder",
          "--allow-all-tools",
        ]),
      );
      expect(copilotOpts.command).not.toContain("--allow-all-paths");
      expect(copilotOpts.command).not.toContain("--yolo");
      expect(copilotOpts.discussionCommand).toEqual(expect.arrayContaining(["--deny-tool=shell", "--deny-tool=write"]));
      expect(copilotOpts.discussionCommand).not.toContain("--allow-all-tools");
      expect(copilotOpts.outputFormat).toBe("copilot-json");

      const agyOpts = create.mock.calls[1]![0];
      expect(agyOpts.command[0]).toBe("C:\\Tools\\agy.exe");
      expect(agyOpts.command).toEqual(
        expect.arrayContaining([
          "-p",
          "--output-format",
          "stream-json",
          "--disable-slash-commands",
          "--dangerously-skip-permissions",
        ]),
      );
      expect(agyOpts.discussionCommand).toEqual(
        expect.arrayContaining(["-p", "--output-format", "stream-json", "--mode", "plan"]),
      );
      expect(agyOpts.discussionCommand).not.toContain("--disable-slash-commands");
      expect(agyOpts.discussionCommand).not.toContain("--dangerously-skip-permissions");
      expect(agyOpts.outputFormat).toBe("agy-json");
    } finally {
      create.mockRestore();
    }
  });

  it("injects model and thinking_effort flags safely per runtime and fails closed on invalid combinations", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      codexRuntime({ allowedRoots: ["/ws"], codex: { model: "custom-model", baseUrl: "http://127.0.0.1:8080/v1" } });
      claudeCodeRuntime({ allowedRoots: ["/ws"], claude: { permissionMode: "acceptEdits" } });
      copilotRuntime({ allowedRoots: ["/ws"] });
      agyRuntime({ allowedRoots: ["/ws"] });

      const [codexOpts, claudeOpts, copilotOpts, agyOpts] = create.mock.calls.map((c) => c[0]);

      // Codex
      expect(codexOpts!.executionArgsPlacement).toBe("before_last");
      expect(
        codexOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "custom-model", thinking_effort: "xhigh" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toEqual(["-c", 'model="custom-model"', "-c", 'model_reasoning_effort="xhigh"']);
      expect(() =>
        codexOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "other-model" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toThrow(/conflicts with local custom Responses API/);

      // Claude Code
      expect(claudeOpts!.command).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"]));
      expect(
        claudeOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "claude-sonnet-4.6", thinking_effort: "high" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toEqual(["--model", "claude-sonnet-4.6", "--effort", "high"]);
      expect(() =>
        claudeOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, thinking_effort: "xhigh" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toThrow(/does not support thinking_effort 'xhigh'/);

      // Copilot
      expect(
        copilotOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "gpt-6.1-sol", thinking_effort: "medium" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toEqual(["--model", "gpt-6.1-sol", "--reasoning-effort", "medium"]);
      expect(() =>
        copilotOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "auto", thinking_effort: "low" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toThrow(/does not support thinking_effort/);

      // Antigravity (agy)
      expect(
        agyOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "gemini-4-neon", thinking_effort: "high" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toEqual(["--model", "gemini-4-neon", "--effort", "high"]);
      expect(
        agyOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "gemini-4-neon-high", thinking_effort: "high" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toEqual(["--model", "gemini-4-neon-high"]);
      expect(() =>
        agyOpts!.buildExecutionArgs!({
          executionConfig: { version: 1, model: "gemini-4-neon-high", thinking_effort: "low" },
          workspaceAccess: "workspace_rw",
          mode: "run",
        }),
      ).toThrow(/conflicts with thinking_effort 'low'/);
    } finally {
      create.mockRestore();
    }
  });

  it("renders Agent Role & Instructions section in context pack text without leaking node authority", () => {
    const rendered = renderContextPack({
      runId: "run_ctx",
      taskId: "task_ctx",
      agentInstanceId: "ai_ctx",
      runtime: "agy",
      workspaceRoot: "/ws",
      runStart: {
        run_id: "run_ctx",
        task_id: "task_ctx",
        agent_instance_id: "ai_ctx",
        runtime: "agy",
        workspace: { root: "/ws" },
        context_pack: {
          id: "ctx_1",
          payload: {
            agent_configuration: {
              version: 1,
              agent_id: "agent_ui",
              revision: 2,
              role: "UI/UX Design & Frontend Styling",
              description: "Crafts clean layouts",
              instructions: "Use accessible contrast and responsive CSS.",
            },
            task: { id: "task_ctx", title: "Design header", description: "Update nav", acceptance_criteria: [] },
            project: { id: "p1", name: "Proj", default_workspace: null },
            workspace: { root: "/ws", file_scope: [] },
            policy: { filesystem_write_scope: [], requires_approval: [] },
            memory: { task_summary: null, project_notes: [] },
            artifacts: { expected: [] },
          },
        },
        policy_snapshot: { filesystem_write_scope: [], requires_approval: [] },
        artifact_rules: { paths: [] },
      },
    });
    expect(rendered).toContain("## Agent Role & Instructions");
    expect(rendered).toContain("role: UI/UX Design & Frontend Styling");
    expect(rendered).toContain("description: Crafts clean layouts");
    expect(rendered).toContain("Use accessible contrast and responsive CSS.");
    expect(rendered.indexOf("## Agent Role & Instructions")).toBeLessThan(rendered.indexOf("## Task"));
  });

  it("routes execution_config.workspace_access === 'readonly' to discussionCommand and injects extra argv", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "artoo-exec-cfg-"));
    try {
      const adapter = processAdapter.createProcessAdapter({
        runtimeId: "codex",
        command: [
          process.execPath,
          "-e",
          "process.stdout.write('RW:' + JSON.stringify(process.argv.slice(1)) + '\\n')",
          "--",
        ],
        discussionCommand: [
          process.execPath,
          "-e",
          "process.stdout.write('RO:' + JSON.stringify(process.argv.slice(1)) + '\\n')",
          "--",
        ],
        buildExecutionArgs: ({ executionConfig }) => (executionConfig?.model ? ["--model", executionConfig.model] : []),
        allowedRoots: [workspace],
        outputFormat: "plain",
      });
      const baseStart = runStartFor("codex", workspace).payload;
      const roHandle = await adapter.start({
        runId: "run_ro",
        taskId: "task_ro",
        agentInstanceId: "ai_1",
        runtime: "codex",
        workspaceRoot: workspace,
        runStart: {
          ...baseStart,
          run_id: "run_ro",
          execution_config: { version: 1, model: "gpt-6.1-sol", workspace_access: "readonly" },
        },
      });
      const roOut: string[] = [];
      for await (const ev of adapter.streamEvents(roHandle)) {
        if (ev.type === "run.output") roOut.push(ev.payload.text);
      }
      expect(roOut.join("\n")).toContain('RO:["--model","gpt-6.1-sol"]');

      const rwHandle = await adapter.start({
        runId: "run_rw",
        taskId: "task_rw",
        agentInstanceId: "ai_1",
        runtime: "codex",
        workspaceRoot: workspace,
        runStart: {
          ...baseStart,
          run_id: "run_rw",
          execution_config: { version: 1, model: "gpt-6.1-sol", workspace_access: "workspace_rw" },
        },
      });
      const rwOut: string[] = [];
      for await (const ev of adapter.streamEvents(rwHandle)) {
        if (ev.type === "run.output") rwOut.push(ev.payload.text);
      }
      expect(rwOut.join("\n")).toContain('RW:["--model","gpt-6.1-sol"]');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
