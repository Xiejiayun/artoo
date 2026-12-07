// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RECOMMENDED_TEAM_PRESETS_V1 } from "@artoo/domain";
import { bootstrapFixture, fakeApi, renderWithProviders } from "../test/utils.js";
import { TeamPresetModal } from "./TeamPresetModal.js";

describe("TeamPresetModal", () => {
  it("renders all 4 editable recommended slots, flags missing CLIs with 1-click swap, and provisions via API", async () => {
    const user = userEvent.setup();
    const bootstrap = bootstrapFixture();
    const provisionProjectTeam = vi.fn(async (_projectId: string, _members: unknown[]) => ({
      agents: [],
      agent_instances: [bootstrap.agent_instances[0]!, bootstrap.agent_instances[0]!, bootstrap.agent_instances[0]!],
    }));

    renderWithProviders(
      <TeamPresetModal open onClose={vi.fn()} bootstrap={bootstrap} defaultProjectId="proj_artoo" />,
      {
        client: fakeApi({
          bootstrap: async () => bootstrap,
          listTeamPresets: async () => ({ presets: [...RECOMMENDED_TEAM_PRESETS_V1] }),
          listDaemons: async () => ({
            daemons: [
              {
                computer_id: "computer_local_mock",
                display_name: "Local Mock",
                status: "online",
                connected: true,
                last_heartbeat_at: "2026-12-07T00:00:00Z",
                heartbeat_age_ms: 1000,
                active_runs: 0,
                runtimes: [
                  {
                    id: "rt_codex",
                    organization_id: "org_default",
                    computer_id: "computer_local_mock",
                    runtime: "codex",
                    version: "0.173.0",
                    status: "available",
                    capabilities: ["code.read", "code.modify", "code.review", "test.run"],
                    last_seen_at: "2026-12-07T00:00:00Z",
                  },
                ],
                workspace_roots: { version: 1, paths: ["C:/ArtooWorkspaces/app"] },
              },
            ],
          }),
          listComputerRuntimes: async () => ({
            runtimes: [
              {
                id: "rt_codex",
                organization_id: "org_default",
                computer_id: "computer_local_mock",
                runtime: "codex",
                version: "0.173.0",
                status: "available",
                capabilities: ["code.read", "code.modify", "code.review", "test.run"],
                last_seen_at: "2026-12-07T00:00:00Z",
              },
            ],
          }),
          provisionProjectTeam,
        }),
      },
    );

    const dialog = await screen.findByRole("dialog", { name: "Provision Recommended Agent Team" });
    const architectSlot = within(dialog).getByRole("group", { name: "Team slot Architect" });
    const uiDesignerSlot = within(dialog).getByRole("group", { name: "Team slot UI Designer" });
    const coderSlot = within(dialog).getByRole("group", { name: "Team slot Coding Engineer" });
    const reviewerSlot = within(dialog).getByRole("group", { name: "Team slot Code Reviewer" });
    expect(architectSlot).toBeInTheDocument();
    expect(uiDesignerSlot).toBeInTheDocument();
    expect(coderSlot).toBeInTheDocument();
    expect(reviewerSlot).toBeInTheDocument();

    // Antigravity (agy) is not installed on this machine; UI highlights it and offers 1-click switch to Codex
    const switchBtn = await within(uiDesignerSlot).findByRole("button", { name: /Switch to Codex/i });
    await user.click(switchBtn);
    expect(within(uiDesignerSlot).getByLabelText("CLI runtime")).toHaveValue("codex");

    // Edit Architect model & thinking effort
    await user.type(within(architectSlot).getByLabelText("Model (optional)"), "gpt-6.2-sol");
    await user.selectOptions(within(architectSlot).getByLabelText("Thinking effort"), "xhigh");

    // Disable Code Reviewer slot so only 3 slots are provisioned
    await user.click(within(reviewerSlot).getByRole("checkbox"));
    expect(within(dialog).getByRole("button", { name: "Provision 3 agents" })).toBeEnabled();

    await user.click(within(dialog).getByRole("button", { name: "Provision 3 agents" }));

    await waitFor(() => expect(provisionProjectTeam).toHaveBeenCalledOnce());
    const [projectIdArg, membersArg] = provisionProjectTeam.mock.calls[0]!;
    expect(projectIdArg).toBe("proj_artoo");
    expect(membersArg).toHaveLength(3);
    expect(membersArg[0]).toMatchObject({
      computer_id: "computer_local_mock",
      runtime: "codex",
      display_name: "Architect",
      kind: "planner",
      execution_config: {
        version: 1,
        model: "gpt-6.2-sol",
        thinking_effort: "xhigh",
        workspace_access: "readonly",
      },
    });
    expect(membersArg[1]).toMatchObject({
      runtime: "codex",
      display_name: "UI Designer",
    });
  });
});
