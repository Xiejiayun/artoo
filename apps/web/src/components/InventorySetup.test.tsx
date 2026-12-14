// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AgentRuntime, SkillInstall } from "@artoo/domain";
import { bootstrapFixture, fakeApi, renderWithProviders } from "../test/utils.js";
import { AgentEnabledControl, AgentRegistration, SkillInstallForm } from "./InventorySetup.js";

const runtime: AgentRuntime = {
  id: "runtime_mock",
  organization_id: "org_default",
  computer_id: "computer_local_mock",
  runtime: "mock",
  version: "1.0",
  status: "available",
  capabilities: ["code.modify"],
  last_seen_at: "2026-10-01T00:00:00Z",
};
const manifest = {
  api_version: "v1alpha1",
  id: "review-kit",
  name: "Review kit",
  version: "1.0.0",
  capabilities: ["code.review"],
  compatible_runtimes: ["mock"],
  permissions: {
    filesystem: { read: ["src/**"], write: [] },
    network: { outbound: ["docs.example.com"] },
    secrets: ["REVIEW_SERVICE"],
    high_risk_actions: [{ action: "Publish review", risk: "high" }],
  },
  approval_risks: [{ action: "Send report", risk: "medium", reason: "Shares the report with the team" }],
};

describe("Resource setup", () => {
  it("confirms agent assignment availability only after the requested change succeeds", async () => {
    const instance = bootstrapFixture().agent_instances[0]!;
    const setAgentEnabled = vi.fn().mockResolvedValue({});
    renderWithProviders(<AgentEnabledControl instance={instance} />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture(), setAgentEnabled }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Disable agent" }));
    expect(setAgentEnabled).toHaveBeenCalledWith(instance.id, false, expect.any(String));
    expect(await screen.findByText("Agent disabled for future assignments.")).toBeInTheDocument();
  });

  it("reviews readable access before installing the exact manifest and scope", async () => {
    const user = userEvent.setup();
    const installSkill = vi.fn(async () => ({ skill: {} as SkillInstall }));
    renderWithProviders(<SkillInstallForm />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture(), installSkill }),
    });
    await user.click(await screen.findByRole("button", { name: "Install a skill manifest" }));
    await user.selectOptions(screen.getByLabelText("Install scope"), "organization");
    await user.click(screen.getByLabelText("Skill manifest (JSON)"));
    await user.paste(JSON.stringify(manifest));
    expect(screen.queryByRole("button", { name: "Install reviewed skill" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review manifest" }));
    const dialog = screen.getByRole("dialog", { name: "Install a skill" });
    for (const text of [
      "Files to read",
      "src/**",
      "Network destinations",
      "docs.example.com",
      "Secret references",
      "REVIEW_SERVICE",
      "High-risk actions",
      "Publish review",
      "Approval requirements",
      "Shares the report with the team",
    ])
      expect(within(dialog).getByText(text, { exact: true })).toBeVisible();
    expect(installSkill).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Install reviewed skill" }));
    await waitFor(() =>
      expect(installSkill).toHaveBeenCalledWith(
        expect.objectContaining({ project_id: null, enabled: true, manifest: expect.objectContaining(manifest) }),
        expect.any(String),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Skill installed.")).toBeInTheDocument();
  });

  it("requires a fresh review after editing the manifest and keeps invalid input editable", async () => {
    const user = userEvent.setup();
    const installSkill = vi.fn(async () => ({ skill: {} as SkillInstall }));
    renderWithProviders(<SkillInstallForm />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture(), installSkill }),
    });
    await user.click(await screen.findByRole("button", { name: "Install a skill manifest" }));
    await user.click(screen.getByLabelText("Skill manifest (JSON)"));
    await user.paste(JSON.stringify(manifest));
    await user.click(screen.getByRole("button", { name: "Review manifest" }));
    await user.click(screen.getByRole("button", { name: "Back to manifest" }));
    await user.clear(screen.getByLabelText("Skill manifest (JSON)"));
    await user.type(screen.getByLabelText("Skill manifest (JSON)"), "invalid JSON");
    await user.click(screen.getByRole("button", { name: "Review manifest" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install reviewed skill" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Skill manifest (JSON)")).toHaveValue("invalid JSON");
    expect(installSkill).not.toHaveBeenCalled();
  });

  it("registers the selected runtime and trimmed workspace in the current project's squad", async () => {
    const user = userEvent.setup();
    const registerAgent = vi.fn(async () => ({}));
    renderWithProviders(
      <AgentRegistration computerId="computer_local_mock" computerName="Local Mock" runtimes={[runtime]} />,
      { client: fakeApi({ bootstrap: async () => bootstrapFixture(), registerAgent }) },
    );
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    await user.selectOptions(screen.getByLabelText("Agent"), "__new__");
    await user.type(screen.getByLabelText("Agent display name"), " Code reviewer ");
    await user.selectOptions(screen.getByLabelText("Agent runtime"), "mock");
    await user.type(screen.getByLabelText("Agent workspace path"), " C:/workspace/team ");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" }));
    await waitFor(() =>
      expect(registerAgent).toHaveBeenCalledWith(
        "computer_local_mock",
        {
          project_id: "proj_artoo",
          runtime: "mock",
          workspace_root: "C:/workspace/team",
          display_name: "Code reviewer",
        },
        expect.any(String),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Instance created. Find it in your Agent Squad.")).toBeInTheDocument();
  });

  it("explains missing runtimes and prevents registration", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AgentRegistration computerId="computer_local_mock" runtimes={[]} />, {
      client: fakeApi({ bootstrap: async () => bootstrapFixture() }),
    });
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    expect(screen.getByText(/No runtimes reported yet/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Agent workspace path"), "C:/workspace/team");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" })).toBeDisabled();
  });

  it("reuses an existing Agent and its capabilities with a machine-advertised workspace", async () => {
    const user = userEvent.setup();
    const registerAgent = vi.fn(async () => ({}));
    renderWithProviders(
      <AgentRegistration
        computerId="computer_local_mock"
        runtimes={[{ ...runtime, capabilities: ["code.modify", "test.run"] }]}
        allowedRoots={["C:/ArtooWorkspaces"]}
      />,
      { client: fakeApi({ bootstrap: async () => bootstrapFixture(), registerAgent }) },
    );
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    expect(screen.getByLabelText("Agent")).toHaveValue("agent_mock_coder");
    expect(screen.getByLabelText("Agent workspace path")).toHaveValue("C:/ArtooWorkspaces");
    expect(screen.queryByLabelText("Agent display name")).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" }));
    await waitFor(() =>
      expect(registerAgent).toHaveBeenCalledWith(
        "computer_local_mock",
        {
          project_id: "proj_artoo",
          agent_id: "agent_mock_coder",
          runtime: "mock",
          workspace_root: "C:/ArtooWorkspaces",
        },
        expect.any(String),
      ),
    );
  });

  it("prevents assigning an existing Agent to an incompatible runtime", async () => {
    const user = userEvent.setup();
    const registerAgent = vi.fn(async () => ({}));
    renderWithProviders(
      <AgentRegistration computerId="computer_local_mock" runtimes={[runtime]} allowedRoots={["C:/ArtooWorkspaces"]} />,
      { client: fakeApi({ bootstrap: async () => bootstrapFixture(), registerAgent }) },
    );
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    expect(screen.getByRole("option", { name: /mock · incompatible capabilities/ })).toBeDisabled();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" })).toBeDisabled();
    expect(registerAgent).not.toHaveBeenCalled();
  });

  it("switches from Antigravity to Grok without carrying over a different CLI's model or effort", async () => {
    const user = userEvent.setup();
    const registerAgent = vi.fn(async () => ({}));
    const capabilities = ["code.read", "code.modify", "code.review"] as AgentRuntime["capabilities"];
    renderWithProviders(
      <AgentRegistration
        computerId="computer_local_mock"
        runtimes={[
          { ...runtime, id: "rt_agy", runtime: "agy", capabilities },
          { ...runtime, id: "rt_grok", runtime: "grok", capabilities },
        ]}
        allowedRoots={["C:/ArtooWorkspaces"]}
      />,
      { client: fakeApi({ bootstrap: async () => bootstrapFixture(), registerAgent }) },
    );
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    await user.selectOptions(screen.getByLabelText("Agent"), "__new__");
    await user.type(screen.getByLabelText("Agent display name"), "Workspace reader");
    await user.type(screen.getByLabelText("Model (optional)"), "gemini-fixture");
    await user.selectOptions(screen.getByLabelText("Thinking effort"), "medium");
    await user.selectOptions(screen.getByLabelText("Workspace access"), "readonly");
    await user.selectOptions(screen.getByLabelText("Agent runtime"), "grok");
    expect(screen.getByLabelText("Model (optional)")).toHaveValue("");
    expect(screen.getByLabelText("Thinking effort")).toHaveValue("");
    expect(screen.getByText(/Uses xAI Grok Build/)).toBeVisible();
    await user.type(screen.getByLabelText("Model (optional)"), "grok-fixture");
    await user.selectOptions(screen.getByLabelText("Thinking effort"), "high");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" }));
    await waitFor(() =>
      expect(registerAgent).toHaveBeenCalledWith(
        "computer_local_mock",
        {
          project_id: "proj_artoo",
          runtime: "grok",
          display_name: "Workspace reader",
          workspace_root: "C:/ArtooWorkspaces",
          execution_config: {
            version: 1,
            model: "grok-fixture",
            thinking_effort: "high",
            workspace_access: "readonly",
          },
        },
        expect.any(String),
      ),
    );
  });

  it("supports workspace-capable agy/copilot runtimes with model, thinking effort, and workspace access", async () => {
    const user = userEvent.setup();
    const registerAgent = vi.fn(async () => ({}));
    const agyRuntime: AgentRuntime = {
      ...runtime,
      id: "runtime_agy",
      runtime: "agy",
      capabilities: ["code.read", "code.modify", "code.review", "test.run"],
    };
    renderWithProviders(
      <AgentRegistration
        computerId="computer_local_mock"
        runtimes={[agyRuntime]}
        allowedRoots={["C:/ArtooWorkspaces"]}
      />,
      { client: fakeApi({ bootstrap: async () => bootstrapFixture(), registerAgent }) },
    );
    await user.click(await screen.findByRole("button", { name: "Create instance" }));
    expect(screen.getByRole("option", { name: "agy · available" })).toBeEnabled();
    await user.type(screen.getByLabelText("Model (optional)"), "gemini-4-neon");
    await user.selectOptions(screen.getByLabelText("Thinking effort"), "high");
    await user.selectOptions(screen.getByLabelText("Workspace access"), "readonly");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create instance" }));
    await waitFor(() =>
      expect(registerAgent).toHaveBeenCalledWith(
        "computer_local_mock",
        {
          project_id: "proj_artoo",
          agent_id: "agent_mock_coder",
          runtime: "agy",
          workspace_root: "C:/ArtooWorkspaces",
          execution_config: {
            version: 1,
            model: "gemini-4-neon",
            thinking_effort: "high",
            workspace_access: "readonly",
          },
        },
        expect.any(String),
      ),
    );
  });
});
