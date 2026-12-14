import {
  MULTI_CLI_WORKSPACE_FEATURE_V1,
  isDispatchableWorkspaceCli,
  isSingleTurnTextRuntime,
  type CliDiscoveryInventoryV1,
} from "@artoo/domain";
import type { ServerContext } from "../context.js";

export function grokDispatchBlockReason(
  ctx: Pick<ServerContext, "aiDataSharingPolicy">,
  discovery: CliDiscoveryInventoryV1 | undefined,
): string | undefined {
  const policy = ctx.aiDataSharingPolicy;
  if (policy?.mode !== "external" || !policy.providers.some((provider) => provider.id === "xai")) {
    return "Grok Build requires xAI (provider id: xai) in the server's AI data sharing disclosure";
  }
  const entry = discovery?.entries.find((item) => item.id === "grok");
  if (!isDispatchableWorkspaceCli(entry)) {
    return "The connected Windows daemon must report Grok Build as an available workspace runtime";
  }
  return undefined;
}

/**
 * Determine whether a runtime on a given computer is currently operating as a
 * full Tier-2 workspace-capable adapter rather than a T17 single-turn plain-text
 * runtime.
 *
 * - Non-single-turn runtimes (`codex`, `claude-code`, `mock`, etc.) are always Tier-2.
 * - `copilot` / `agy` become Tier-2 when the connected node either:
 *   1. Explicitly reports `existing_runtime` + `tier2_workspace_rw` (with `can_dispatch: true`) in `cli_discovery`, OR
 *   2. Advertises `multi-cli-workspace.v1` AND reports non-empty workspace capabilities on `agent_runtimes` (with status `available`).
 * - Otherwise `copilot` / `agy` retain T17 single-turn fail-closed guards.
 */
export function isWorkspaceTierRuntime(
  ctx: Pick<ServerContext, "supportsExecutionFeature" | "getCliDiscovery">,
  computerId: string,
  runtime: string,
  runtimeStatus: string | null,
  runtimeCapabilities: readonly string[] | null | undefined,
  cliDiscoveryOverride?: CliDiscoveryInventoryV1 | undefined,
): boolean {
  if (!isSingleTurnTextRuntime(runtime)) return true;
  if (runtimeStatus !== "available") return false;
  const discovery = cliDiscoveryOverride ?? ctx.getCliDiscovery?.(computerId);
  const entry = discovery?.entries.find((item) => item.id === runtime);
  if (isDispatchableWorkspaceCli(entry)) return true;
  const caps = Array.isArray(runtimeCapabilities) ? runtimeCapabilities : [];
  if (caps.length > 0 && ctx.supportsExecutionFeature?.(computerId, MULTI_CLI_WORKSPACE_FEATURE_V1) === true) {
    // Do not bypass an explicit tier1_readonly / ready_single_turn discovery entry.
    if (entry && entry.runtime_tier === "tier1_readonly") return false;
    return true;
  }
  return false;
}
