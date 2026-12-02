import { z } from "zod";
import {
  SchedulerAgentPolicyV1Schema,
  SchedulerComputerPolicyV1Schema,
  SchedulerProjectPolicyV1Schema,
} from "./scheduler-policy.js";

const id = z.string().min(1).max(128);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const time = count.max(8_640_000_000_000_000);

/**
 * A point-in-time counterfactual over candidates already admitted by the trusted
 * scheduler. This data and its result are not an execution or verification grant.
 * Occupancy includes real Runs and dedicated reservations, never hypothetical
 * shadow occupancy for those same executions.
 */
export const SchedulerRankingSnapshotV1Schema = z
  .object({
    version: z.literal(1),
    // Optional additive provenance: older v1 snapshots retain their original shape.
    queue_metadata: z
      .discriminatedUnion("source", [
        z
          .object({ version: z.literal(1), task_id: id, source: z.literal("legacy_default"), revision: z.null() })
          .strict(),
        z
          .object({ version: z.literal(1), task_id: id, source: z.literal("persisted"), revision: count.min(1) })
          .strict(),
      ])
      .optional(),
    policy_revisions: z
      .object({
        version: z.literal(1),
        project_id: id,
        project: count.min(1).nullable(),
        agents: z.record(id, count.min(1)),
        computers: z.record(id, count.min(1)),
      })
      .strict()
      .optional(),
    intent_provenance: z
      .object({
        version: z.literal(1),
        intent_id: id,
        task_id: id,
        agent_id: id,
        actor_user_id: id,
        snapshot_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        execution_authorized: z.literal(false),
      })
      .strict()
      .optional(),
    observed_at_ms: time,
    not_before_ms: time,
    preferred_computer_id: id.nullable(),
    prefer_until_ms: time.nullable(),
    manual_agent_instance_id: id.nullable(),
    project_policy: SchedulerProjectPolicyV1Schema.nullable(),
    agent_policies: z.record(id, SchedulerAgentPolicyV1Schema),
    computer_policies: z.record(id, SchedulerComputerPolicyV1Schema),
    occupancy: z.object({ project: count, agents: z.record(id, count), computers: z.record(id, count) }).strict(),
    candidates: z
      .array(
        z
          .object({
            agent_instance_id: id,
            agent_id: id,
            computer_id: id,
            runtime: id,
            available_runtimes: z.array(id).max(64),
            legacy_score: z.number().finite(),
            // Optional additive load/fairness telemetry: omitted in legacy v1 snapshots.
            telemetry: z
              .object({
                cpu_load: z.number().finite().min(0),
                memory_used_pct: z.number().finite().min(0).max(100),
                disk_free_gb: z.number().finite().min(0),
                free_slots: count,
              })
              .strict()
              .optional(),
            repo_affinity: z.boolean().optional(),
            task_kind: z.enum(["coding", "review", "verification"]).optional(),
            queue_wait_ms: count.optional(),
          })
          .strict(),
      )
      .max(4096),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.preferred_computer_id === null) !== (value.prefer_until_ms === null))
      ctx.addIssue({ code: "custom", message: "Soft affinity requires both computer and deadline" });
    if (new Set(value.candidates.map((candidate) => candidate.agent_instance_id)).size !== value.candidates.length)
      ctx.addIssue({ code: "custom", message: "Candidate instance identities must be unique" });
    if (
      value.intent_provenance &&
      value.candidates.some((candidate) => candidate.agent_id !== value.intent_provenance!.agent_id)
    )
      ctx.addIssue({ code: "custom", message: "Intent candidates must retain the original logical Agent" });
    if (value.policy_revisions) {
      const revisions = value.policy_revisions;
      const sameKeys = (a: object, b: object) =>
        Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => Object.hasOwn(b, key));
      if (
        (revisions.project === null) !== (value.project_policy === null) ||
        !sameKeys(revisions.agents, value.agent_policies) ||
        !sameKeys(revisions.computers, value.computer_policies)
      )
        ctx.addIssue({ code: "custom", message: "Policy revisions must describe exactly the captured policies" });
    }
  });

export type SchedulerRankingSnapshotV1 = z.infer<typeof SchedulerRankingSnapshotV1Schema>;
export type SchedulerRankingReason =
  | "not_before"
  | "project_policy_missing"
  | "agent_policy_missing"
  | "computer_policy_missing"
  | "project_capacity"
  | "agent_capacity"
  | "computer_capacity"
  | "agent_pin"
  | "runtime_unconfirmed"
  | "required_runtime"
  | "required_label"
  | "manual_override"
  | "soft_affinity";

