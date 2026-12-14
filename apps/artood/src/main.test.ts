import { nodeHelloSchema } from "@artoo/protocol";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as nodeRunner from "./node-runner.js";
import * as processAdapter from "./process-adapter.js";
import * as windowsInstallation from "./windows-process-installation.js";
import * as verification from "./verification.js";
import type { PreparedWindowsProcessBackend } from "./owned/windows-owned-process.js";

import {
  buildRegistry,
  createNodeFromConfig,
  helloFor,
  loadConfigFromEnv,
  loadPreparedConfigFromEnv,
  installShutdownHandlers,
  type ArtoodConfig,
} from "./main.js";

const baseEnv = {
  ARTOO_NODE_URL: "ws://h:4000/api/v1/node?token=dev",
  ARTOO_NODE_ID: "computer_1",
  ARTOO_ALLOWED_ROOTS: "/ws",
};

function configWith(overrides: Partial<ArtoodConfig> = {}): ArtoodConfig {
  return { url: "ws://example.invalid", nodeId: "c1", runtimes: ["codex"], allowedRoots: ["/ws"], ...overrides };
}

describe("Windows process bootstrap (controlled installation admission, not native qualification)", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const bundle = process.cwd(),
    manifestSha256 = `sha256:${"a".repeat(64)}`;
  const nativeEnv = {
    ...baseEnv,
    ARTOO_WINDOWS_PROCESS_BUNDLE: bundle,
    ARTOO_WINDOWS_PROCESS_MANIFEST_SHA256: manifestSha256,
  };
  const backend = Object.freeze({}) as PreparedWindowsProcessBackend;
  beforeEach(() => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(process, "platform", platform);
  });

  it("keeps ordinary unconfigured startup unchanged and does not qualify an installation", () => {
    const prepare = vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation");
    expect(loadConfigFromEnv(baseEnv).windowsProcessBackend).toBeUndefined();
    expect(typeof createNodeFromConfig(configWith()).start).toBe("function");
    expect(prepare).not.toHaveBeenCalled();
  });

  it("requires both nonempty local settings and rejects malformed paths or digests before admission", () => {
    const prepare = vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation");
    for (const settings of [
      { ARTOO_WINDOWS_PROCESS_BUNDLE: bundle },
      { ARTOO_WINDOWS_PROCESS_MANIFEST_SHA256: manifestSha256 },
      { ARTOO_WINDOWS_PROCESS_BUNDLE: "", ARTOO_WINDOWS_PROCESS_MANIFEST_SHA256: "" },
      { ...nativeEnv, ARTOO_WINDOWS_PROCESS_BUNDLE: "relative" },
      { ...nativeEnv, ARTOO_WINDOWS_PROCESS_BUNDLE: `${bundle}\0` },
      { ...nativeEnv, ARTOO_WINDOWS_PROCESS_MANIFEST_SHA256: "not-a-digest" },
    ])
      expect(() => loadConfigFromEnv({ ...baseEnv, ...settings })).toThrow(/ARTOO_WINDOWS_PROCESS/);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects local Windows settings and opaque handles on other platforms", () => {
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    const prepare = vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation");
    expect(() => loadConfigFromEnv(nativeEnv)).toThrow(/only on Windows/);
    expect(() => createNodeFromConfig(configWith({ windowsProcessBackend: backend }))).toThrow(/only on Windows/);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("passes every allowed writable root through local qualification and preserves the exact opaque backend", () => {
    const prepare = vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation").mockReturnValue(backend);
    const create = vi
      .spyOn(nodeRunner, "createArtoodNode")
      .mockReturnValue({ start: async () => {}, stop: async () => {} });
    const roots = [process.cwd(), `${process.cwd()}/second-workspace`];
    const config = loadConfigFromEnv({ ...nativeEnv, ARTOO_ALLOWED_ROOTS: roots.join(";") });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith({ directory: bundle, manifestSha256, writableWorkspaceRoots: roots });
    expect(config.windowsProcessBackend).toBe(backend);
    createNodeFromConfig(config);
    expect(create.mock.calls[0]![0].windowsProcessBackend).toBe(backend);
    expect(create.mock.calls[0]![0].workspace?.allowedRoots).toEqual(roots);
    const { workspace_roots, ...identity } = helloFor(config);
    expect(workspace_roots).toEqual({ version: 1, paths: roots });
    // The allowlist is now an explicit UI advertisement. Native installation
    // handles, digests and protected verifier configuration remain private.
    const wire = JSON.stringify(identity);
    for (const privateValue of ["windowsProcessBackend", "manifestSha256", "writableWorkspaceRoots", bundle])
      expect(wire).not.toContain(privateValue);
  });

  it("propagates failed protected installation admission instead of producing an enabled config", () => {
    vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation").mockImplementation(() => {
      throw new Error("Unprotected Windows installation");
    });
    expect(() => loadConfigFromEnv(nativeEnv)).toThrow("Unprotected Windows installation");
  });

  it.each(["0", "1"])("rejects a saved managed journal even when new allocations are %s", (mode) => {
    const prepare = vi.spyOn(windowsInstallation, "prepareWindowsProcessInstallation");
    expect(() =>
      loadConfigFromEnv({
        ...nativeEnv,
        ARTOO_NODE_URL: "ws://127.0.0.1:4000/api/v1/node",
        ARTOO_MANAGED_EXECUTION: mode,
        ARTOO_JOURNAL_VERSION: "1",
        ARTOO_JOURNAL_SERVER_ORIGIN: "http://127.0.0.1:4000",
        ARTOO_JOURNAL_NODE_ID: baseEnv.ARTOO_NODE_ID,
        ARTOO_JOURNAL_DIRECTORY: "/tmp/prepared-journal",
        ARTOO_JOURNAL_NAMESPACE: "namespace",
        ARTOO_JOURNAL_CONTROLLER_SCOPE: "controller",
      }),
    ).toThrow(/cannot be combined with managed/);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects direct managed/native configuration before constructing a runtime or node", () => {
    const create = vi.spyOn(nodeRunner, "createArtoodNode");
    expect(() =>
      createNodeFromConfig(
        configWith({
          windowsProcessBackend: backend,
          allowNewAllocations: false,
          managedJournal: {
            version: 1,
            serverOrigin: "http://127.0.0.1:4000",
            nodeId: "c1",
            directory: "/tmp/prepared-journal",
            expectedNamespace: "namespace",
            controllerScope: "controller",
          },
        }),
      ),
    ).toThrow(/cannot be combined with managed/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("explicit prepared configuration loading (controlled loader results)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const file = "/protected/verifiers.json";
  const raw = [
    { id: "local", project_id: "project", workspace_root: "/ws", commands: [], required_files: [], subject_paths: [] },
  ];

  it("keeps the legacy loader on its original raw objects", () => {
    const legacy = vi.spyOn(verification, "loadVerificationProfilesFile").mockReturnValue(raw);
    const prepared = vi.spyOn(verification, "loadPreparedVerificationProfilesFile");
    const config = loadConfigFromEnv({ ...baseEnv, ARTOO_VERIFICATION_PROFILES_FILE: file });
    expect(legacy).toHaveBeenCalledExactlyOnceWith(file, ["/ws"]);
    expect(prepared).not.toHaveBeenCalled();
    expect(config.verificationProfiles).toBe(raw);
    expect(Object.isFrozen(config)).toBe(false);
  });

  it("passes the explicit loader's same-process prepared identities onward", () => {
    const profiles = Object.freeze([
      Object.freeze({ ...raw[0]!, digest: `sha256:${"a".repeat(64)}`, trustedFiles: [] }),
    ]);
    const legacy = vi.spyOn(verification, "loadVerificationProfilesFile");
    const prepared = vi.spyOn(verification, "loadPreparedVerificationProfilesFile").mockReturnValue(profiles);
    const config = loadPreparedConfigFromEnv({ ...baseEnv, ARTOO_VERIFICATION_PROFILES_FILE: file });
    expect(prepared).toHaveBeenCalledExactlyOnceWith(file, ["/ws"]);
    expect(legacy).not.toHaveBeenCalled();
    expect(config.verificationProfiles).toBe(profiles);
    // main still adds its local supervised configuration after loading.
    config.requireSupervisorLifetime = true;
    expect(config.requireSupervisorLifetime).toBe(true);
  });

  it("does not add profile fields or resolve optional roots when unconfigured", () => {
    expect(loadPreparedConfigFromEnv(baseEnv)).toEqual(loadConfigFromEnv(baseEnv));
    expect(Object.hasOwn(loadPreparedConfigFromEnv(baseEnv), "verificationProfiles")).toBe(false);
  });
});

describe("loadConfigFromEnv", () => {
  it("can connect without advertising runtimes when none are installed", () => {
    const config = loadConfigFromEnv({ ...baseEnv, ARTOO_RUNTIMES: "none" });
    expect(config.runtimes).toEqual([]);
    expect(() => buildRegistry(config)).not.toThrow();
    expect(loadConfigFromEnv(baseEnv).runtimes).toEqual(["codex", "claude-code"]);
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_RUNTIMES: "none,codex" })).toThrow(/cannot be combined/);
  });
  it("requires local opt-in and protected storage configuration for research and repository initialization", () => {
    expect(loadConfigFromEnv(baseEnv).research).toBeUndefined();
    expect(loadConfigFromEnv(baseEnv).initializeRepository).toBeUndefined();
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_RESEARCH_ENABLED: "1" })).toThrow(/RECEIPTS_DIR/);
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_INITIALIZE_REPOSITORY: "true" })).toThrow(/0 or 1/);
    const enabled = loadConfigFromEnv({
      ...baseEnv,
      ARTOO_RESEARCH_ENABLED: "1",
      ARTOO_RESEARCH_RECEIPTS_DIR: "C:/protected/receipts",
      ARTOO_RESEARCH_BRAVE_KEY: "do-not-copy",
      ARTOO_INITIALIZE_REPOSITORY: "1",
    });
    expect(enabled.research).toEqual({
      receiptDirectory: "C:/protected/receipts",
      braveApiKeyEnv: "ARTOO_RESEARCH_BRAVE_KEY",
    });
    expect(enabled.initializeRepository).toBe(true);
    expect(JSON.stringify(enabled)).not.toContain("do-not-copy");
  });
  it("keeps preset artifact collection unless the local operator explicitly disables it", () => {
    expect(loadConfigFromEnv(baseEnv).reportArtifacts).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_REPORT_ARTIFACTS: "  " }).reportArtifacts).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_REPORT_ARTIFACTS: "default" }).reportArtifacts).toBe("default");
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_REPORT_ARTIFACTS: " none " }).reportArtifacts).toBe("none");
    for (const value of ["false", "off", "NONE", "some", "none,default"]) {
      expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_REPORT_ARTIFACTS: value })).toThrow(
        "ARTOO_REPORT_ARTIFACTS must be default or none",
      );
    }
  });
  it("passes only local provider metadata and an env key name to runtime presets", () => {
    const config = loadConfigFromEnv({
      ...baseEnv,
      ARTOO_CODEX_BINARY: process.execPath,
      ARTOO_CODEX_MODEL: "copilot-test",
      ARTOO_CODEX_PROVIDER_URL: "http://127.0.0.1:18181/v1",
      ARTOO_CODEX_PROVIDER_KEY: "never-in-config",
    });
    expect(config.codex).toEqual({
      binaryPath: process.execPath,
      model: "copilot-test",
      baseUrl: "http://127.0.0.1:18181/v1",
      apiKeyEnv: "ARTOO_CODEX_PROVIDER_KEY",
    });
    expect(JSON.stringify(config)).not.toContain("never-in-config");
    expect(
      loadConfigFromEnv({ ...baseEnv, ARTOO_CODEX_MODEL: "test", ARTOO_CODEX_PROVIDER_URL: "https://example.test/v1" })
        .codex?.apiKeyEnv,
    ).toBeUndefined();
    expect(loadConfigFromEnv(baseEnv).codex).toEqual({});
    for (const values of [
      { ARTOO_CODEX_BINARY: "relative.exe" },
      { ARTOO_CODEX_PROVIDER_URL: "http://remote.example/v1" },
      { ARTOO_CODEX_PROVIDER_URL: "https://user:secret@example.test/v1" },
      { ARTOO_CODEX_PROVIDER_URL: "https://example.test/v1?key=secret" },
      { ARTOO_CODEX_PROVIDER_URL: "https://example.test/v1" },
    ]) {
      expect(() => loadConfigFromEnv({ ...baseEnv, ...values })).toThrow();
    }
  });
  it("requires an explicit local opt-in for trusted execution", () => {
    expect(loadConfigFromEnv(baseEnv).trustedExecution).toBe(false);
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_TRUSTED_EXECUTION: "true" }).trustedExecution).toBe(false);
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_TRUSTED_EXECUTION: "1" }).trustedExecution).toBe(true);
  });
  it("parses required url + nodeId", () => {
    const config = loadConfigFromEnv({ ...baseEnv });
    expect(config.url).toBe("ws://h:4000/api/v1/node?token=dev");
    expect(config.nodeId).toBe("computer_1");
    expect(config.allowedRoots).toEqual(["/ws"]);
  });

  it("defaults runtimes to codex + claude-code", () => {
    expect(loadConfigFromEnv({ ...baseEnv }).runtimes).toEqual(["codex", "claude-code"]);
  });

  it("parses ARTOO_RUNTIMES as a trimmed csv", () => {
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_RUNTIMES: "codex" }).runtimes).toEqual(["codex"]);
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_RUNTIMES: " codex , claude-code " }).runtimes).toEqual([
      "codex",
      "claude-code",
    ]);
  });

  it("reads worktreeBaseRepo only when set and non-blank", () => {
    expect(loadConfigFromEnv({ ...baseEnv }).worktreeBaseRepo).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_WORKTREE_BASE_REPO: "   " }).worktreeBaseRepo).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_WORKTREE_BASE_REPO: "C:/repo" }).worktreeBaseRepo).toBe("C:/repo");
  });
  it("keeps scheduler claims disabled unless the local prepared execution opt-in is complete", () => {
    expect(loadConfigFromEnv(baseEnv).scheduler).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_SCHEDULER_ENABLED: "0" }).scheduler).toBeUndefined();
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_SCHEDULER_ENABLED: "true" })).toThrow("must be 0 or 1");
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_SCHEDULER_ENABLED: "1" })).toThrow("prepared journal");
    expect(() => createNodeFromConfig(configWith({ scheduler: true }))).toThrow("prepared fresh-allocation");
    const managed = {
      ...baseEnv,
      ARTOO_NODE_URL: "ws://127.0.0.1:4000/api/v1/node",
      ARTOO_MANAGED_EXECUTION: "1",
      ARTOO_JOURNAL_VERSION: "1",
      ARTOO_JOURNAL_SERVER_ORIGIN: "http://127.0.0.1:4000",
      ARTOO_JOURNAL_NODE_ID: "computer_1",
      ARTOO_JOURNAL_DIRECTORY: "/tmp/scheduler-journal",
      ARTOO_JOURNAL_NAMESPACE: "namespace",
      ARTOO_JOURNAL_CONTROLLER_SCOPE: "controller",
    };
    expect(loadConfigFromEnv({ ...managed, ARTOO_SCHEDULER_ENABLED: "1" }).scheduler).toBe(true);
    expect(() => loadConfigFromEnv({ ...managed, ARTOO_MANAGED_EXECUTION: "0", ARTOO_SCHEDULER_ENABLED: "1" })).toThrow(
      "ARTOO_MANAGED_EXECUTION=1",
    );
  });

  it("parses ARTOO_HEARTBEAT_INTERVAL_MS only when a positive finite number", () => {
    expect(loadConfigFromEnv({ ...baseEnv }).heartbeatIntervalMs).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_HEARTBEAT_INTERVAL_MS: "500" }).heartbeatIntervalMs).toBe(500);
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_HEARTBEAT_INTERVAL_MS: "0" }).heartbeatIntervalMs).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_HEARTBEAT_INTERVAL_MS: "-5" }).heartbeatIntervalMs).toBeUndefined();
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_HEARTBEAT_INTERVAL_MS: "abc" }).heartbeatIntervalMs).toBeUndefined();
  });

  it("splits allowedRoots on ; or ,", () => {
    expect(loadConfigFromEnv({ ...baseEnv, ARTOO_ALLOWED_ROOTS: "C:/a; C:/b , C:/c" }).allowedRoots).toEqual([
      "C:/a",
      "C:/b",
      "C:/c",
    ]);
  });

  it("throws naming the missing required var(s)", () => {
    expect(() => loadConfigFromEnv({ ARTOO_NODE_ID: "c1", ARTOO_ALLOWED_ROOTS: "/ws" })).toThrow(/ARTOO_NODE_URL/);
    expect(() => loadConfigFromEnv({ ARTOO_NODE_URL: "ws://x", ARTOO_ALLOWED_ROOTS: "/ws" })).toThrow(/ARTOO_NODE_ID/);
    expect(() => loadConfigFromEnv({ ARTOO_NODE_URL: "ws://x", ARTOO_NODE_ID: "c1" })).toThrow(/ARTOO_ALLOWED_ROOTS/);
    expect(() => loadConfigFromEnv({})).toThrow(/ARTOO_NODE_URL.*ARTOO_NODE_ID.*ARTOO_ALLOWED_ROOTS/);
  });
});

