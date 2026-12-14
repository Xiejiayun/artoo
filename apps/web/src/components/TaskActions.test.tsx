// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Approval } from "@artoo/domain";
import { ApiClientError } from "../api/client.js";
import type { DaemonPresence } from "../api/types.js";

import {
  approvalFixture,
  bootstrapFixture,
  createTestQueryClient,
  fakeApi,
  renderWithProviders,
  taskFixture,
} from "../test/utils.js";
import { queryKeys } from "../app/queryKeys.js";
import { TaskActions } from "./TaskActions.js";

describe("TaskActions", () => {
  it("Mark ready calls markReady with an idempotency key (backlog)", async () => {
    const markReady = vi.fn().mockResolvedValue({ task: taskFixture({ id: "task_1", title: "T", status: "ready" }) });
    const client = fakeApi({ markReady });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "backlog" })} approvals={[]} />,
      {
        client,
      },
    );

    await userEvent.click(screen.getByRole("button", { name: "Mark ready" }));

    const [id, key] = markReady.mock.calls[0] as [string, string];
    expect(id).toBe("task_1");
    expect(key.length).toBeGreaterThan(0);
  });

  it("Assign calls assignTask in auto mode (ready)", async () => {
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "run_1" }, scheduler_decision: { reason: "x", score: 1 } });
    const client = fakeApi({ assignTask });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "ready" })} approvals={[]} />,
      {
        client,
      },
    );

    await userEvent.click(screen.getByRole("button", { name: "Assign" }));

    const [id, body, key] = assignTask.mock.calls[0] as [string, { mode: string }, string];
    expect(id).toBe("task_1");
    expect(body.mode).toBe("auto");
    expect(body).not.toHaveProperty("branch_backed");
    expect(key.length).toBeGreaterThan(0);
  });

  it("opts into an isolated worktree through UI and retains its instance and checkbox after failure", async () => {
    const assignTask = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError("conflict", "Workspace is already in use", 409))
      .mockResolvedValue({ run: { id: "new_run" }, scheduler_decision: { reason: "selected", score: 1 } });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "ready" })} approvals={[]} />,
      { client: fakeApi({ assignTask, bootstrap: async () => bootstrapFixture() }) },
    );
    await screen.findByRole("option", { name: /Mock Coder/ });
    const checkbox = screen.getByRole("checkbox", { name: "Use an isolated Git worktree" });
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveAccessibleDescription(
      /Git repository configured on the execution computer and an unused workspace path/,
    );
    await userEvent.selectOptions(screen.getByLabelText("Assignment"), "instance_mock_coder");
    await userEvent.click(checkbox);
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Workspace is already in use");
    expect(checkbox).toBeChecked();
    expect(screen.getByLabelText("Assignment")).toHaveValue("instance_mock_coder");
    expect(assignTask).toHaveBeenCalledWith(
      "task_1",
      { mode: "manual", agent_instance_id: "instance_mock_coder", branch_backed: true },
      expect.any(String),
    );
    await userEvent.click(checkbox);
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(assignTask).toHaveBeenCalledTimes(2));
    expect(assignTask).toHaveBeenLastCalledWith(
      "task_1",
      { mode: "manual", agent_instance_id: "instance_mock_coder" },
      expect.any(String),
    );
  });

  it("sends worktree opt-in for automatic assignment as well", async () => {
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "new_run" }, scheduler_decision: { reason: "auto", score: 1 } });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "ready" })} approvals={[]} />,
      { client: fakeApi({ assignTask, bootstrap: async () => bootstrapFixture() }) },
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Use an isolated Git worktree" }));
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(assignTask).toHaveBeenCalledWith("task_1", { mode: "auto", branch_backed: true }, expect.any(String));
  });

  it("Retry calls retryTask (blocked)", async () => {
    const retryTask = vi.fn().mockResolvedValue({ task: taskFixture({ id: "task_1", title: "T", status: "ready" }) });
    const client = fakeApi({ retryTask });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "blocked" })} approvals={[]} />,
      {
        client,
      },
    );

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retryTask).toHaveBeenCalledTimes(1);
  });

  it("distinguishes the same agent on different computers and preserves the selected instance", async () => {
    const bootstrap = bootstrapFixture();
    bootstrap.computers.push({
      ...bootstrap.computers[0]!,
      id: "computer_mac",
      display_name: "Studio Mac",
      status: "offline",
    });
    bootstrap.agent_instances.push({
      ...bootstrap.agent_instances[0]!,
      id: "instance_mac",
      computer_id: "computer_mac",
    });
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "run_1" }, scheduler_decision: { reason: "manual", score: 1 } });
    renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "ready" })} approvals={[]} />,
      { client: fakeApi({ bootstrap: async () => bootstrap, assignTask }) },
    );
    await screen.findByRole("option", { name: "Mock Coder · Studio Mac · mock · offline" });
    expect(screen.getByRole("option", { name: "Mock Coder · Local Mock · mock · online" })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Assignment"), "instance_mac");
    expect(
      screen.getByText("This computer is offline. Check its connection before assigning work."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(assignTask).toHaveBeenCalledWith(
      "task_1",
      { mode: "manual", agent_instance_id: "instance_mac" },
      expect.any(String),
    );
  });

  it.each(["removed", "disabled", "disabled by configuration"] as const)(
    "keeps a %s manual destination visible and requires a deliberate replacement",
    async (change) => {
      const bootstrap = bootstrapFixture();
      const queryClient = createTestQueryClient();
      const assignTask = vi
        .fn()
        .mockResolvedValue({ run: { id: "run_1" }, scheduler_decision: { reason: "auto", score: 1 } });
      renderWithProviders(
        <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "ready" })} approvals={[]} />,
        { queryClient, client: fakeApi({ bootstrap: async () => bootstrap, assignTask }) },
      );
      await screen.findByRole("option", { name: /Mock Coder/ });
      const selection = screen.getByLabelText("Assignment");
      await userEvent.selectOptions(selection, "instance_mock_coder");
      await act(async () => {
        queryClient.setQueryData(queryKeys.bootstrap, {
          ...bootstrap,
          agent_instances:
            change === "removed"
              ? []
              : bootstrap.agent_instances.map((instance) => ({
                  ...instance,
                  ...(change === "disabled"
                    ? { status: "disabled" }
                    : { config: { ...instance.config, enabled: false } }),
                })),
        });
      });

      expect(await screen.findByRole("option", { name: /Mock Coder.*no longer available/ })).toBeDisabled();
      expect(selection).toHaveValue("instance_mock_coder");
      const assign = screen.getByRole("button", { name: "Assign" });
      expect(assign).toBeDisabled();
      expect(assign).toHaveAccessibleDescription(/Choose another agent or Automatic selection/);
      await userEvent.click(assign);
      expect(assignTask).not.toHaveBeenCalled();

      await userEvent.selectOptions(selection, "");
      expect(assign).toBeEnabled();
      await userEvent.click(assign);
      expect(assignTask).toHaveBeenCalledWith("task_1", { mode: "auto" }, expect.any(String));
    },
  );

  it("renders nothing for non-actionable statuses (review)", () => {
    const client = fakeApi({});
    const { container } = renderWithProviders(
      <TaskActions task={taskFixture({ id: "task_1", title: "T", status: "review" })} approvals={[]} />,
      { client },
    );
    expect(container).toBeEmptyDOMElement();
  });
});

