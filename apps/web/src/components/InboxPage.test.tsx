// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { fakeApi, renderWithProviders } from "../test/utils.js";
import { InboxPage } from "./InboxPage.js";

describe("InboxPage", () => {
  it("renders summary telemetry, verification/decision badges, and inline deliverable acceptance", async () => {
    const acceptRequirement = vi.fn().mockResolvedValue({ requirement: {} });
    const getUnifiedInbox = vi.fn().mockResolvedValue({
      version: 1,
      counts: {
        decision_needed: 1,
        verification_failed: 1,
        ready_for_acceptance: 1,
        blocker_open: 0,
      },
      items: [
        {
          id: "item_1",
          kind: "decision_needed",
          entity_id: "dis_1",
          project_id: "proj_artoo",
          project_name: "artoo",
          title: "Choose sorting order",
          reason: "Open disagreement in Ideas",
          affected_code: null,
          verification: null,
          created_at: "2026-12-16T00:00:00Z",
        },
        {
          id: "item_2",
          kind: "verification_failed",
          entity_id: "req_1",
          project_id: "proj_artoo",
          project_name: "artoo",
          title: "Filterable changelog",
          reason: "3 assertions failed",
          affected_code: "CL-101",
          verification: { state: "failed", passed: 39, total: 42 },
          created_at: "2026-12-16T00:00:00Z",
        },
        {
          id: "item_3",
          kind: "ready_for_acceptance",
          entity_id: "req_2",
          project_id: "proj_artoo",
          project_name: "artoo",
          title: "Search bar filter",
          reason: "All checks passed",
          affected_code: "CL-102",
          verification: { state: "passed", passed: 42, total: 42 },
          created_at: "2026-12-16T00:00:00Z",
        },
      ],
    });

    renderWithProviders(<InboxPage />, {
      client: fakeApi({ getUnifiedInbox, acceptRequirement }),
      route: "/inbox",
    });

    expect(await screen.findByRole("heading", { name: "Needs your attention", level: 1 })).toBeInTheDocument();
    const queue = within(await screen.findByRole("list", { name: "Attention queue" }));
    expect(queue.getByText("DECISION NEEDED")).toBeInTheDocument();
    expect(queue.getByText("FAILED 39/42")).toBeInTheDocument();
    expect(queue.getByText("PASSED 42/42")).toBeInTheDocument();
    expect(queue.getByText("CL-101")).toBeInTheDocument();
    expect(queue.getByRole("link", { name: "Decide in Ideas" })).toHaveAttribute("href", "/ideas");

    await userEvent.click(queue.getByRole("button", { name: "Accept deliverable" }));
    expect(acceptRequirement).toHaveBeenCalledWith("req_2");
  });

  it("renders empty state linking to Ideas when queue is clear", async () => {
    const getUnifiedInbox = vi.fn().mockResolvedValue({
      version: 1,
      counts: {
        decision_needed: 0,
        verification_failed: 0,
        ready_for_acceptance: 0,
        blocker_open: 0,
      },
      items: [],
    });

    renderWithProviders(<InboxPage />, {
      client: fakeApi({ getUnifiedInbox }),
      route: "/inbox",
    });

    expect(await screen.findByText("Nothing waiting on you")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Ideas" })).toHaveAttribute("href", "/ideas");
  });
});
