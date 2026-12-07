import type { EventEnvelope } from "@artoo/domain";
import { describe, expect, it } from "vitest";

import { invalidationsForEvent } from "./invalidation.js";

function event(partial: Partial<EventEnvelope> & Pick<EventEnvelope, "type">): EventEnvelope {
  return {
    id: "evt_1",
    schema_version: "2026-06-11",
    organization_id: "org_default",
    actor: { type: "agent", id: "agent_1" },
    occurred_at: "2026-06-13T00:00:00Z",
    correlation_id: "corr_1",
    payload: {},
    ...partial,
  };
}

describe("invalidationsForEvent", () => {
  it("refreshes the saved project Squad after a membership edit", () => {
    expect(
      invalidationsForEvent("project:proj_artoo", event({ type: "project.squad.updated", project_id: "proj_artoo" })),
    ).toContainEqual(["project-squad", "proj_artoo"]);
  });
  it.each([
    "task.created",
    "task.updated",
    "run.started",
    "run.completed",
    "run.failed",
    "run.cancelled",
    "approval.resolved",
  ] as const)("refreshes every page of the project's control snapshot on %s", (type) => {
    const keys = invalidationsForEvent("project:proj_artoo", event({ type, project_id: "proj_artoo" }));
    expect(keys).toContainEqual(["project-control-view", "proj_artoo"]);
    expect(keys).not.toContainEqual(["project-control-view", "other_project"]);
  });
  it.each([
    "task.created",
    "task.updated",
    "task.assigned",
    "task.reviewed",
    "run.started",
    "run.completed",
    "run.failed",
    "run.cancelled",
    "approval.resolved",
  ] as const)("refreshes all views of a project's delegation trees on %s", (type) => {
    const keys = invalidationsForEvent(
      "project:proj_artoo",
      event({ type, task_id: "child", project_id: "proj_artoo" }),
    );
    expect(keys.filter((key) => key[0] === "delegation-trees")).toEqual([["delegation-trees", "proj_artoo"]]);
  });
  it.each([
    "goal.automation.updated",
    "product.release.queued",
    "product.release.completed",
    "product.release.health",
    "goal.application-publication.observation",
    "goal.plan_accepted",
    "goal.checkpoint_created",
  ] as const)("refreshes every goal evidence cache on %s", (type) => {
    const keys = invalidationsForEvent("project:proj_artoo", event({ type, project_id: "proj_artoo" }));
    for (const prefix of [
      "goals",
      "plans",
      "checkpoints",
      "discussions",
      "goal-automation",
      "goal-release",
      "goal-application-publication",
    ]) {
      expect(keys).toContainEqual([prefix]);
    }
  });
  it("does not refetch room, task or collaboration snapshots for streamed output", () => {
    expect(
      invalidationsForEvent(
        "room:room_1",
        event({ type: "run.output", task_id: "task_1", room_id: "room_1", run_id: "run_1" }),
      ),
    ).toEqual([]);
  });
  it("invalidates the task snapshot and its audit bundle for an event carrying task_id", () => {
    const keys = invalidationsForEvent("task:task_1", event({ type: "run.completed", task_id: "task_1" }));
    expect(keys).toContainEqual(["task", "task_1"]);
    expect(keys).toContainEqual(["auditBundle", "task_1"]);
    expect(keys).toContainEqual(["agentHistoryRun"]);
  });
  it("refreshes persisted retention metadata without relying on the live output cache", () => {
    const keys = invalidationsForEvent(
      "task:task_1",
      event({ type: "run.workspace.retained", task_id: "task_1", run_id: "run_1" }),
    );
    expect(keys).toContainEqual(["task", "task_1"]);
    expect(keys).toContainEqual(["auditBundle", "task_1"]);
  });

  it("invalidates messages for a room event (and the task snapshot)", () => {
    const keys = invalidationsForEvent(
      "room:room_1",
      event({ type: "message.created", room_id: "room_1", task_id: "task_1" }),
    );
    expect(keys).toContainEqual(["messages", "room_1"]);
    expect(keys).toContainEqual(["message-search", "room_1"]);
    expect(keys).toContainEqual(["task", "task_1"]);
  });

  it("refreshes the goal's planning progress when a discussion changes", () => {
    const keys = invalidationsForEvent(
      "room:room_1",
      event({
        type: "discussion.updated",
        room_id: "room_1",
        payload: { discussion_id: "discussion_1", status: "ready", current_step: 3 },
      }),
    );
    expect(keys).toContainEqual(["discussions"]);
    expect(keys).toContainEqual(["messages", "room_1"]);
  });

  it("invalidates the project task list on task.created/updated", () => {
    const keys = invalidationsForEvent(
      "task:task_1",
      event({ type: "task.created", task_id: "task_1", project_id: "proj_artoo" }),
    );
    expect(keys).toContainEqual(["tasks", "proj_artoo"]);
  });

  it.each(["run.started", "run.completed", "run.failed", "run.cancelled"] as const)(
    "refreshes the Board and rail when %s changes task state",
    (type) => {
      expect(
        invalidationsForEvent("task:task_1", event({ type, task_id: "task_1", project_id: "proj_artoo" })),
      ).toContainEqual(["tasks", "proj_artoo"]);
    },
  );

  it("invalidates pending approvals for inbox topic or approval events", () => {
    expect(
      invalidationsForEvent("inbox:user_1", event({ type: "approval.requested", task_id: "task_1" })),
    ).toContainEqual(["approvals", "pending"]);
    expect(
      invalidationsForEvent("task:task_1", event({ type: "approval.resolved", task_id: "task_1" })),
    ).toContainEqual(["approvals", "pending"]);
  });

  it("invalidates memory lists, context, and the memory on memory.* events", () => {
    const keys = invalidationsForEvent(
      "project:proj_artoo",
      event({ type: "memory.accepted", project_id: "proj_artoo", payload: { memory_id: "mem_1" } }),
    );
    expect(keys).toContainEqual(["memories"]);
    expect(keys).toContainEqual(["memoryContext"]);
    expect(keys).toContainEqual(["memory", "mem_1"]);
  });

  it("dedupes repeated keys", () => {
    const keys = invalidationsForEvent("task:task_1", event({ type: "task.updated", task_id: "task_1" }));
    const taskKeys = keys.filter((k) => JSON.stringify(k) === JSON.stringify(["task", "task_1"]));
    expect(taskKeys).toHaveLength(1);
  });
});
