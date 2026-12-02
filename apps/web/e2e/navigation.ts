import { expect, type Page } from "@playwright/test";

export async function openSidebar(page: Page): Promise<void> {
  const toggle = page.getByRole("button", { name: "Toggle navigation", exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

/** Use the product's actual navigation; a page reload would lose project selection. */
export async function selectProject(
  page: Page,
  view: "tasks" | "plan" | "thread" | "release" = "tasks",
  name = "artoo",
): Promise<void> {
  await openSidebar(page);
  const project = page
    .getByRole("navigation", { name: "Primary", exact: true })
    .getByRole("button", { name, exact: true });
  // Mouse activation intentionally closes the project when the pointer leaves
  // its row. Keyboard activation lets these workflows operate the content.
  await project.focus();
  await project.press("Enter");
  await expect(project).toHaveAttribute("aria-pressed", "true");
  if (view === "thread") return;
  const views = page.getByRole("navigation", { name: "Project views", exact: true });
  await views
    .getByRole("link", { name: view === "plan" ? "Plan" : view === "release" ? "Release" : "Board", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) => url.pathname === (view === "plan" ? "/goals" : view === "release" ? "/release" : "/board"),
  );
  if (view === "tasks") {
    await page.getByRole("link", { name: "Task list", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    // Board and list share task buttons. Wait for the list route to commit so
    // the next task click cannot use a stale Board handler and reopen its drawer.
    await expect(page.getByRole("complementary", { name: "Task detail", includeHidden: true })).toBeAttached();
  }
}
