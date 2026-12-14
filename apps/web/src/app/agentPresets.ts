import {
  RECOMMENDED_TEAM_PRESETS_V1,
  THINKING_EFFORT_LEVELS,
  WORKSPACE_CAPABLE_CLI_IDS,
  extractInstanceExecutionConfig,
  type AgentInstance,
  type AgentRuntime,
  type Capability,
  type CliDiscoveryEntryV1,
  type DiscoverableCliId,
  type ProvisionTeamMemberRequest,
  type Run,
  type RuntimeExecutionConfigV1,
  type TeamPresetMemberV1,
  type TeamPresetV1,
  type ThinkingEffort,
  type WorkspaceAccessMode,
} from "@artoo/domain";

export const PRIMARY_CLI_RUNTIMES = WORKSPACE_CAPABLE_CLI_IDS;

export const RUNTIME_DISPLAY_LABELS: Record<string, string> = {
  codex: "Codex",
  agy: "Antigravity (agy)",
  grok: "Grok Build CLI",
  copilot: "GitHub Copilot",
  "claude-code": "Claude Code",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  cursor: "Cursor CLI",
  mock: "Mock",
};

export function runtimeDisplayName(runtime: string): string {
  return RUNTIME_DISPLAY_LABELS[runtime] ?? runtime;
}

export interface RuntimeModelGuide {
  /** Curated suggested model IDs shown in datalist / quick-pickers. Users can always type any valid custom ID. */
  suggestedModels: readonly string[];
  /** Effort levels supported cleanly by this CLI (empty/omitted falls back to THINKING_EFFORT_LEVELS). */
  supportedEfforts: readonly ThinkingEffort[];
  /** Human-readable note shown next to model/effort controls. */
  hint: string;
}

export const RUNTIME_MODEL_GUIDES: Record<string, RuntimeModelGuide> = {
  codex: {
    suggestedModels: [
      "gpt-5.4",
      "gpt-5.3-codex",
      "gpt-5.5",
      "gpt-6-sol",
      "gpt-6.1-sol",
      "gpt-6.2-sol",
      "gpt-6.2-astra",
    ],
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    hint: "Uses Codex CLI (-c model=... and -c model_reasoning_effort=...). Leave blank to use your local Codex default.",
  },
  agy: {
    suggestedModels: [
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-argon",
      "gemini-3.8-flash",
      "gemini-3.1-pro",
    ],
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    hint: "Uses Antigravity CLI (--model with base model IDs + --effort). Avoid adding effort suffixes when Thinking effort is set.",
  },
  grok: {
    suggestedModels: [],
    supportedEfforts: THINKING_EFFORT_LEVELS,
    hint: "Uses xAI Grok Build on Windows. Leave model and effort blank for CLI defaults. File tools only; no shell or MCP tools.",
  },
  copilot: {
    suggestedModels: ["gpt-5.4", "gpt-5.3-codex", "claude-sonnet-4.6", "gpt-6.1-sol"],
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    hint: "Uses GitHub Copilot CLI (--model / --reasoning-effort). Use a concrete model ID (not 'auto') when setting Thinking effort.",
  },
  "claude-code": {
    suggestedModels: ["claude-sonnet-4-5", "claude-opus-4-1"],
    supportedEfforts: ["low", "medium", "high", "max"],
    hint: "Compatible when Claude Code CLI is installed locally (--model / --effort).",
  },
};

export function modelGuideForRuntime(runtime: string): RuntimeModelGuide {
  return (
    RUNTIME_MODEL_GUIDES[runtime] ?? {
      suggestedModels: [],
      supportedEfforts: THINKING_EFFORT_LEVELS,
      hint: "Leave model and thinking effort blank to use the local CLI default.",
    }
  );
}

export function workspaceAccessLabel(access?: WorkspaceAccessMode | null): string {
  if (access === "readonly") return "Read-only";
  if (access === "workspace_rw") return "Workspace RW";
  return "Runtime default";
}

export function instanceExecutionConfig(
  instance: Pick<AgentInstance, "config" | "execution_config">,
): RuntimeExecutionConfigV1 | null {
  if (instance.execution_config) return instance.execution_config;
  return extractInstanceExecutionConfig(instance.config);
}

export function formatExecutionSummary(
  runtime: string,
  config?: RuntimeExecutionConfigV1 | null,
  fallback?: { modelName?: string | null; effortName?: string | null },
): string {
  const modelText = config?.model ?? fallback?.modelName ?? "CLI default";
  const effortText = config?.thinking_effort ?? fallback?.effortName ?? "default effort";
  const accessText = config?.workspace_access ? ` · ${workspaceAccessLabel(config.workspace_access)}` : "";
  return `${runtimeDisplayName(runtime)} · ${modelText} · ${effortText}${accessText}`;
}

