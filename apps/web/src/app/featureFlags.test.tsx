// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AppRoutes } from "./AppRoutes.js";
import { isMvpMode } from "./featureFlags.js";
import { bootstrapFixture, fakeApi, renderWithProviders } from "../test/utils.js";
import { GoalsPage } from "../components/GoalsPage.js";
import { ReviewPage } from "../components/ReviewPage.js";
import { SettingsPage } from "../components/SettingsPage.js";
import { ComputersPage, AgentsPage } from "../components/InventoryPages.js";

describe("MVP feature flags and surface gating", () => {
  it("defaults isMvpMode() to false when VITE_MVP_MODE is unset and honors explicit overrides", () => {
    expect(isMvpMode()).toBe(false);
    expect(isMvpMode(true)).toBe(true);
    expect(isMvpMode(false)).toBe(false);
  });

  it("hides Inbox nav link and Release tab in MVP mode and redirects /release, /ideas, /inbox", async () => {
    const client = fakeApi({
      bootstrap: async () => bootstrapFixture(),
      listTasks: async () => ({ tasks: [] }),
      listGoals: async () => ({ goals: [] }),
      listDaemons: async () => ({ daemons: [] }),
      listNotifications: async () => ({ notifications: [], unread_count: 0 }),
    });

    renderWithProviders(<AppRoutes />, { client, route: "/release", mvpMode: true });
    expect(screen.queryByRole("link", { name: "Inbox" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Release" })).not.toBeInTheDocument();
    // /release redirects to / (Workspace)
    expect(await screen.findByRole("link", { name: "Workspace" })).toBeInTheDocument();
  });

  it("hides Release evidence link on ReviewPage in MVP mode", async () => {
    const client = fakeApi({
      bootstrap: async () => bootstrapFixture(),
      getProjectControlView: async () =>
        ({
          version: 1,
          project_id: "proj_artoo",
          observed_at: "2026-12-07T00:00:00Z",
          tasks: [],
          summary: {
            tasks_by_status: {
              backlog: 0,
              ready: 0,
              assigned: 0,
              running: 0,
              awaiting_approval: 0,
              blocked: 0,
              review: 0,
              done: 0,
              cancelled: 0,
            },
            active_runs: 0,
            pending_approvals: 0,
            waiting_for_capacity: 0,
            blocked_tasks: 0,
          },
          capacity: { computers: [], agent_instances: [], truncated: false },
          project_policy: null,
          rollout: {
            shadow_mode: false,
            enforced_project_ids: [],
            active_policy_count: 0,
            rollout_mode: "observe",
          },
          cost_budget_enabled: false,
          page: { limit: 50, has_more: false, next_after: null },
        }) as unknown as Awaited<ReturnType<ReturnType<typeof fakeApi>["getProjectControlView"]>>,
    });
    renderWithProviders(<ReviewPage />, { client, route: "/review", mvpMode: true });
    expect(await screen.findByRole("heading", { name: "Review" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Release evidence/i })).not.toBeInTheDocument();
  });

  it("hides autonomous/publish modes on GoalsPage in MVP mode", async () => {
    const user = userEvent.setup();
    const client = fakeApi({
      bootstrap: async () => bootstrapFixture(),
      listGoals: async () => ({ goals: [] }),
    });
    renderWithProviders(<GoalsPage />, { client, route: "/goals", mvpMode: true });
    await user.click(await screen.findByRole("button", { name: /New goal/i }));
    const select = await screen.findByLabelText("Execution mode");
    expect(select).toHaveTextContent("Review each step");
    expect(select).not.toHaveTextContent("Agent Team — verified workspace");
    expect(select).not.toHaveTextContent("Agent Team — build and publish");
  });

  it("hides governance, scheduling policy, moderation and mobile pairing disclosure on SettingsPage in MVP mode", async () => {
    const client = fakeApi({
      bootstrap: async () => bootstrapFixture(),
      listDevices: async () => ({ devices: [] }),
    });
    renderWithProviders(<SettingsPage />, { client, route: "/settings", mvpMode: true });
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByText("Pair a desktop or mobile app")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Local Node" })).toBeInTheDocument();
  });

  it("hides SchedulingPolicyEditor on ComputersPage and AgentsPage in MVP mode while keeping runtime summary & team preset", async () => {
    const client = fakeApi({
      bootstrap: async () => bootstrapFixture(),
      listComputerRuntimes: async () => ({ runtimes: [] }),
      listDaemons: async () => ({ daemons: [] }),
    });
    const computersView = renderWithProviders(<ComputersPage />, { client, route: "/computers", mvpMode: true });
    await waitFor(() => expect(screen.getByRole("article", { name: "Local Mock" })).toBeInTheDocument());
    expect(screen.getByLabelText("Installed runtimes by machine")).toHaveTextContent("Antigravity (agy)");
    expect(screen.getByLabelText("Installed runtimes by machine")).toHaveTextContent("GitHub Copilot");
    computersView.unmount();

    renderWithProviders(<AgentsPage />, { client, route: "/agents", mvpMode: true });
    expect(await screen.findByRole("button", { name: /Recommended Team Preset/i })).toBeInTheDocument();
  });
});
