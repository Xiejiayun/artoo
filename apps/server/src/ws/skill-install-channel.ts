import { SkillRuntimeSchema, type SkillRuntime } from "@artoo/domain";
import type { NodeTransport, RuntimeStatus, SkillInstallCommand, SkillInstallResult } from "@artoo/protocol";
import type { ServerContext } from "../context.js";
import { takeSkillInstall, recordSkillReceipt, type SkillNodeIdentity } from "../services/skill-rollouts.js";

export interface SkillInstallChannel {
  deviceId: string;
  enabled: boolean | undefined;
  runtimes(): SkillRuntime[];
  heartbeat(runtimes: RuntimeStatus[]): void;
  wake(): void;
  receive(result: SkillInstallResult): void;
}

export function createSkillInstallChannel(
  ctx: ServerContext,
  node: SkillNodeIdentity,
  options: {
    enabled: boolean | undefined;
    current: () => boolean;
    transport: NodeTransport;
    onFailure: () => void;
  },
): SkillInstallChannel {
  let available: SkillRuntime[] | undefined;
  let pending: { command: SkillInstallCommand; sentAt: number } | undefined;
  let dirty = true;
  let busy = false;

  async function drain(): Promise<void> {
    if (busy || !dirty || !available || pending || !options.current()) return;
    busy = true;
    try {
      while (dirty && options.current() && !pending) {
        dirty = false;
        const command = await takeSkillInstall(ctx, node, options.enabled === true, available, options.current);
        if (!options.current()) return;
        if (command === "next") dirty = true;
        else if (command) {
          pending = { command, sentAt: performance.now() };
          await options.transport.send(command);
        }
      }
    } catch {
      dirty = true;
      options.onFailure();
    } finally {
      busy = false;
    }
  }

  return {
    deviceId: node.deviceId,
    enabled: options.enabled,
    runtimes: () => available?.slice() ?? [],
    heartbeat(runtimes) {
      available = SkillRuntimeSchema.options.filter((name) =>
        runtimes.some((entry) => entry.runtime === name && entry.status === "available"),
      );
      if (pending && performance.now() - pending.sentAt >= 30_000) {
        pending = undefined;
        dirty = true;
      }
      void drain();
    },
    wake() {
      dirty = true;
      void drain();
    },
    receive(result) {
      const expected = pending?.command.payload;
      if (
        !expected ||
        !options.current() ||
        result.node_id !== node.computerId ||
        result.request_id !== expected.request_id ||
        result.rollout_id !== expected.rollout_id ||
        result.runtime !== expected.runtime ||
        result.sha256 !== expected.sha256
      )
        return;
      void recordSkillReceipt(ctx, node, result, options.current).then(() => {
        if (pending?.command.payload !== expected) return;
        pending = undefined;
        dirty = true;
        void drain();
      }, options.onFailure);
    },
  };
}