function executionGate(patch: Partial<Approval> = {}): Approval {
  return approvalFixture({
    id: "gate_current",
    status: "pending",
    action: "execution.start",
    payload_ref: "execution-gate/current",
    run_id: null,
    ...patch,
  });
}

describe("execution approval assignment gate", () => {
  const task = taskFixture({ id: "task_1", title: "Gated task", status: "ready" });

  it.each([
    { approval: executionGate(), reason: /Execution approval is pending/ },
    { approval: executionGate({ status: "needs_more_info" }), reason: /Execution approval needs more information/ },
    { approval: executionGate({ status: "rejected" }), reason: /Execution approval was rejected/ },
    { approval: executionGate({ status: "expired" }), reason: /Execution approval has expired/ },
    {
      approval: executionGate({ status: "approved", run_id: "run_previous" }),
      reason: /approval was used by a previous run/,
    },
  ])(
    "blocks $approval.status approval with run $approval.run_id and explains recovery",
    async ({ approval, reason }) => {
      const assignTask = vi.fn();
      renderWithProviders(<TaskActions task={task} approvals={[approval]} />, {
        client: fakeApi({ assignTask, bootstrap: async () => bootstrapFixture() }),
      });
      const assign = screen.getByRole("button", { name: "Assign" });
      expect(assign).toBeDisabled();
      expect(assign).toHaveAccessibleDescription(reason);
      expect(screen.getByRole("status")).toHaveTextContent(reason);
      await userEvent.click(assign);
      expect(assignTask).not.toHaveBeenCalled();
      expect(screen.getByText("Require approval before execution")).toBeInTheDocument();
    },
  );

  it.each([
    { name: "no gate", approvals: [] },
    {
      name: "another kind of pending approval",
      approvals: [approvalFixture({ id: "other", status: "pending", action: "git.push" })],
    },
    { name: "another task's gate", approvals: [executionGate({ task_id: "task_other" })] },
    { name: "approved unused current gate", approvals: [executionGate({ status: "approved" })] },
    {
      name: "superseded history with an approved current gate",
      approvals: [
        executionGate({ id: "old", status: "rejected", payload_ref: "execution-gate/superseded" }),
        executionGate({ status: "approved" }),
      ],
    },
  ])("preserves assignment for $name without restricting team members", async ({ approvals }) => {
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "run_1" }, scheduler_decision: { reason: "eligible", score: 1 } });
    const bootstrap = bootstrapFixture();
    bootstrap.user.role = "member";
    renderWithProviders(<TaskActions task={task} approvals={approvals} />, {
      client: fakeApi({ assignTask, bootstrap: async () => bootstrap }),
    });
    await screen.findByRole("option", { name: /Mock Coder/ });
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeEnabled();
    await userEvent.click(assign);
    expect(assignTask).toHaveBeenCalledWith("task_1", { mode: "auto" }, expect.any(String));
  });

  it.each([
    {
      name: "superseded history without a current gate",
      approvals: [executionGate({ status: "approved", payload_ref: "execution-gate/superseded" })],
    },
    {
      name: "multiple current gates",
      approvals: [
        executionGate({ id: "first", status: "approved" }),
        executionGate({ id: "second", status: "approved" }),
      ],
    },
    { name: "unrecognized current marker", approvals: [executionGate({ status: "approved", payload_ref: undefined })] },
    { name: "missing consumption metadata", approvals: [executionGate({ status: "approved", run_id: undefined })] },
  ])("keeps assignment blocked for $name", ({ approvals }) => {
    renderWithProviders(<TaskActions task={task} approvals={approvals} />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture() }),
    });
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeDisabled();
    expect(assign).toHaveAccessibleDescription(/Execution approval could not be verified/);
  });

  it("requires a replacement review even when its superseded request was approved", () => {
    const approvals = [
      executionGate({ id: "prior", status: "approved", payload_ref: "execution-gate/superseded" }),
      executionGate(),
    ];
    renderWithProviders(<TaskActions task={task} approvals={approvals} />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture() }),
    });
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeDisabled();
    expect(assign).toHaveAccessibleDescription(/Execution approval is pending/);
  });

  it("disables worktree opt-in and warns on non-plain-text tasks when a single-turn instance is selected", async () => {
    const bootstrap = bootstrapFixture();
    bootstrap.agents.push({
      id: "agent_copilot",
      organization_id: "org_default",
      display_name: "Copilot Plain",
      kind: "coding",
      status: "idle",
      capabilities: [],
      created_at: "2026-06-13T00:00:00Z",
    });
    bootstrap.agent_instances.push({
      ...bootstrap.agent_instances[0]!,
      id: "instance_copilot",
      agent_id: "agent_copilot",
      runtime: "copilot",
    });
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "run_cp" }, scheduler_decision: { reason: "manual", score: 1 } });

    // Standalone plain-text task permits manual pin but locks out branch_backed worktrees.
    const plainView = renderWithProviders(
      <TaskActions
        task={taskFixture({
          id: "task_plain",
          title: "Plain",
          status: "ready",
          required_capabilities: [],
          goal_id: null,
        })}
        approvals={[]}
      />,
      { client: fakeApi({ assignTask, bootstrap: async () => bootstrap }) },
    );
    const copilotOpt = await screen.findByRole("option", { name: /Copilot Plain.*manual single-turn only/ });
    expect(copilotOpt).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Assignment"), "instance_copilot");
    const checkbox = screen.getByRole("checkbox", { name: "Use an isolated Git worktree" });
    expect(checkbox).toBeDisabled();
    expect(checkbox).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(assignTask).toHaveBeenCalledWith(
      "task_plain",
      { mode: "manual", agent_instance_id: "instance_copilot" },
      expect.any(String),
    );
    plainView.unmount();

    // Goal-linked or capability-requiring task blocks manual single-turn assignment in the UI.
    renderWithProviders(
      <TaskActions
        task={taskFixture({
          id: "task_goal",
          title: "GoalTask",
          status: "ready",
          required_capabilities: ["code.modify"],
          goal_id: "goal_1",
        })}
        approvals={[]}
      />,
      { client: fakeApi({ assignTask, bootstrap: async () => bootstrap }) },
    );
    await screen.findByRole("option", { name: /Copilot Plain.*manual single-turn only/ });
    await userEvent.selectOptions(screen.getByLabelText("Assignment"), "instance_copilot");
    expect(screen.getByRole("status")).toHaveTextContent(
      /Single-turn text-only CLI runtimes only support standalone tasks/,
    );
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  });

  it("clears incompatible overrides and blocks a read-only Grok assignment if discovery is lost", async () => {
    const bootstrap = bootstrapFixture();
    const original = bootstrap.agent_instances[0]!;
    bootstrap.agent_instances.push({
      ...original,
      id: "instance_grok",
      runtime: "grok",
      execution_config: { version: 1, workspace_access: "readonly" },
    });
    const daemon: DaemonPresence = {
      computer_id: original.computer_id,
      display_name: "Local Mock",
      status: "online",
      connected: true,
      last_heartbeat_at: original.created_at,
      heartbeat_age_ms: 1000,
      active_runs: 0,
      runtimes: [
        {
          id: "rt_grok",
          organization_id: original.organization_id,
          computer_id: original.computer_id,
          runtime: "grok",
          status: "available",
          capabilities: ["code.read"],
        },
      ],
      cli_discovery: {
        version: 1,
        observed_at: original.created_at,
        entries: [
          {
            id: "grok",
            display_name: "Grok Build CLI",
            runtime_tier: "tier2_workspace_rw",
            version: "0.1.2",
            install_status: "installed",
            execution_status: "existing_runtime",
            reason_code: "existing_runtime",
            reason: "Available",
            can_verify: false,
            can_dispatch: true,
          },
        ],
      },
    };
    const queryClient = createTestQueryClient();
    const assignTask = vi.fn();
    const client = fakeApi({
      assignTask,
      bootstrap: async () => bootstrap,
      listDaemons: async () => ({ daemons: [daemon] }),
    });
    const task = taskFixture({ id: "task_read", title: "Read", status: "ready", required_capabilities: ["code.read"] });
    renderWithProviders(<TaskActions task={task} approvals={[]} />, { client, queryClient });
    const user = userEvent.setup();
    const option = await screen.findByRole("option", { name: /Mock Coder.*grok/ });
    await waitFor(() => expect(option).toBeEnabled());
    const assignment = screen.getByLabelText("Assignment");
    const worktree = screen.getByRole("checkbox", { name: "Use an isolated Git worktree" });
    await user.selectOptions(assignment, original.id);
    await user.click(worktree);
    await user.click(screen.getByText("Model & effort override (optional)"));
    await user.type(screen.getByLabelText("Override model"), "previous-cli");
    await user.selectOptions(screen.getByLabelText("Override thinking effort"), "high");
    await user.selectOptions(assignment, "instance_grok");
    expect(screen.getByLabelText("Override model")).toHaveValue("");
    expect(screen.getByLabelText("Override thinking effort")).toHaveValue("");
    expect(worktree).toBeDisabled();
    expect(worktree).not.toBeChecked();
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeEnabled();
    await act(async () => {
      queryClient.setQueryData(queryKeys.daemons, { daemons: [{ ...daemon, cli_discovery: null }] });
    });
    await waitFor(() => expect(assign).toBeDisabled());
    expect(assign).toHaveAccessibleDescription(/Grok Build not ready/);
    expect(assignTask).not.toHaveBeenCalled();
  });

  it("disables single-turn instances when the node is offline or loses can_dispatch eligibility", async () => {
    const bootstrap = bootstrapFixture();
    bootstrap.agents.push({
      id: "agent_copilot",
      organization_id: "org_default",
      display_name: "Copilot Plain",
      kind: "coding",
      status: "idle",
      capabilities: [],
      created_at: "2026-06-13T00:00:00Z",
    });
    bootstrap.agent_instances.push({
      ...bootstrap.agent_instances[0]!,
      id: "instance_copilot",
      agent_id: "agent_copilot",
      runtime: "copilot",
    });
    const plainTask = taskFixture({
      id: "task_plain_gate",
      title: "Plain gate",
      status: "ready",
      required_capabilities: [],
      goal_id: null,
    });

    // 1) Daemon offline disables the single-turn option.
    const offlineView = renderWithProviders(<TaskActions task={plainTask} approvals={[]} />, {
      client: fakeApi({
        bootstrap: async () => bootstrap,
        listDaemons: async () => ({
          daemons: [
            {
              computer_id: "computer_local_mock",
              display_name: "Local Mock",
              status: "offline",
              connected: false,
              last_heartbeat_at: null,
              heartbeat_age_ms: null,
              active_runs: 0,
              runtimes: [],
              cli_discovery: null,
            },
          ],
        }),
      }),
    });
    const offlineOpt = await screen.findByRole("option", { name: /Copilot Plain.*unavailable \(node offline\)/ });
    expect(offlineOpt).toBeDisabled();
    offlineView.unmount();

    // 2) Online daemon with unverified / can_dispatch: false disables the single-turn option.
    const unverifiedView = renderWithProviders(<TaskActions task={plainTask} approvals={[]} />, {
      client: fakeApi({
        bootstrap: async () => bootstrap,
        listDaemons: async () => ({
          daemons: [
            {
              computer_id: "computer_local_mock",
              display_name: "Local Mock",
              status: "online",
              connected: true,
              last_heartbeat_at: "2026-11-18T00:00:00.000Z",
              heartbeat_age_ms: 1000,
              active_runs: 0,
              runtimes: [],
              cli_discovery: {
                version: 1,
                observed_at: "2026-11-18T00:00:00.000Z",
                entries: [
                  {
                    id: "copilot",
                    display_name: "GitHub Copilot CLI",
                    install_status: "installed",
                    execution_status: "installed_unverified",
                    version: "1.0.109",
                    reason_code: "verification_required",
                    reason: "Installed, unverified",
                    can_verify: true,
                    can_dispatch: false,
                  },
                ],
              },
            },
          ],
        }),
      }),
    });
    const unverifiedOpt = await screen.findByRole("option", {
      name: /Copilot Plain.*unavailable \(unverified or dispatch eligibility lost\)/,
    });
    expect(unverifiedOpt).toBeDisabled();
    unverifiedView.unmount();

    // 3) Ready single-turn instance can be selected, and if eligibility is later revoked, Assign is blocked.
    const queryClient = createTestQueryClient();
    const assignTask = vi.fn();
    renderWithProviders(<TaskActions task={plainTask} approvals={[]} />, {
      queryClient,
      client: fakeApi({
        assignTask,
        bootstrap: async () => bootstrap,
        listDaemons: async () => ({
          daemons: [
            {
              computer_id: "computer_local_mock",
              display_name: "Local Mock",
              status: "online",
              connected: true,
              last_heartbeat_at: "2026-11-18T00:00:00.000Z",
              heartbeat_age_ms: 1000,
              active_runs: 0,
              runtimes: [],
              cli_discovery: {
                version: 1,
                observed_at: "2026-11-18T00:00:00.000Z",
                entries: [
                  {
                    id: "copilot",
                    display_name: "GitHub Copilot CLI",
                    install_status: "installed",
                    execution_status: "ready_single_turn",
                    version: "1.0.109",
                    reason_code: "single_turn_no_tools_only",
                    reason: "Ready · Manual single-turn",
                    can_verify: true,
                    can_dispatch: true,
                  },
                ],
              },
            },
          ],
        }),
      }),
    });
    const readyOpt = await screen.findByRole("option", { name: /Copilot Plain.*manual single-turn only/ });
    expect(readyOpt).toBeEnabled();
    await userEvent.selectOptions(screen.getByLabelText("Assignment"), "instance_copilot");
    expect(screen.getByRole("button", { name: "Assign" })).toBeEnabled();

    await act(async () => {
      queryClient.setQueryData(queryKeys.daemons, {
        daemons: [
          {
            computer_id: "computer_local_mock",
            display_name: "Local Mock",
            status: "online",
            connected: true,
            last_heartbeat_at: "2026-11-18T00:00:10.000Z",
            heartbeat_age_ms: 1000,
            active_runs: 0,
            runtimes: [],
            cli_discovery: {
              version: 1,
              observed_at: "2026-11-18T00:00:10.000Z",
              entries: [
                {
                  id: "copilot",
                  display_name: "GitHub Copilot CLI",
                  install_status: "installed",
                  execution_status: "unavailable",
                  version: "1.0.109",
                  reason_code: "verification_required",
                  reason: "资格已失效",
                  can_verify: true,
                  can_dispatch: false,
                },
              ],
            },
          },
        ],
      });
    });

    expect(
      await screen.findByRole("option", {
        name: /Copilot Plain.*unavailable \(unverified or dispatch eligibility lost\)/,
      }),
    ).toBeDisabled();
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeDisabled();
    expect(assign).toHaveAccessibleDescription(/This single-turn runtime instance is currently unavailable/);
    await userEvent.click(assign);
    expect(assignTask).not.toHaveBeenCalled();
  });

  it("unlocks workspace-capable copilot/agy runtimes and sends optional per-assignment model/effort overrides", async () => {
    const user = userEvent.setup();
    const bootstrap = bootstrapFixture();
    bootstrap.agents.push({
      id: "agent_agy",
      organization_id: "org_default",
      display_name: "Antigravity Coder",
      kind: "coding",
      status: "idle",
      capabilities: ["code.read", "code.modify", "test.run"],
      created_at: "2026-06-13T00:00:00Z",
    });
    bootstrap.agent_instances.push({
      ...bootstrap.agent_instances[0]!,
      id: "instance_agy",
      agent_id: "agent_agy",
      runtime: "agy",
      execution_config: {
        version: 1,
        model: "gemini-4-neon",
        thinking_effort: "high",
        workspace_access: "workspace_rw",
      },
    });
    const assignTask = vi
      .fn()
      .mockResolvedValue({ run: { id: "run_agy" }, scheduler_decision: { reason: "manual", score: 1 } });

    renderWithProviders(
      <TaskActions
        task={taskFixture({
          id: "task_feature",
          title: "Build UI",
          status: "ready",
          required_capabilities: ["code.modify"],
          goal_id: "goal_1",
        })}
        approvals={[]}
      />,
      {
        client: fakeApi({
          assignTask,
          bootstrap: async () => bootstrap,
          listDaemons: async () => ({
            daemons: [
              {
                computer_id: "computer_local_mock",
                display_name: "Local Mock",
                status: "online",
                connected: true,
                last_heartbeat_at: "2026-12-07T00:00:00.000Z",
                heartbeat_age_ms: 1000,
                active_runs: 0,
                runtimes: [
                  {
                    id: "rt_agy",
                    organization_id: "org_default",
                    computer_id: "computer_local_mock",
                    runtime: "agy",
                    version: "1.5.25",
                    status: "available",
                    capabilities: ["code.read", "code.modify", "code.review", "test.run"],
                    last_seen_at: "2026-12-07T00:00:00.000Z",
                  },
                ],
                cli_discovery: {
                  version: 1,
                  observed_at: "2026-12-07T00:00:00.000Z",
                  entries: [
                    {
                      id: "agy",
                      display_name: "Antigravity CLI",
                      runtime_tier: "tier2_workspace_rw",
                      install_status: "installed",
                      execution_status: "existing_runtime",
                      version: "1.5.25",
                      reason_code: "existing_runtime",
                      reason: "Workspace runtime ready",
                      can_verify: false,
                      can_dispatch: true,
                    },
                  ],
                },
              },
            ],
          }),
        }),
      },
    );

    const agyOption = await screen.findByRole("option", { name: /Antigravity Coder.*gemini-4-neon \/ high/ });
    expect(agyOption).toBeEnabled();
    await user.selectOptions(screen.getByLabelText("Assignment"), "instance_agy");
    expect(screen.getByRole("checkbox", { name: "Use an isolated Git worktree" })).toBeEnabled();

    await user.click(screen.getByText("Model & effort override (optional)"));
    await user.type(screen.getByLabelText("Override model"), "gemini-4-carbon");
    await user.selectOptions(screen.getByLabelText("Override thinking effort"), "xhigh");
    await user.click(screen.getByRole("button", { name: "Assign" }));

    await waitFor(() =>
      expect(assignTask).toHaveBeenCalledWith(
        "task_feature",
        {
          mode: "manual",
          agent_instance_id: "instance_agy",
          model: "gemini-4-carbon",
          thinking_effort: "xhigh",
        },
        expect.any(String),
      ),
    );
  });
});
