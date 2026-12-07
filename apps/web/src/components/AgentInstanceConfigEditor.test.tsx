// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { bootstrapFixture, fakeApi, renderWithProviders } from "../test/utils.js";
import { AgentInstanceConfigEditor } from "./AgentInstanceConfigEditor.js";

describe("AgentInstanceConfigEditor", () => {
  it("edits model, thinking effort, workspace access and workspace root via PATCH /agent-instances/:id", async () => {
    const user = userEvent.setup();
    const base = bootstrapFixture();
    const instance = {
      ...base.agent_instances[0]!,
      runtime: "codex",
      execution_config: {
        version: 1 as const,
        model: "gpt-5.4",
        thinking_effort: "medium" as const,
        workspace_access: "workspace_rw" as const,
      },
    };
    const updateAgentInstance = vi.fn(async () => ({ agent_instance: instance }));

    renderWithProviders(<AgentInstanceConfigEditor instance={instance} agentName="Architect" role="owner" />, {
      client: fakeApi({
        bootstrap: async () => base,
        updateAgentInstance,
      }),
    });

    await user.click(screen.getByRole("button", { name: /Configure model & effort/i }));
    const dialog = screen.getByRole("dialog", { name: "Configure Architect" });
    const modelInput = within(dialog).getByLabelText("Model (optional)");
    expect(modelInput).toHaveValue("gpt-5.4");

    await user.clear(modelInput);
    await user.type(modelInput, "gpt-6.2-sol");
    await user.selectOptions(within(dialog).getByLabelText("Thinking effort"), "xhigh");
    await user.selectOptions(within(dialog).getByLabelText("Workspace access"), "readonly");
    await user.click(within(dialog).getByRole("button", { name: "Save settings" }));

    await waitFor(() =>
      expect(updateAgentInstance).toHaveBeenCalledWith(
        instance.id,
        {
          execution_config: {
            version: 1,
            model: "gpt-6.2-sol",
            thinking_effort: "xhigh",
            workspace_access: "readonly",
          },
        },
        expect.any(String),
      ),
    );
  });

  it("rejects invalid model IDs client-side before sending a request", async () => {
    const user = userEvent.setup();
    const instance = { ...bootstrapFixture().agent_instances[0]!, runtime: "agy" };
    const updateAgentInstance = vi.fn();

    renderWithProviders(<AgentInstanceConfigEditor instance={instance} agentName="UI Designer" role="admin" />, {
      client: fakeApi({ updateAgentInstance }),
    });

    await user.click(screen.getByRole("button", { name: /Configure model & effort/i }));
    const dialog = screen.getByRole("dialog", { name: "Configure UI Designer" });
    await user.type(within(dialog).getByLabelText("Model (optional)"), "bad model;rm -rf");
    await user.click(within(dialog).getByRole("button", { name: "Save settings" }));

    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    expect(updateAgentInstance).not.toHaveBeenCalled();
  });

  it("hides configuration control for non-admin members", () => {
    const instance = bootstrapFixture().agent_instances[0]!;
    renderWithProviders(<AgentInstanceConfigEditor instance={instance} agentName="Coder" role="member" />, {
      client: fakeApi({}),
    });
    expect(screen.queryByRole("button", { name: /Configure model & effort/i })).not.toBeInTheDocument();
  });
});
