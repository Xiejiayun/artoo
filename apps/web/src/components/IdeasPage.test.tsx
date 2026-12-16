// @vitest-environment jsdom
import type { IdeaDisagreementV1, IdeaMessageV1, ProjectIdeaV1 } from "@artoo/domain";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api/client.js";
import { bootstrapFixture, fakeApi, renderWithProviders, taskFixture } from "../test/utils.js";
import { IdeasPage } from "./IdeasPage.js";

const idea: ProjectIdeaV1 = {
  id: "idea_1",
  organization_id: "org_default",
  project_id: "proj_artoo",
  title: "Filterable changelog site",
  prompt: "Build a filterable changelog site with version detail pages.",
  status: "discussing",
  discussion_mode: "auto",
  current_round: 2,
  max_rounds: 5,
  proposal_summary: null,
  split_draft: [
    {
      key: "filter",
      code: "CL-101",
      title: "Filterable changelog list",
      description: "Filter entries by release tag and severity",
      priority: "p1",
      owner_role: "coding",
      acceptance_criteria: ["Tag filter updates URL and list"],
      depends_on_keys: [],
      required_capabilities: ["code.modify"],
    },
    {
      key: "detail",
      code: "CL-102",
      title: "Version detail view",
      description: "Render markdown release notes per version",
      priority: "p2",
      owner_role: "coding",
      acceptance_criteria: ["Version route loads markdown"],
      depends_on_keys: ["filter"],
      required_capabilities: ["code.modify"],
    },
  ],
  revision: 1,
  source_task_id: null,
  source_requirement_id: null,
  created_by_user_id: "user_1",
  created_at: "2026-11-16T00:00:00Z",
  updated_at: "2026-11-16T00:05:00Z",
};

const openDisagreement: IdeaDisagreementV1 = {
  id: "dis_1",
  organization_id: "org_default",
  idea_id: idea.id,
  idea_revision: 1,
  question: "Default sort order for changelog entries?",
  positions_summary: "Newest first vs grouped by major version",
  options: ["Newest first", "Grouped by major"],
  status: "open",
  resolution_text: null,
  resolution_decision_id: null,
  resolved_by_user_id: null,
  resolved_by_agent_id: null,
  resolved_at: null,
  created_at: "2026-11-16T00:01:00Z",
};

const messages: IdeaMessageV1[] = [
  {
    id: "msg_1",
    organization_id: "org_default",
    idea_id: idea.id,
    actor_type: "agent",
    actor_id: "agent_architect",
    round: 1,
    body: "Propose splitting list filtering and detail view into two requirements.",
    created_at: "2026-11-16T00:02:00Z",
  },
];

function client(overrides: Partial<ApiClient> = {}) {
  return fakeApi({
    bootstrap: async () => bootstrapFixture(),
    listProjectIdeas: async () => ({ ideas: [idea] }),
    getIdeaDetail: async () => ({
      idea,
      disagreements: [openDisagreement],
      messages,
      requirements: [],
    }),
    ...overrides,
  });
}

describe("IdeasPage", () => {
  it("renders verifiable round and disagreement telemetry with zero fabricated consensus percentages", async () => {
    const { container } = renderWithProviders(<IdeasPage />, { route: "/ideas?project=proj_artoo", client: client() });

    expect(await screen.findByRole("heading", { name: "Ideas & Requirement Split" })).toBeInTheDocument();
    expect(await screen.findByText("Round 2 / 5")).toBeInTheDocument();
    expect(screen.getByText("1 open disagreement")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/consensus %|共识百分比/i);

    const thread = screen.getByRole("region", { name: "Idea discussion thread" });
    expect(within(thread).getByText("Architect")).toBeInTheDocument();
    expect(within(thread).getByText("R1")).toBeInTheDocument();
  });

  it("blocks materialization while disagreements are open, resolves via option or custom text, and materializes selected items", async () => {
    let currentDisagreement = openDisagreement;
    const resolveIdeaDisagreement = vi
      .fn<ApiClient["resolveIdeaDisagreement"]>()
      .mockImplementation(async (_ideaId, _disId, body) => {
        currentDisagreement = {
          ...openDisagreement,
          status: "resolved",
          resolution_text: body.resolution_text,
          resolved_by_user_id: "user_1",
        };
        return { disagreement: currentDisagreement, idea };
      });
    const materializeIdea = vi.fn<ApiClient["materializeIdea"]>().mockResolvedValue({
      idea: { ...idea, status: "materialized" },
      requirements: [],
      tasks: [taskFixture({ id: "task_1", title: "Filterable changelog list", status: "ready" })],
      replayed: false,
    });

    renderWithProviders(<IdeasPage />, {
      route: "/ideas?project=proj_artoo",
      client: client({
        getIdeaDetail: async () => ({
          idea,
          disagreements: [currentDisagreement],
          messages,
          requirements: [],
        }),
        resolveIdeaDisagreement,
        materializeIdea,
      }),
    });

    const materializeBtn = await screen.findByRole("button", { name: /Materialize into Requirements & Tasks/i });
    expect(materializeBtn).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Decide: Newest first" }));
    expect(resolveIdeaDisagreement).toHaveBeenCalledWith(idea.id, openDisagreement.id, {
      resolution_text: "Newest first",
      decider_kind: "user",
    });

    await waitFor(() => expect(screen.getByText(/Resolved:/)).toBeInTheDocument());
    expect(materializeBtn).toBeEnabled();

    const splitSection = screen.getByRole("region", { name: "Requirement split draft" });
    const checkboxes = within(splitSection).getAllByRole("checkbox");
    await userEvent.click(checkboxes[1]!);

    await userEvent.click(materializeBtn);
    await waitFor(() =>
      expect(materializeIdea).toHaveBeenCalledWith(idea.id, {
        selected_keys: ["filter"],
        decider_kind: "user",
      }),
    );
  });
});