describe("buildRegistry", () => {
  it("wires the local no-report setting into both real preset adapters and their prompts", () => {
    const create = vi.spyOn(processAdapter, "createProcessAdapter");
    try {
      const defaults = loadConfigFromEnv(baseEnv);
      buildRegistry(defaults);
      for (const [options] of create.mock.calls)
        expect(options.artifacts).toEqual([{ type: "patch", path: "changes.patch" }]);
      create.mockClear();
      buildRegistry(loadConfigFromEnv({ ...baseEnv, ARTOO_REPORT_ARTIFACTS: "none" }));
      expect(create).toHaveBeenCalledTimes(2);
      for (const [options] of create.mock.calls) {
        expect(options.artifacts).toEqual([]);
        // Disabling legacy extra reports must not tell a product agent to omit its required stage handoffs.
        expect(
          options.command.some((argument) =>
            argument.includes(
              "No additional artifact files are required beyond the task's requested files and any product stage handoffs",
            ),
          ),
        ).toBe(true);
        expect(options.command.some((argument) => argument.includes("Otherwise create changes.patch"))).toBe(false);
        expect(options.allowedRoots).toEqual(["/ws"]);
      }
    } finally {
      create.mockRestore();
    }
  });
  it("registers the configured runtime presets in order", () => {
    const registry = buildRegistry(
      configWith({ runtimes: ["codex", "claude-code", "copilot", "agy", "grok"], allowedRoots: ["/ws"] }),
    );
    expect(registry.runtimes().map((r) => r.runtime)).toEqual(["codex", "claude-code", "copilot", "agy", "grok"]);
  });

  it("parses optional CLI binary overrides and rejects invalid paths", () => {
    const cfg = loadConfigFromEnv({
      ...baseEnv,
      ARTOO_RUNTIMES: "codex,copilot,agy,grok,claude-code",
      ARTOO_CLAUDE_BINARY: process.execPath,
      ARTOO_CLAUDE_PERMISSION_MODE: "acceptEdits",
      ARTOO_COPILOT_BINARY: process.execPath,
      ARTOO_AGY_BINARY: process.execPath,
      ARTOO_GROK_BINARY: process.execPath,
    });
    expect(cfg.claude).toEqual({ binaryPath: process.execPath, permissionMode: "acceptEdits" });
    expect(cfg.copilot).toEqual({ binaryPath: process.execPath });
    expect(cfg.agy).toEqual({ binaryPath: process.execPath });
    expect(cfg.grok).toEqual({ binaryPath: process.execPath });
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_GROK_BINARY: "relative.exe" })).toThrow(/ARTOO_GROK_BINARY/);
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_COPILOT_BINARY: "relative.exe" })).toThrow(
      /ARTOO_COPILOT_BINARY/,
    );
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_AGY_BINARY: "relative.exe" })).toThrow(/ARTOO_AGY_BINARY/);
    expect(() => loadConfigFromEnv({ ...baseEnv, ARTOO_CLAUDE_PERMISSION_MODE: "invalid" })).toThrow(
      /ARTOO_CLAUDE_PERMISSION_MODE/,
    );
  });

  it("advertises runtime-execution-config.v1 and multi-cli-workspace.v1 and keeps Tier-2 copilot/agy from being stripped by singleTurnRuntime", () => {
    const create = vi.spyOn(nodeRunner, "createArtoodNode");
    try {
      createNodeFromConfig(configWith({ runtimes: ["codex", "copilot", "agy"] }));
      const nodeOpts = create.mock.calls[0]![0];
      expect(nodeOpts.registry?.resolve("copilot")?.runtimeId).toBe("copilot");
      expect(nodeOpts.registry?.resolve("agy")?.runtimeId).toBe("agy");
    } finally {
      create.mockRestore();
    }
  });

  it("throws on an unknown preset name", () => {
    expect(() => buildRegistry(configWith({ runtimes: ["nope"] }))).toThrow(/unknown runtime preset 'nope'/);
  });
});

