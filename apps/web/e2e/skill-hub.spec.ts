import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createArtoodNode } from "../../artood/dist/node-runner.js";
import { createNativeSkillInstaller } from "../../artood/dist/skill-installer.js";
import { createNativeSkillSampler } from "../../artood/dist/native-skills.js";
import { createRegistryHeartbeat } from "../../artood/dist/heartbeat.js";

const live = process.env.ARTOO_LIVE_SKILL_CATALOG === "1";
const skillId = live ? "writing-plans" : "acceptance-notes";
const source = live ? "obra/superpowers" : "artoo-fixture/delivery";
const query = live ? "writing-plans" : "acceptance notes";

async function pair(request: APIRequestContext, name: string) {
  const platform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  const pairing = await request.post("/api/v1/devices/pairings", { data: {} });
  expect(pairing.ok()).toBe(true);
  const claim = await request.post("/api/v1/devices/claim", {
    data: { code: (await pairing.json()).code, platform, app_version: "skill-hub-test", display_name: name },
  });
  expect(claim.ok()).toBe(true);
  const { device, node_token } = await claim.json();
  const enrollment = await request.post(`/api/v1/devices/${device.id}/enroll`, { data: {} });
  expect(enrollment.ok()).toBe(true);
  const { computer_id: nodeId } = await enrollment.json();
  const home = await mkdtemp(join(await realpath(tmpdir()), "artoo-hub-"));
  const registry = { resolve: () => undefined, runtimes: () => [{ runtime: "codex", capabilities: [] }] };
  const sampler = createNativeSkillSampler({ env: {}, home, workspaceRoots: [home] });
  const node = createArtoodNode({
    url: `ws://127.0.0.1:${process.env.ARTOO_PORT ?? "4010"}/api/v1/node?token=${encodeURIComponent(node_token)}`,
    hello: {
      kind: "node.hello",
      node_id: nodeId,
      protocol_version: "2026-06-11",
      artood_version: "fixture",
      machine: { hostname: name, os: platform, arch: "x64" },
    },
    registry,
    heartbeat: createRegistryHeartbeat({ nodeId, registry, nativeSkillsForRuntime: sampler }),
    heartbeatIntervalMs: 1200,
    skillInstaller: createNativeSkillInstaller({
      nodeId,
      env: {},
      home,
      available: (runtime) => runtime === "codex",
      invalidate: sampler.invalidate,
    }),
  });
  return {
    node,
    nodeId,
    home,
    async close() {
      await node.stop();
      try {
        const revoked = await request.post(`/api/v1/devices/${device.id}/revoke`, { data: {} });
        expect(revoked.ok()).toBe(true);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  };
}

test(`skill catalog (${live ? "live public source" : "controlled source"}) → paired machines → software delivery plan`, async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(live ? 150000 : 90000);
  const machines: Awaited<ReturnType<typeof pair>>[] = [];
  try {
    const first = await pair(request, "Build laptop");
    machines.push(first);
    const second = await pair(request, "Review desktop");
    machines.push(second);
    await first.node.start();
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/v1/skills/machines")).json()).machines?.find(
            (item) => item.computer_id === first.nodeId,
          )?.runtimes,
      )
      .toContain("codex");
    await page.goto("/skills");
    await page.getByRole("link", { name: "Online catalog" }).click();
    const box = page.getByRole("searchbox", { name: "Search online skills" });
    await box.fill(query);
    await box.press("Enter");
    const hit = page.getByRole("article", { name: skillId, exact: true }).filter({ hasText: source });
    await expect(hit).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: testInfo.outputPath("catalog.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath("mobile.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await hit.getByRole("button", { name: "Review & install" }).click();
    const dialog = page.getByRole("dialog", { name: "Review & install" });
    await expect(dialog).toBeVisible({ timeout: live ? 55000 : 15000 });
    await dialog.getByText("Read SKILL.md").click();
    await expect(dialog.locator("pre")).toContainText(skillId);
    await expect(dialog.locator("pre b")).toHaveCount(0);
    await dialog.getByText("Read SKILL.md").click();
    await expect(dialog.getByLabel(/Review desktop/)).toBeEnabled();
    await dialog.getByRole("button", { name: /All eligible/ }).click();
    await expect(dialog.getByLabel(/Build laptop/)).toBeChecked();
    await expect(dialog.getByLabel(/Review desktop/)).toBeChecked();
    for (const row of await dialog.locator(".skill-machines label").all()) {
      const id = await row.getAttribute("title");
      const checkbox = row.getByRole("checkbox");
      if (id !== first.nodeId && id !== second.nodeId && (await checkbox.isChecked())) await checkbox.uncheck();
    }
    await expect(dialog.locator(".skill-machines input:checked")).toHaveCount(2);
    const install = dialog.getByRole("button", { name: "Install on 2 machines" });
    await expect(install).toBeDisabled();
    await dialog.getByLabel(/I reviewed this source/).check();
    await page.screenshot({ path: testInfo.outputPath("review.png") });
    await install.click();
    const history = page
      .getByRole("article", { name: skillId, exact: true })
      .filter({ hasText: "Review desktop" })
      .first();
    await expect(history).toContainText("1 / 2 confirmed");
    await expect(history).toContainText("Queued");
    await page.reload();
    await expect(history).toContainText("1 / 2 confirmed");
    await second.node.start();
    await expect(history).toContainText("2 / 2 confirmed");
    await page.screenshot({ path: testInfo.outputPath("receipts.png") });
    for (const machine of machines) {
      const directory = join(machine.home, ".codex", "skills", skillId);
      expect(await readFile(join(directory, "SKILL.md"), "utf8")).toContain(skillId);
      if (!live)
        expect(await readFile(join(directory, "references/notes.txt"), "utf8")).toBe("Controlled test resource");
      await expect
        .poll(
          async () =>
            (await (await request.get(`/api/v1/computers/${machine.nodeId}/runtimes`)).json()).runtimes[0]
              ?.native_skills?.skills[0]?.name,
        )
        .toBe(skillId);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Plan software delivery" }).click();
    const plan = page.getByRole("dialog", { name: "Plan software delivery" });
    await plan.getByLabel("Delivery objective").fill(`Deliver a searchable changelog ${Date.now()}`);
    await plan.getByLabel("Acceptance checks").fill("A keyword filters versions\nReset restores the full list");
    await expect(plan.getByLabel("4. Validation")).toBeEnabled();
    await plan.getByLabel("4. Validation").selectOption({ index: 1 });
    await plan.getByRole("button", { name: "Create goal & propose plan" }).click();
    await expect(page).toHaveURL(/\/goals\?goal=/);
    const goalId = new URL(page.url()).searchParams.get("goal");
    const proposal = (await (await request.get(`/api/v1/goals/${goalId}/plans`)).json()).plans[0];
    expect(proposal.status).toBe("proposed");
    expect(proposal.task_specs).toHaveLength(5);
    expect(proposal.task_specs[3].description).toContain(`${source}/${skillId}@`);
    expect(proposal.task_specs[4].dependencies).toEqual([{ ref: "3", type: "blocks" }]);
    await page.getByRole("button", { name: "Accept plan and create tasks" }).click();
    await expect(page.getByRole("region", { name: "Current goal progress" })).toContainText("0 / 5 done");
    await page.getByRole("link", { name: "Team board ↗" }).first().click();
    await expect(page.getByLabel("Goal scope")).toHaveValue(goalId!);
    await expect(page.getByRole("button", { name: /Define scope and acceptance/ })).toBeVisible();
  } finally {
    await Promise.all(machines.map((machine) => machine.close()));
  }
});
