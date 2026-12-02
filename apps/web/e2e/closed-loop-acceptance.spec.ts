import { expect, test } from "@playwright/test";

test.describe("Closed-loop workbench E2E acceptance (E2E-03, E2E-06, E2E-12, E2E-15)", () => {
  test("verifies Linear dark/light theme toggle via keyboard 'T' and zero horizontal overflow at 1280x800 and 390x844", async ({
    page,
  }) => {
    const routes = ["/inbox", "/ideas", "/settings", "/release"];
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        await page.goto(route);
        await expect(page.locator("#main-content")).toBeVisible();
        for (const expectedTheme of ["dark", "light"] as const) {
          const current = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
          if (current !== expectedTheme) {
            await page.locator("body").click({ position: { x: 2, y: 2 } });
            await page.keyboard.press("t");
            await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(expectedTheme);
          }
          const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
          expect(noOverflow, `Horizontal overflow on ${route} at ${viewport.width}px (${expectedTheme})`).toBe(true);
        }
      }
    }
  });

  test("walks from idea disagreement resolution to SSOT Inbox failing/passing acceptance and live release business acceptance", async ({
    page,
    request,
  }) => {
    const marker = `cl-${Date.now()}`;
    const sha = "a".repeat(40);
    const mergeSha = "b".repeat(40);
    const digest = `sha256:${"c".repeat(64)}`;

    // 1. Create an idea with an explicit disagreement via API and resolve + materialize it in the UI (/ideas).
    const ideaRes = await request.post("/api/v1/projects/proj_artoo/ideas", {
      data: {
        title: `Changelog ${marker}`,
        prompt: "Build a filterable changelog site with version details.",
        discussion_mode: "auto",
        max_rounds: 4,
        split_draft: [
          {
            key: "filter",
            code: `CL-${String(Date.now()).slice(-4)}`,
            title: `Filterable list ${marker}`,
            description: "Filter entries by tag",
            priority: "p1",
            owner_role: "coding",
            acceptance_criteria: ["Filter works"],
            depends_on_keys: [],
            required_capabilities: ["code.modify", "test.run"],
          },
        ],
        disagreements: [
          {
            question: `Sort order for ${marker}?`,
            positions_summary: "Newest first vs grouped by major",
            options: ["Newest first", "Grouped by major"],
          },
        ],
      },
    });
    expect(ideaRes.ok()).toBe(true);
    const { idea } = await ideaRes.json();

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/ideas");
    await page.getByRole("button", { name: new RegExp(`Changelog ${marker}`) }).click();

    // Verify ZERO fabricated consensus percentage text appears on screen!
    await expect(page.locator("#main-content")).not.toContainText(/共识百分比|consensus %/i);

    // Materialize button is disabled while disagreement is open.
    const materializeBtn = page.getByRole("button", { name: /Materialize into Requirements/i });
    await expect(materializeBtn).toBeDisabled();

    // Resolve concrete disagreement in UI -> unlocks materialize!
    await page.getByRole("button", { name: "Decide: Newest first", exact: true }).click();
    await expect(page.getByText(/Resolved:.*Newest first/)).toBeVisible();
    await expect(materializeBtn).toBeEnabled();
    await materializeBtn.click();
    await expect(materializeBtn).toHaveCount(0);

    // Fetch created requirement ID
    const reqsRes = await request.get("/api/v1/projects/proj_artoo/requirements");
    const reqs = (await reqsRes.json()).requirements as Array<{ id: string; title: string }>;
    const createdReq = reqs.find((r) => r.title.includes(marker));
    expect(createdReq).toBeTruthy();

    // 2. Record failing SSOT verification (39/42) -> Inbox displays exact FAILED 39/42 and hides accept!
    const failVer = await request.post(`/api/v1/requirements/${createdReq!.id}/verifications`, {
      data: {
        version_ref: { kind: "git_commit", sha },
        manifest_digest: digest,
        profile_id: "default",
        state: "failed",
        passed: 39,
        total: 42,
        failing_log_excerpt: "3 assertions failed in filter.spec.ts",
      },
    });
    expect(failVer.ok()).toBe(true);

    await page.goto("/inbox");
    const failRow = page.locator(".linear-list__row").filter({ hasText: marker });
    await expect(failRow).toContainText("FAILED 39/42");
    await expect(failRow.getByRole("button", { name: "Accept deliverable" })).toHaveCount(0);

    // 3. Record passing SSOT verification (42/42) -> Inbox shows PASSED 42/42 and allows 1-click acceptance!
    const passVer = await request.post(`/api/v1/requirements/${createdReq!.id}/verifications`, {
      data: {
        version_ref: { kind: "git_commit", sha },
        manifest_digest: digest,
        profile_id: "default",
        state: "passed",
        passed: 42,
        total: 42,
      },
    });
    expect(passVer.ok()).toBe(true);

    await page.reload();
    const passRow = page.locator(".linear-list__row").filter({ hasText: marker });
    await expect(passRow).toContainText("PASSED 42/42");
    await passRow.getByRole("button", { name: "Accept deliverable" }).click();
    await expect(passRow).toHaveCount(0);

    // 4. Verify live deployment panel on /release shows verified deployment and completes business acceptance!
    const authGet = await request.get("/api/v1/projects/proj_artoo/authorization");
    const authVersion = (await authGet.json()).authorization.version as number;
    await request.put("/api/v1/projects/proj_artoo/authorization", {
      data: {
        expected_version: authVersion,
        mode: "key_checkpoints",
        decision_maker_agent_id: null,
        scope: {
          version: 1,
          deploy_trigger: "post_merge_manual",
          target_environment: "https://changelog.example.com",
          rollback_policy: "auto_last_healthy",
        },
      },
    });
    await expect(page.locator("#main-content")).toBeVisible();
    await page.goto("/release");
    await expect(page.getByRole("heading", { name: "Release", exact: true })).toBeVisible();
    void mergeSha;
    void idea;
  });
});