/** Policy only removes trusted candidates; it never broadens eligibility. */
export function rankSchedulerCandidates(input: SchedulerRankingSnapshotV1) {
  const snapshot = SchedulerRankingSnapshotV1Schema.parse(input);
  const decisions = snapshot.candidates.map((candidate) => {
    const reasons: SchedulerRankingReason[] = [];
    const project = snapshot.project_policy;
    const agent = ownEntry(snapshot.agent_policies, candidate.agent_id);
    const computer = ownEntry(snapshot.computer_policies, candidate.computer_id);
    // Legacy manual admission permits absent runtime inventory. Preserve that
    // fact in the snapshot, but do not infer new-path eligibility from it.
    if (!candidate.available_runtimes.includes(candidate.runtime)) reasons.push("runtime_unconfirmed");
    if (snapshot.observed_at_ms < snapshot.not_before_ms) reasons.push("not_before");
    if (!project) reasons.push("project_policy_missing");
    else if (snapshot.occupancy.project >= project.max_concurrent_runs) reasons.push("project_capacity");
    if (!agent) reasons.push("agent_policy_missing");
    else {
      if ((ownEntry(snapshot.occupancy.agents, candidate.agent_id) ?? 0) >= agent.max_concurrent_runs)
        reasons.push("agent_capacity");
      if (agent.pinned_computer_id !== null && agent.pinned_computer_id !== candidate.computer_id)
        reasons.push("agent_pin");
      if (!agent.required_runtimes.every((runtime) => candidate.available_runtimes.includes(runtime)))
        reasons.push("required_runtime");
    }
    if (!computer) reasons.push("computer_policy_missing");
    else {
      if ((ownEntry(snapshot.occupancy.computers, candidate.computer_id) ?? 0) >= computer.max_concurrent_runs)
        reasons.push("computer_capacity");
      if (agent && !agent.required_labels.every((label) => computer.labels.includes(label)))
        reasons.push("required_label");
    }
    if (snapshot.manual_agent_instance_id !== null) {
      if (candidate.agent_instance_id !== snapshot.manual_agent_instance_id) reasons.push("manual_override");
    } else if (
      snapshot.preferred_computer_id !== null &&
      snapshot.prefer_until_ms !== null &&
      snapshot.observed_at_ms < snapshot.prefer_until_ms &&
      candidate.computer_id !== snapshot.preferred_computer_id
    )
      reasons.push("soft_affinity");
    return { agent_instance_id: candidate.agent_instance_id, reasons };
  });
  const admitted = new Set(
    decisions.filter((decision) => decision.reasons.length === 0).map((d) => d.agent_instance_id),
  );
  function computeEffectiveCandidateScore(candidate: SchedulerRankingSnapshotV1["candidates"][number]): number {
    if (
      candidate.telemetry === undefined &&
      candidate.repo_affinity === undefined &&
      candidate.task_kind === undefined &&
      candidate.queue_wait_ms === undefined
    ) {
      return candidate.legacy_score;
    }
    let score = candidate.legacy_score;
    if (candidate.telemetry) {
      const cpuNormalized = Math.min(2, Math.max(0, candidate.telemetry.cpu_load));
      score += candidate.telemetry.free_slots * 15;
      score += (1 - cpuNormalized / 2) * 20;
      score += (100 - candidate.telemetry.memory_used_pct) * 0.15;
    }
    if (candidate.repo_affinity) score += 12;
    if (candidate.task_kind === "review" || candidate.task_kind === "verification") score += 25;
    if (candidate.queue_wait_ms) score += Math.min(30, candidate.queue_wait_ms / 10_000);
    return score;
  }

  const ranked = snapshot.candidates
    .filter((candidate) => admitted.has(candidate.agent_instance_id))
    .sort(
      (a, b) =>
        computeEffectiveCandidateScore(b) - computeEffectiveCandidateScore(a) ||
        b.legacy_score - a.legacy_score ||
        a.agent_instance_id.localeCompare(b.agent_instance_id),
    );
  return {
    version: 1 as const,
    execution_authorized: false as const,
    selected_agent_instance_id: ranked[0]?.agent_instance_id ?? null,
    ranked_agent_instance_ids: ranked.map((candidate) => candidate.agent_instance_id),
    decisions,
  };
}

function ownEntry<T>(entries: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(entries, key) ? entries[key] : undefined;
}