export function runExecutionConfig(run: Run): RuntimeExecutionConfigV1 | null {
  return run.execution_config ?? null;
}

/**
 * Determine whether a runtime on a machine is restricted to legacy T17 single-turn
 * no-tools mode. Uses actual node-advertised runtime capabilities & discovery tier
 * rather than hardcoded runtime-ID blacklists so Tier-2 copilot/agy run full workspace work.
 */
export function isRestrictedSingleTurnRuntime(
  runtime: string,
  options?: {
    advertisedRuntime?: Pick<AgentRuntime, "capabilities" | "status">;
    discoveryEntry?: Pick<CliDiscoveryEntryV1, "execution_status" | "runtime_tier">;
  },
): boolean {
  const entry = options?.discoveryEntry;
  if (entry) {
    if (entry.execution_status === "existing_runtime" || entry.runtime_tier === "tier2_workspace_rw") {
      return false;
    }
    if (entry.execution_status === "ready_single_turn" || entry.runtime_tier === "tier1_readonly") {
      return true;
    }
  }
  const advertised = options?.advertisedRuntime;
  if (advertised) {
    if (advertised.capabilities.length > 0) return false;
    return runtime === "copilot" || runtime === "agy";
  }
  return runtime === "copilot" || runtime === "agy";
}

export interface EditableTeamSlot {
  slot_id: string;
  enabled: boolean;
  display_name: string;
  kind: TeamPresetMemberV1["kind"];
  runtime: string;
  fallback_runtimes: readonly DiscoverableCliId[];
  role: string;
  description: string;
  instructions: string;
  capabilities: Capability[];
  model: string;
  thinking_effort: ThinkingEffort | "";
  workspace_access: WorkspaceAccessMode;
}

export function getRecommendedTeamPreset(presets?: readonly TeamPresetV1[]): TeamPresetV1 {
  const source = presets && presets.length > 0 ? presets : RECOMMENDED_TEAM_PRESETS_V1;
  return source[0]!;
}

/**
 * Create editable slots from a preset, keeping recommended runtimes visible
 * (and flagging missing local CLIs in the UI so users can swap in 1 click).
 */
export function createEditableSlotsFromPreset(
  preset: TeamPresetV1 = getRecommendedTeamPreset(),
  availableRuntimes?: readonly string[],
): EditableTeamSlot[] {
  const available = availableRuntimes && availableRuntimes.length > 0 ? new Set(availableRuntimes) : null;
  return preset.members.map((member) => {
    const preferred = member.default_runtime;
    const resolvedRuntime =
      !available || available.has(preferred)
        ? preferred
        : (member.fallback_runtimes.find((candidate) => available.has(candidate)) ?? preferred);
    return {
      slot_id: member.slot_id,
      enabled: true,
      display_name: member.display_name,
      kind: member.kind,
      runtime: resolvedRuntime,
      fallback_runtimes: member.fallback_runtimes,
      role: member.role,
      description: member.description,
      instructions: member.instructions,
      capabilities: [...member.capabilities],
      model: resolvedRuntime === preferred ? (member.execution_config.model ?? "") : "",
      thinking_effort: resolvedRuntime === preferred ? (member.execution_config.thinking_effort ?? "") : "",
      workspace_access: member.execution_config.workspace_access ?? "workspace_rw",
    };
  });
}

export function buildProvisionMembers(
  slots: readonly EditableTeamSlot[],
  computerId: string,
  workspaceRoot: string,
  advertisedCapabilitiesByRuntime?: ReadonlyMap<string, readonly string[]>,
): ProvisionTeamMemberRequest[] {
  const trimmedWorkspace = workspaceRoot.trim();
  return slots
    .filter((slot) => slot.enabled)
    .map((slot) => {
      const advertised = advertisedCapabilitiesByRuntime?.get(slot.runtime);
      const safeCapabilities =
        advertised && advertised.length > 0
          ? slot.capabilities.filter((cap) => advertised.includes(cap))
          : slot.capabilities;
      const model = slot.model.trim() || null;
      const thinking_effort = slot.thinking_effort || null;
      const execution_config: RuntimeExecutionConfigV1 = {
        version: 1,
        ...(model ? { model } : {}),
        ...(thinking_effort ? { thinking_effort } : {}),
        workspace_access: slot.workspace_access,
      };
      return {
        computer_id: computerId,
        runtime: slot.runtime,
        display_name: slot.display_name.trim(),
        kind: slot.kind,
        role: slot.role.trim(),
        description: slot.description.trim(),
        instructions: slot.instructions.trim(),
        capabilities: safeCapabilities,
        workspace_root: trimmedWorkspace || undefined,
        execution_config,
      };
    });
}
