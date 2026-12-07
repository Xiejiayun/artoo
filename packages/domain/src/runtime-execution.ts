import { z } from "zod";
import { CapabilitySchema, type Capability } from "./capabilities.js";
import { DiscoverableCliIdSchema } from "./cli-discovery.js";

/**
 * Versioned runtime execution configuration (v1) — shared across domain,
 * protocol (`run.start`), server APIs, web UI, and `artood` adapters.
 *
 * Strictly additive and optional: older payloads/rows omitting
 * `execution_config` preserve existing CLI defaults and legacy behavior.
 */

export const RUNTIME_EXECUTION_CONFIG_FEATURE_V1 = "runtime-execution-config.v1" as const;
export const MULTI_CLI_WORKSPACE_FEATURE_V1 = "multi-cli-workspace.v1" as const;

export const THINKING_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const ThinkingEffortSchema = z.enum(THINKING_EFFORT_LEVELS);
export type ThinkingEffort = z.infer<typeof ThinkingEffortSchema>;

/**
 * Safe model identifier token — prevents shell/flag/control-char injection
 * while permitting OpenAI, Google Antigravity, GitHub Copilot, Anthropic, and
 * custom provider/versioned model IDs (e.g. `gpt-5.4`, `gemini-2.5-pro`,
 * `claude-sonnet-4.5`, `openai/gpt-5-codex:high`).
 */
export const RUNTIME_MODEL_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

export const RuntimeModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    RUNTIME_MODEL_ID_REGEX,
    "model id must start with an alphanumeric character and contain only letters, digits, or . _ : / @ -",
  );
export type RuntimeModelId = z.infer<typeof RuntimeModelIdSchema>;

export const WORKSPACE_ACCESS_MODES = ["readonly", "workspace_rw"] as const;
export const WorkspaceAccessModeSchema = z.enum(WORKSPACE_ACCESS_MODES);
export type WorkspaceAccessMode = z.infer<typeof WorkspaceAccessModeSchema>;

export const RuntimeExecutionConfigV1Schema = z
  .object({
    version: z.literal(1),
    model: RuntimeModelIdSchema.nullable().optional(),
    thinking_effort: ThinkingEffortSchema.nullable().optional(),
    workspace_access: WorkspaceAccessModeSchema.optional(),
  })
  .strict();
export type RuntimeExecutionConfigV1 = z.infer<typeof RuntimeExecutionConfigV1Schema>;

/** Returns true iff the config explicitly sets a model, thinking effort, or workspace access mode. */
export function hasExplicitExecutionOverrides(
  config: RuntimeExecutionConfigV1 | null | undefined,
): config is RuntimeExecutionConfigV1 {
  if (!config) return false;
  return (
    (config.model !== undefined && config.model !== null) ||
    (config.thinking_effort !== undefined && config.thinking_effort !== null) ||
    config.workspace_access !== undefined
  );
}

/**
 * Extract a validated `RuntimeExecutionConfigV1` from an `agent_instances.config`
 * JSONB blob, returning `null` if absent or malformed.
 */
export function extractInstanceExecutionConfig(
  config: Record<string, unknown> | null | undefined,
): RuntimeExecutionConfigV1 | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const raw = (config as Record<string, unknown>).execution;
  if (raw === undefined || raw === null) return null;
  const parsed = RuntimeExecutionConfigV1Schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Normalize a partial execution config into a clean `RuntimeExecutionConfigV1`,
 * or `null` when no explicit field is set.
 */
export function normalizeRuntimeExecutionConfig(
  input:
    | {
        model?: string | null;
        thinking_effort?: ThinkingEffort | null;
        workspace_access?: WorkspaceAccessMode;
      }
    | null
    | undefined,
): RuntimeExecutionConfigV1 | null {
  if (!input) return null;
  const candidate: RuntimeExecutionConfigV1 = {
    version: 1,
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.thinking_effort !== undefined ? { thinking_effort: input.thinking_effort } : {}),
    ...(input.workspace_access !== undefined ? { workspace_access: input.workspace_access } : {}),
  };
  const parsed = RuntimeExecutionConfigV1Schema.parse(candidate);
  return hasExplicitExecutionOverrides(parsed) ? parsed : null;
}

/**
 * Curated, editable team presets (v1). Users can modify every slot's CLI
 * runtime, model, thinking effort, workspace access, role, and instructions
 * before provisioning.
 */
export const TeamPresetAgentKindSchema = z.enum([
  "coding",
  "reviewer",
  "planner",
  "integrator",
  "qa",
  "memory_curator",
]);
export type TeamPresetAgentKind = z.infer<typeof TeamPresetAgentKindSchema>;