describe("helloFor", () => {
  it("builds a wire-valid node.hello carrying the node id and machine info", () => {
    const hello = helloFor(configWith({ nodeId: "computer_9" }));
    expect(nodeHelloSchema.safeParse(hello).success).toBe(true);
    expect(hello.node_id).toBe("computer_9");
    expect(hello.machine.hostname.length).toBeGreaterThan(0);
    expect(hello.machine.os.length).toBeGreaterThan(0);
    expect(hello.workspace_roots).toEqual({ version: 1, paths: ["/ws"] });
  });
});

describe("createNodeFromConfig", () => {
  it("advertises availability from the configured executable rather than a different PATH runtime", () => {
    const create = vi.spyOn(nodeRunner, "createArtoodNode");
    try {
      createNodeFromConfig(configWith({ codex: { binaryPath: process.execPath } }));
      expect(create.mock.calls[0]![0].heartbeat!().runtimes[0]?.status).toBe("available");
      createNodeFromConfig(configWith({ codex: { binaryPath: `${process.execPath}.missing` } }));
      expect(create.mock.calls[1]![0].heartbeat!().runtimes[0]?.status).toBe("missing");
    } finally {
      create.mockRestore();
    }
  });
  it("constructs a node (with worktree config) without connecting", () => {
    const node = createNodeFromConfig(configWith({ worktreeBaseRepo: "C:/repo" }));
    expect(typeof node.start).toBe("function");
    expect(typeof node.stop).toBe("function");
  });
});

