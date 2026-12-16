// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api/client.js";
import { fakeApi, renderWithProviders } from "../test/utils.js";
import { LiveDeploymentPanel } from "./LiveDeploymentPanel.js";

const sha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const digest = `sha256:${"c".repeat(64)}`;

describe("LiveDeploymentPanel", () => {
  it("renders verified live deployment chips and submits business acceptance or rejection", async () => {
    const submitLiveBusinessAcceptance = vi
      .fn<ApiClient["submitLiveBusinessAcceptance"]>()
      .mockResolvedValue({ deployment: {} });

    renderWithProviders(<LiveDeploymentPanel projectId="proj_artoo" />, {
      client: fakeApi({
        listLiveDeployments: async () => ({
          deployments: [
            {
              id: "dep_1",
              target_environment: "https://changelog.example.com",
              deployed_commit_sha: sha,
              expected_release_id: "rel_42",
              expected_artifact_digest: digest,
              status: "healthy_verified",
              business_acceptance: null,
              updated_at: "2026-11-16T00:00:00Z",
            },
          ],
        }),
        submitLiveBusinessAcceptance,
      }),
    });

    expect(await screen.findByText("https://changelog.example.com")).toBeInTheDocument();
    expect(screen.getByText("LIVE VERSION VERIFIED")).toBeInTheDocument();
    expect(screen.getByText(sha.slice(0, 12))).toBeInTheDocument();
    expect(screen.getByText("rel_42")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Confirm business acceptance" }));
    await waitFor(() =>
      expect(submitLiveBusinessAcceptance).toHaveBeenCalledWith("proj_artoo", "dep_1", {
        outcome: "accepted",
        checklist: [
          {
            item: "Verified live target URL, release identity, and key product workflow",
            passed: true,
          },
        ],
      }),
    );
  });

  it("withholds business acceptance controls when live probe reports version mismatch or rollback", async () => {
    renderWithProviders(<LiveDeploymentPanel projectId="proj_artoo" />, {
      client: fakeApi({
        listLiveDeployments: async () => ({
          deployments: [
            {
              id: "dep_mismatch",
              target_environment: "https://staging.example.com",
              deployed_commit_sha: sha,
              expected_release_id: "rel_43",
              expected_artifact_digest: digest,
              status: "version_mismatch",
              business_acceptance: null,
              updated_at: "2026-11-16T00:00:00Z",
            },
          ],
        }),
      }),
    });

    expect(await screen.findByText("VERSION MISMATCH (BLOCKED)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm business acceptance" })).not.toBeInTheDocument();
  });
});