export const TeamPresetMemberV1Schema = z
  .object({
    slot_id: z.string().min(1).max(64),
    display_name: z.string().trim().min(1).max(160),
    kind: TeamPresetAgentKindSchema,
    default_runtime: DiscoverableCliIdSchema,
    fallback_runtimes: z.array(DiscoverableCliIdSchema).default([]),
    capabilities: z.array(CapabilitySchema).max(64),
    role: z.string().trim().min(1).max(160),
    description: z.string().max(4000),
    instructions: z.string().max(32_000),
    execution_config: RuntimeExecutionConfigV1Schema,
  })
  .strict();
export type TeamPresetMemberV1 = z.infer<typeof TeamPresetMemberV1Schema>;

export const TeamPresetV1Schema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(160),
    description: z.string().max(1000),
    members: z.array(TeamPresetMemberV1Schema).min(1).max(16),
  })
  .strict();
export type TeamPresetV1 = z.infer<typeof TeamPresetV1Schema>;

const RAW_RECOMMENDED_TEAM_PRESETS_V1: readonly TeamPresetV1[] = [
  {
    version: 1,
    id: "recommended_mvp_team_v1",
    name: "Recommended Full-Stack Team",
    description:
      "Editable 4-agent team combining Codex for architecture & code review with Antigravity for UI design and feature engineering.",
    members: [
      {
        slot_id: "architect",
        display_name: "Architect",
        kind: "planner",
        default_runtime: "codex",
        fallback_runtimes: ["agy", "copilot"],
        capabilities: ["code.read", "code.review"] satisfies Capability[],
        role: "System Architecture & Technical Planning",
        description:
          "Designs architecture, defines clean contracts and module boundaries, breaks down tasks, and identifies technical risks before implementation.",
        instructions:
          "Inspect the existing codebase thoroughly without editing workspace files. Produce clear, concrete architecture decisions, API/schema contracts, step-by-step implementation plans, edge cases, and acceptance criteria.",
        execution_config: {
          version: 1,
          thinking_effort: "high",
          workspace_access: "readonly",
        },
      },
      {
        slot_id: "ui_designer",
        display_name: "UI Designer",
        kind: "coding",
        default_runtime: "agy",
        fallback_runtimes: ["codex", "copilot"],
        capabilities: ["code.read", "code.modify"] satisfies Capability[],
        role: "UI/UX Design & Frontend Styling",
        description:
          "Crafts clean layouts, visual hierarchy, responsive components, interaction states, and accessible frontend polish.",
        instructions:
          "Focus on clear visual hierarchy, responsive layout, thoughtful micro-interactions, accessible contrast and keyboard navigation, and consistent component styling that fits the repository's existing frontend stack.",
        execution_config: {
          version: 1,
          thinking_effort: "medium",
          workspace_access: "workspace_rw",
        },
      },
      {
        slot_id: "coding_engineer",
        display_name: "Coding Engineer",
        kind: "coding",
        default_runtime: "agy",
        fallback_runtimes: ["codex", "copilot"],
        capabilities: ["code.read", "code.modify", "test.run"] satisfies Capability[],
        role: "Feature Implementation & Automated Tests",
        description:
          "Implements end-to-end product features, wires data contracts and APIs, and writes automated tests to verify behavior.",
        instructions:
          "Follow existing architecture and conventions strictly. Implement minimal, maintainable, well-typed changes, add focused automated tests covering happy paths and edge cases, and run verification checks before concluding.",
        execution_config: {
          version: 1,
          thinking_effort: "high",
          workspace_access: "workspace_rw",
        },
      },
      {
        slot_id: "code_reviewer",
        display_name: "Code Reviewer",
        kind: "reviewer",
        default_runtime: "codex",
        fallback_runtimes: ["copilot", "agy"],
        capabilities: ["code.read", "code.review"] satisfies Capability[],
        role: "Code Review, Security & Regression Checks",
        description:
          "Reviews diffs for correctness, security issues, contract drift, missing edge-case tests, and regressions.",
        instructions:
          "Audit changes in read-only mode. Prioritize concrete bugs, security/RBAC defects, race conditions, backward-compatibility breaks, and missing test coverage with exact file/line references and actionable fixes.",
        execution_config: {
          version: 1,
          thinking_effort: "high",
          workspace_access: "readonly",
        },
      },
    ],
  },
];

export const RECOMMENDED_TEAM_PRESETS_V1: readonly TeamPresetV1[] = Object.freeze(
  RAW_RECOMMENDED_TEAM_PRESETS_V1.map((preset) => TeamPresetV1Schema.parse(preset)),
);