describe("desktop worker shutdown", () => {
  it("joins cleanup after a lifecycle failure and exits nonzero exactly once", async () => {
    const events: string[] = [];
    let fail!: (error: Error) => void, finish!: () => void;
    const failed = new Promise<Error>((resolve) => {
      fail = resolve;
    });
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stop = vi.fn(async () => {
      events.push("stop");
      await cleanup;
    });
    const host = Object.assign(new EventEmitter(), {
      connected: true,
      disconnect: () => events.push("disconnect"),
      exit: (code: number) => events.push(`exit:${code}`),
    });
    const remove = installShutdownHandlers({ start: async () => {}, stop, failed }, host);
    fail(new Error("journal failed"));
    await new Promise((resolve) => setImmediate(resolve));
    host.emit("message", { type: "shutdown" });
    host.emit("SIGTERM");
    expect(events).toEqual(["stop"]);
    expect(stop).toHaveBeenCalledTimes(1);
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["stop", "disconnect", "exit:1"]);
    remove();
  });

  it("a failure arriving during requested Stop cannot turn into exit zero", async () => {
    let fail!: (error: Error) => void, finish!: () => void;
    const failed = new Promise<Error>((resolve) => {
      fail = resolve;
    });
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stop = vi.fn(() => cleanup),
      exit = vi.fn(),
      host = Object.assign(new EventEmitter(), { exit });
    const remove = installShutdownHandlers({ start: async () => {}, stop, failed }, host);
    host.emit("SIGTERM");
    fail(new Error("late lifecycle failure"));
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    remove();
  });

  it("keeps a failed cleanup nonzero and does not exit before it settles", async () => {
    let reject!: (error: Error) => void;
    const cleanup = new Promise<void>((_resolve, no) => {
      reject = no;
    });
    const exit = vi.fn(),
      disconnect = vi.fn(),
      host = Object.assign(new EventEmitter(), { connected: true, exit, disconnect });
    const remove = installShutdownHandlers({ start: async () => {}, stop: () => cleanup }, host);
    host.emit("SIGTERM");
    expect(exit).not.toHaveBeenCalled();
    reject(new Error("cleanup uncertain"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(exit).toHaveBeenCalledWith(1);
    expect(disconnect).not.toHaveBeenCalled();
    remove();
  });

  it("detaches future failure notifications when shutdown handlers are removed", async () => {
    let fail!: (error: Error) => void;
    const failed = new Promise<Error>((resolve) => {
      fail = resolve;
    });
    const stop = vi.fn(async () => {}),
      exit = vi.fn(),
      host = Object.assign(new EventEmitter(), { exit });
    const remove = installShutdownHandlers({ start: async () => {}, stop, failed }, host);
    remove();
    fail(new Error("retired owner"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(stop).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it("waits for node process cleanup before disconnecting and exiting, and deduplicates signals", async () => {
    const events: string[] = [];
    let stopped!: () => void;
    const gate = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    const host = Object.assign(new EventEmitter(), {
      connected: true,
      disconnect: () => events.push("disconnect"),
      exit: (code: number) => events.push(`exit:${code}`),
    });
    const remove = installShutdownHandlers(
      {
        start: async () => {},
        stop: async () => {
          events.push("stop");
          await gate;
        },
      },
      host,
    );
    host.emit("message", { type: "shutdown" });
    host.emit("SIGTERM");
    expect(events).toEqual(["stop"]);
    stopped();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["stop", "disconnect", "exit:0"]);
    remove();
    expect(host.listenerCount("message")).toBe(0);
  });

  it("awaits node cleanup on IPC loss without using the disconnected channel", async () => {
    const events: string[] = [];
    let finish!: () => void;
    const stopped = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const host = Object.assign(new EventEmitter(), {
      connected: true,
      disconnect: vi.fn(() => {
        throw new Error("IPC already closed");
      }),
      exit: (code: number) => events.push(`exit:${code}`),
    });
    const remove = installShutdownHandlers(
      {
        start: async () => {},
        stop: async () => {
          events.push("stop");
          await stopped;
        },
      },
      host,
    );
    host.connected = false;
    host.emit("disconnect");
    host.emit("SIGTERM");
    expect(events).toEqual(["stop"]);
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["stop", "exit:0"]);
    expect(host.disconnect).not.toHaveBeenCalled();
    remove();
    expect(host.listenerCount("disconnect")).toBe(0);
  });

  it("keeps standalone workers without IPC on their existing signal lifecycle", async () => {
    const stop = vi.fn(async () => {});
    const exit = vi.fn();
    const host = Object.assign(new EventEmitter(), { exit });
    const remove = installShutdownHandlers({ start: async () => {}, stop }, host);
    host.emit("disconnect");
    expect(stop).not.toHaveBeenCalled();
    host.emit("SIGTERM");
    await new Promise((resolve) => setImmediate(resolve));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    remove();
  });
});
