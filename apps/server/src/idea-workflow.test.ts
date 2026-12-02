import { taskDependencies, taskEnqueueSources } from "@artoo/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTestServer, type TestServer } from "./test-support.js";
import { loadSchedulerRollout } from "./config/scheduler-rollout.js";

describe("idea discussion, disagreement resolution, requirement split, and reverse escalation (PR 07)", () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await buildTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it.each([false, true])(
    "blocks unresolved disagreements and creates an attributed, idempotent task DAG (unified enqueue=%s)",
    async (enabled) => {
      server.ctx.schedulerRollout = loadSchedulerRollout({
        ARTOO_SCHEDULER_ROLLOUT: JSON.stringify({
          version: 1,
          workspaces: { org_default: { flags: { unified_enqueue: enabled } } },
        }),
      });
      // Appoint project decision-maker for delegated disagreement test.
      await server.app.inject({
        method: "PUT",
        url: "/api/v1/projects/proj_artoo/authorization",
        payload: {
          expected_version: 0,
          mode: "delegated_team",
          decision_maker_agent_id: "agent_mock_coder",
        },
      });

      const created = await server.app.inject({
        method: "POST",
        url: "/api/v1/projects/proj_artoo/ideas",
        payload: {
          title: "Filterable Changelog Site",
          prompt: "Build a filterable product changelog with version detail views.",
          discussion_mode: "auto",
          max_rounds: 3,
          split_draft: [
            {
              key: "list_filter",
              code: "CL-01",
              title: "Changelog list & tag filters",
              description: "Implement list view and tag filter controls.",
              priority: "p1",
              owner_role: "coding",
              acceptance_criteria: ["Filters narrow visible changelog entries"],
              depends_on_keys: [],
              required_capabilities: ["code.modify", "test.run"],
            },
            {
              key: "detail_view",
              code: "CL-02",
              title: "Version detail page",
              description: "Render release detail page linked from list.",
              priority: "p1",
              owner_role: "coding",
              acceptance_criteria: ["Clicking entry opens detail view"],
              depends_on_keys: ["list_filter"],
              required_capabilities: ["code.modify", "test.run"],
            },
          ],
          disagreements: [
            {
              question: "Default changelog sort order?",
              positions_summary: "Newest first vs grouped by major version",
              options: ["Newest first", "Grouped by major version"],
            },
          ],
        },
      });
      expect(created.statusCode).toBe(201);
      const ideaId = created.json().idea.id as string;
      const disId = created.json().disagreements[0].id as string;

      // Cannot materialize while open disagreement remains.
      const blocked = await server.app.inject({
        method: "POST",
        url: `/api/v1/ideas/${ideaId}/materialize`,
        payload: {},
      });
      expect(blocked.statusCode).toBe(409);

      // Resolve via project decision-maker agent -> resolved_by_agent_id is set, resolved_by_user_id stays null!
      const resolved = await server.app.inject({
        method: "POST",
        url: `/api/v1/ideas/${ideaId}/disagreements/${disId}/resolve`,
        payload: {
          resolution_text: "Newest first",
          authorization_version: 1,
          decider_kind: "decision_maker_agent",
          decider_agent_id: "agent_mock_coder",
        },
      });
      expect(resolved.statusCode).toBe(200);
      expect(resolved.json().disagreement).toMatchObject({
        status: "resolved",
        resolution_text: "Newest first",
        resolved_by_user_id: null,
        resolved_by_agent_id: "agent_mock_coder",
      });

      // Materialize creates both requirements and tasks with DAG dependency (root=ready, dependent=backlog).
      const mat = await server.app.inject({
        method: "POST",
        url: `/api/v1/ideas/${ideaId}/materialize`,
        payload: {
          authorization_version: 1,
          decider_kind: "decision_maker_agent",
          decider_agent_id: "agent_mock_coder",
        },
      });
      expect(mat.statusCode).toBe(201);
      const body = mat.json();
      expect(body.requirements).toHaveLength(2);
      expect(body.tasks).toHaveLength(2);
      const rootTask = body.tasks.find((t: { title: string }) => t.title.includes("CL-01"));
      const childTask = body.tasks.find((t: { title: string }) => t.title.includes("CL-02"));
      expect(rootTask.status).toBe("ready");
      expect(childTask.status).toBe("backlog");
      const sources = await server.db.db.select().from(taskEnqueueSources);
      expect(sources).toHaveLength(enabled ? 2 : 0);
      for (const source of sources)
        expect(source).toMatchObject({ kind: "idea", sourceKey: ideaId, actorUserId: server.ctx.actorUserId });
      const deps = await server.db.db
        .select()
        .from(taskDependencies)
        .where(eq(taskDependencies.toTaskId, childTask.id));
      expect(deps).toHaveLength(1);
      expect(deps[0]).toMatchObject({ fromTaskId: rootTask.id, toTaskId: childTask.id, type: "blocks" });

      // Replaying materialize is idempotent and does not duplicate tasks.
      const replay = await server.app.inject({
        method: "POST",
        url: `/api/v1/ideas/${ideaId}/materialize`,
        payload: {},
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().replayed).toBe(true);
      expect(replay.json().tasks).toHaveLength(2);

      // Reverse escalation from a task opens a revision idea with an open disagreement.
      const escalated = await server.app.inject({
        method: "POST",
        url: `/api/v1/tasks/${childTask.id}/escalate-to-idea`,
        payload: { reason: "Tag taxonomy schema conflicts with legacy changelog entries." },
      });
      expect(escalated.statusCode).toBe(201);
      expect(escalated.json().idea.source_task_id).toBe(childTask.id);
      expect(escalated.json().disagreement.status).toBe("open");
    },
  );

  it("enforces max_rounds anti-divergence guardrail by auto-pausing", async () => {
    const created = await server.app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_artoo/ideas",
      payload: { title: "Bounded idea", prompt: "Explore options", max_rounds: 2 },
    });
    const ideaId = created.json().idea.id as string;

    const r2 = await server.app.inject({
      method: "POST",
      url: `/api/v1/ideas/${ideaId}/messages`,
      payload: { body: "Round 2 debate", advance_round: true },
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().idea.current_round).toBe(2);
    expect(r2.json().idea.status).toBe("paused");
    expect(r2.json().paused_at_max_rounds).toBe(true);

    const r3 = await server.app.inject({
      method: "POST",
      url: `/api/v1/ideas/${ideaId}/messages`,
      payload: { body: "Should not advance beyond max_rounds", advance_round: true },
    });
    expect(r3.statusCode).toBe(200);
    expect(r3.json().idea.current_round).toBe(2);
    expect(r3.json().message).toBeNull();
  });
});
