import { describe, expect, it } from "vitest";
import {
  MULTI_CLI_WORKSPACE_FEATURE_V1,
  RECOMMENDED_TEAM_PRESETS_V1,
  RUNTIME_EXECUTION_CONFIG_FEATURE_V1,
  RuntimeExecutionConfigV1Schema,
  RuntimeModelIdSchema,
  THINKING_EFFORT_LEVELS,
  ThinkingEffortSchema,
  WorkspaceAccessModeSchema,
  extractInstanceExecutionConfig,
  hasExplicitExecutionOverrides,
  normalizeRuntimeExecutionConfig,
} from "./runtime-execution.js";
import { CAPABILITIES } from "./capabilities.js";
import { RunStartPayloadSchema } from "./node-payloads.js";
import { LogicalAgentConfigurationV1Schema } from "./team-resources.js";
import { AssignRequestSchema, PatchAgentInstanceRequestSchema, ProvisionProjectTeamRequestSchema } from "./api.js";
import { CliDiscoveryEntryV1Schema } from "./cli-discovery.js";

describe("runtime-execution contracts (v1)", () => {
  it("exports versioned feature names, thinking effort enum, and safe model ID validation", () => {
    expect(RUNTIME_EXECUTION_CONFIG_FEATURE_V1).toBe("runtime-execution-config.v1");
    expect(MULTI_CLI_WORKSPACE_FEATURE_V1).toBe("multi-cli-workspace.v1");
    expect(THINKING_EFFORT_LEVELS).toEqual(["low", "medium", "high", "xhigh", "max"]);

    for (const level of THINKING_EFFORT_LEVELS) {
      expect(ThinkingEffortSchema.parse(level)).toBe(level);
    }
    expect(ThinkingEffortSchema.safeParse("ultra").success).toBe(false);

    expect(RuntimeModelIdSchema.parse("gpt-5.4")).toBe("gpt-5.4");
    expect(RuntimeModelIdSchema.parse("gemini-4-neon")).toBe("gemini-4-neon");
    expect(RuntimeModelIdSchema.parse("openai/gpt-5.3-codex:high")).toBe("openai/gpt-5.3-codex:high");
    expect(RuntimeModelIdSchema.parse("claude-sonnet-4.6@2026")).toBe("claude-sonnet-4.6@2026");

    // Reject shell/flag/control-char injection vectors
    for (const bad of ["", "   ", "-model", "--flag", "gpt;rm -rf /", "gpt\nid", "gpt 5", "$(whoami)"]) {
      expect(RuntimeModelIdSchema.safeParse(bad).success).toBe(false);
    }

    expect(WorkspaceAccessModeSchema.parse("readonly")).toBe("readonly");
    expect(WorkspaceAccessModeSchema.parse("workspace_rw")).toBe("workspace_rw");
    expect(WorkspaceAccessModeSchema.safeParse("admin").success).toBe(false);
  });

  it("validates RuntimeExecutionConfigV1 strictly and supports normalization/extraction helpers", () => {
    const cfg = RuntimeExecutionConfigV1Schema.parse({
      version: 1,
      model: "gpt-6.1-sol",
      thinking_effort: "xhigh",
      workspace_access: "workspace_rw",
    });
    expect(hasExplicitExecutionOverrides(cfg)).toBe(true);
    expect(extractInstanceExecutionConfig({ execution: cfg })).toEqual(cfg);
    expect(extractInstanceExecutionConfig({})).toBeNull();
    expect(extractInstanceExecutionConfig({ execution: { version: 2 } })).toBeNull();

    expect(hasExplicitExecutionOverrides({ version: 1, model: null, thinking_effort: null })).toBe(false);
    expect(normalizeRuntimeExecutionConfig({ model: null, thinking_effort: null })).toBeNull();
    expect(normalizeRuntimeExecutionConfig({ model: "gemini-4-neon", thinking_effort: "high" })).toEqual({
      version: 1,
      model: "gemini-4-neon",
      thinking_effort: "high",
    });

    expect(RuntimeExecutionConfigV1Schema.safeParse({ version: 2 }).success).toBe(false);
    expect(RuntimeExecutionConfigV1Schema.safeParse({ version: 1, unknown: true }).success).toBe(false);
  });

  it("ships curated RECOMMENDED_TEAM_PRESETS_V1 with valid capabilities matching Tier-2 baseline", () => {
    expect(RECOMMENDED_TEAM_PRESETS_V1.length).toBeGreaterThanOrEqual(1);
    const preset = RECOMMENDED_TEAM_PRESETS_V1[0]!;
    expect(preset.id).toBe("recommended_mvp_team_v1");
    expect(preset.members.map((m) => m.slot_id)).toEqual([
      "architect",
      "ui_designer",
      "coding_engineer",
      "code_reviewer",
    ]);
    const tier2Baseline = new Set(["code.read", "code.modify", "code.review", "test.run"]);
    for (const member of preset.members) {
      for (const cap of member.capabilities) {
        expect(CAPABILITIES).toContain(cap);
        expect(tier2Baseline.has(cap)).toBe(true);
      }
    }
    expect(preset.members[0]).toMatchObject({
      default_runtime: "codex",
      kind: "planner",
      execution_config: { version: 1, workspace_access: "readonly" },
    });
    expect(preset.members[1]).toMatchObject({
      default_runtime: "agy",
      kind: "coding",
      execution_config: { version: 1, workspace_access: "workspace_rw" },
    });
    expect(preset.members[2]).toMatchObject({
      default_runtime: "agy",
      kind: "coding",
      execution_config: { version: 1, workspace_access: "workspace_rw" },
    });
    expect(preset.members[3]).toMatchObject({
      default_runtime: "codex",
      kind: "reviewer",
      execution_config: { version: 1, workspace_access: "readonly" },
    });
  });

  it("preserves additive optional compatibility on RunStartPayload, LogicalAgentConfiguration, API requests, and cli_discovery", () => {
    const startWithConfig = RunStartPayloadSchema.parse({
      run_id: "run_1",
      task_id: "task_1",
      agent_instance_id: "ai_1",
      runtime: "agy",
      workspace: { root: "C:\\workspaces\\demo" },
      execution_config: {
        version: 1,
        model: "gemini-4-neon",
        thinking_effort: "high",
        workspace_access: "workspace_rw",
      },
      context_pack: { id: "cp_1", uri: "local://cp_1" },
      policy_snapshot: { filesystem_write_scope: ["C:\\workspaces\\demo"], requires_approval: [] },
      artifact_rules: { paths: ["*.patch"] },
    });
    expect(startWithConfig.execution_config?.model).toBe("gemini-4-neon");

    const logicalConfig = LogicalAgentConfigurationV1Schema.parse({
      version: 1,
      display_name: "Architect",
      kind: "planner",
      capabilities: ["code.read", "code.review"],
      role: "Architect",
      description: "System design",
      instructions: "Design carefully.",
      default_runtime: "codex",
      default_model: "gpt-6.1-sol",
      default_thinking_effort: "xhigh",
      default_workspace_access: "readonly",
    });
    expect(logicalConfig.default_thinking_effort).toBe("xhigh");

    expect(AssignRequestSchema.parse({ mode: "auto", model: "gpt-6.1-sol", thinking_effort: "high" })).toMatchObject({
      model: "gpt-6.1-sol",
      thinking_effort: "high",
    });

    expect(PatchAgentInstanceRequestSchema.safeParse({}).success).toBe(false);
    expect(
      PatchAgentInstanceRequestSchema.parse({
        execution_config: { version: 1, model: "gemini-4-neon", thinking_effort: "medium" },
      }).execution_config?.model,
    ).toBe("gemini-4-neon");

    expect(
      ProvisionProjectTeamRequestSchema.parse({
        members: [
          {
            computer_id: "comp_1",
            runtime: "agy",
            display_name: "UI Designer",
            role: "UI/UX",
            instructions: "Polish layouts",
            execution_config: {
              version: 1,
              model: "gemini-4-neon",
              thinking_effort: "medium",
              workspace_access: "workspace_rw",
            },
          },
        ],
      }).members,
    ).toHaveLength(1);

    // Tier-2 copilot/agy existing_runtime accepted while preserving tier1_readonly rejection for existing_runtime
    expect(
      CliDiscoveryEntryV1Schema.safeParse({
        id: "agy",
        display_name: "Antigravity CLI",
        runtime_tier: "tier2_workspace_rw",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "1.5.25",
        reason_code: "existing_runtime",
        reason: "Registered workspace runtime",
        can_verify: false,
        can_dispatch: true,
      }).success,
    ).toBe(true);
    expect(
      CliDiscoveryEntryV1Schema.safeParse({
        id: "copilot",
        display_name: "GitHub Copilot CLI",
        runtime_tier: "tier1_readonly",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "1.0.117",
        reason_code: "existing_runtime",
        reason: "Mismatch tier",
        can_verify: false,
        can_dispatch: true,
      }).success,
    ).toBe(false);
    expect(
      CliDiscoveryEntryV1Schema.safeParse({
        id: "gemini",
        display_name: "Gemini CLI",
        runtime_tier: "tier2_workspace_rw",
        install_status: "installed",
        execution_status: "existing_runtime",
        version: "1.0.0",
        reason_code: "existing_runtime",
        reason: "Not allowed",
        can_verify: false,
        can_dispatch: true,
      }).success,
    ).toBe(false);
  });
});
