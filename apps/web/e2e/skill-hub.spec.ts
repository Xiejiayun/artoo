import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createArtifactUploader } from "../../artood/dist/artifact-upload.js";
import { createProcessAdapter } from "../../artood/dist/process-adapter.js";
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
  const url = `ws://127.0.0.1:${process.env.ARTOO_PORT ?? "4010"}/api/v1/node?token=${encodeURIComponent(node_token)}`;
  const adapter = createProcessAdapter({
    runtimeId: "mock",
    allowedRoots: [home],
    command: [
      process.execPath,
      "-e",
      `const fs = require('node:fs');
      const title = fs.readFileSync('context_pack.md', 'utf8').split('\\n').find(line => line.startsWith('title: '));
      fs.writeFileSync('handoff.txt', 'Controlled handoff: ' + title);`,
    ],
    artifacts: [{ type: "report", path: "handoff.txt" }],
  });
  const registry = {
    resolve: (runtime: string) => (runtime === "mock" ? adapter : undefined),
    runtimes: () => [
      { runtime: "codex", capabilities: [] },
      { runtime: "mock", capabilities: ["code.modify"] },
    ],
  };
  const sampler = createNativeSkillSampler({ env: {}, home, workspaceRoots: [home] });
  const node = createArtoodNode({
    url,
    uploadArtifact: createArtifactUploader(url, nodeId),
    acknowledgeRunEvents: true,
    hello: {
      kind: "node.hello",
      node_id: nodeId,
      protocol_version: "2026-06-11",
      artood_version: "fixture",
      machine: { hostname: name, os: platform, arch: "x64" },
      workspace_roots: { version: 1, paths: [home] },
    },
    registry,
    workspace: { allowedRoots: [home] },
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

test(`skill catalog (${live ? "live public source" : "controlled source"}) → paired machines → five reviewed mock runs`, async ({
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
    const keys: string[] = [];
    const batches: string[] = [];
    if (!live)
      await page.route("**/api/v1/skills/rollouts", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        keys.push(route.request().headers()["idempotency-key"]!);
        const response = await route.fetch();
        expect(response.status()).toBe(202);
        batches.push((await response.json()).rollout_id);
        if (batches.length === 1) await route.abort("failed");
        else await route.fulfill({ response });
      });
    await install.click();
    const history = page
      .getByRole("article", { name: skillId, exact: true })
      .filter({ hasText: "Review desktop" })
      .first();
    await expect(history).toContainText("1 / 2 confirmed");
    if (!live) {
      expect(keys[0]).toBeTruthy();
      expect(keys).toEqual([keys[0], keys[0]]);
      expect(batches[0]).toBeTruthy();
      expect(batches).toEqual([batches[0], batches[0]]);
    }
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
            (await (await request.get(`/api/v1/computers/${machine.nodeId}/runtimes`)).json()).runtimes.find(
              (item: { runtime: string }) => item.runtime === "codex",
            )?.native_skills?.skills[0]?.name,
        )
        .toBe(skillId);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Plan software delivery" }).click();
    const plan = page.getByRole("dialog", { name: "Plan software delivery" });
    await plan.getByLabel("Project", { exact: true }).selectOption("proj_artoo");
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
    const accepted = page.waitForResponse(
      (response) => response.url().endsWith(`/plans/${proposal.id}/accept`) && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Accept plan and create tasks" }).click();
    const taskIds: string[] = (await (await accepted).json()).task_ids;
    expect(taskIds).toHaveLength(5);
    await expect(page.getByRole("region", { name: "Current goal progress" })).toContainText("0 / 5 done");
    await page.getByRole("link", { name: "Team board ↗" }).first().click();
    await expect(page.getByLabel("Goal scope")).toHaveValue(goalId!);
    await expect(page.getByRole("button", { name: /Define scope and acceptance/ })).toBeVisible();
    const post = async (path: string, data: object = {}) => {
      const response = await request.post(`/api/v1${path}`, { data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { agent_instance } = await post(`/computers/${first.nodeId}/instances`, {
      runtime: "mock",
      workspace_root: first.home,
      project_id: "proj_artoo",
      display_name: "Controlled delivery fixture",
    });
    expect((await request.post(`/api/v1/tasks/${taskIds[4]}/ready`)).status()).toBe(409);
    await post(`/tasks/${taskIds[0]}/ready`);
    for (const [index, id] of taskIds.entries()) {
      const task = `/tasks/${id}`;
      const { run } = await post(`${task}/assign`, { mode: "manual", agent_instance_id: agent_instance.id });
      expect(run.computer_id).toBe(first.nodeId);
      await expect.poll(async () => (await (await request.get(`/api/v1${task}`)).json()).task.status).toBe("review");
      const context = await readFile(join(first.home, "context_pack.md"), "utf8");
      expect(context).toContain(proposal.task_specs[index].description);
      if (index > 0) expect(context).toContain("Node-verified dependency artifact inputs");
      const snapshot = await (await request.get(`/api/v1${task}`)).json();
      expect(snapshot.artifacts).toHaveLength(1);
      const artifact = await request.get(`/api/v1/artifacts/${snapshot.artifacts[0].id}/content`);
      expect(await artifact.text()).toBe(`Controlled handoff: title: ${proposal.task_specs[index].title}`);
      expect((await post(`${task}/review`, { outcome: "accepted" })).task.status).toBe("done");
    }
    await page.goto(`/goals?goal=${goalId}&project=proj_artoo`);
    await expect(page.getByRole("region", { name: "Current goal progress" })).toContainText("5 / 5 done");
    expect((await (await request.get(`/api/v1/goals/${goalId}`)).json()).goal.status).toBe("completed");
    expect((await (await request.get(`/api/v1/goals/${goalId}/release`)).json()).release).toBeNull();
    await page.screenshot({ path: testInfo.outputPath("reviewed-mock-delivery.png") });
  } finally {
    await Promise.all(machines.map((machine) => machine.close()));
  }
});
