import { randomUUID } from "node:crypto";
import { deviceTokens, skillRollouts, skillRolloutTargets, users } from "@artoo/db";
import { catalogFixture, skillArchive } from "@artoo/testkit";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { createSkillCatalog, inspectSkillArchive, searchOnlineSkills } from "./services/skill-catalog.js";
import { listSkillRollouts, recordSkillReceipt, takeSkillInstall } from "./services/skill-rollouts.js";
import { buildTestServer, fixedClock, type TestServer } from "./test-support.js";

const ref = { source: catalogFixture.source, skill_id: catalogFixture.skillId };
const validManifest = "---\nname: acceptance-notes\ndescription: Describe acceptance\n---\nRead notes.";
const previewURL = `/api/v1/skills/online/preview?${new URLSearchParams(ref)}`;
const rolloutsURL = "/api/v1/skills/rollouts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("normalizes bounded public hits and pins a checked archive for just the reviewing actor", async () => {
  const remote = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ skills: [catalogFixture, catalogFixture, { ...catalogFixture, source: "not/allowed/path" }] }),
    )
    .mockResolvedValueOnce(new Response(skillArchive()))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", remote);
  expect(await searchOnlineSkills("review & test")).toEqual([{ ...ref, name: catalogFixture.name, installs: 12 }]);
  expect(String(remote.mock.calls[0]![0])).toBe("https://skills.sh/api/search?q=review+%26+test&limit=24");
  expect(remote.mock.calls[0]![1]).toMatchObject({ redirect: "error", credentials: "omit" });
  const catalog = createSkillCatalog();
  const preview = await catalog.preview("alice", ref);
  expect(String(remote.mock.calls[1]![0])).toBe(`https://codeload.github.com/${ref.source}/zip/HEAD`);
  expect(preview).toMatchObject({ ...ref, revision: "a".repeat(40), directory: "skills/acceptance-notes" });
  expect(preview.files.map((file) => file.path)).toEqual(["SKILL.md", "references/notes.txt"]);
  expect(catalog.bundle("alice", preview.sha256).files).toHaveLength(2);
  expect(() => catalog.bundle("bob", preview.sha256)).toThrow(/expired/);
  await expect(searchOnlineSkills("review")).rejects.toMatchObject({ httpStatus: 429 });
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601000);
  expect(() => catalog.bundle("alice", preview.sha256)).toThrow(/expired/);
});

it("rejects missing commit identity, unsupported file types, invalid metadata and oversized or nested bundles", async () => {
  for (const bytes of [
    skillArchive(undefined, "HEAD"),
    skillArchive(undefined, undefined, 0o120777),
    skillArchive({ "SKILL.md": "---\nname: wrong-name\n---" }),
    skillArchive({ "SKILL.md": validManifest, "nested/SKILL.md": validManifest }),
    skillArchive({ "SKILL.md": validManifest, "readme.txt": "one", "README.txt": "two" }),
    skillArchive({ "SKILL.md": validManifest, "data.txt": "x".repeat(512 * 1024 + 1) }),
    skillArchive({ "SKILL.md": validManifest, "file.txt": "x".repeat(512 * 1024), "ref.txt": "x".repeat(512 * 1024) }),
  ])
    await expect(inspectSkillArchive(ref, bytes)).rejects.toThrow();
});

async function enroll(server: TestServer) {
  const { app, ctx } = server;
  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url, payload });
  const pairing = await post("/api/v1/devices/pairings", {});
  const claimed = await post("/api/v1/devices/claim", {
    code: pairing.json().code,
    platform: "linux",
    app_version: "fixture",
    display_name: "Build laptop",
  });
  const deviceId: string = claimed.json().device.id;
  const enrollment = await post(`/api/v1/devices/${deviceId}/enroll`, {});
  const computerId: string = enrollment.json().computer_id;
  const [token] = await ctx.db.db
    .select()
    .from(deviceTokens)
    .where(and(eq(deviceTokens.deviceId, deviceId), eq(deviceTokens.kind, "node")));
  return { computerId, deviceId, tokenLookup: token!.tokenLookup };
}

it("validates the whole target snapshot, persists one batch, binds receipts and supports offline cancellation and expiry", async () => {
  const server = await buildTestServer();
  const { app, ctx } = server;
  try {
    const node = await enroll(server);
    const other = await enroll(server);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(skillArchive())));
    const preview = (await app.inject({ url: previewURL })).json().preview;
    const request = {
      version: 1,
      sha256: preview.sha256,
      reviewed: true,
      runtime: "codex",
      computer_ids: [node.computerId, other.computerId],
    };
    const start = (payload: object, key: string = randomUUID()) =>
      app.inject({ method: "POST", url: rolloutsURL, payload, headers: { "idempotency-key": key } });
    expect((await start({ ...request, sha256: "0".repeat(64) })).statusCode).toBe(409);
    expect((await start({ ...request, reviewed: false })).statusCode).toBe(400);
    expect((await start({ ...request, computer_ids: [node.computerId, "not-in-organization"] })).statusCode).toBe(404);
    expect(await ctx.db.db.select().from(skillRollouts)).toHaveLength(0);
    const first = await start(request, "batch-id");
    expect(first.statusCode, first.body).toBe(202);
    expect((await start(request, "batch-id")).json()).toEqual(first.json());
    expect(await ctx.db.db.select().from(skillRolloutTargets)).toHaveLength(2);
    expect(await listSkillRollouts({ ...ctx, organizationId: "another-org" })).toEqual([]);
    expect(await takeSkillInstall(ctx, { ...node, deviceId: other.deviceId }, true, ["codex"], () => true)).toBeNull();
    expect(await takeSkillInstall(ctx, node, true, ["codex"], () => false)).toBeNull();
    const command = await takeSkillInstall(ctx, node, true, ["codex"], () => true);
    if (!command || command === "next") throw Error("Expected a command");
    const { bundle, ...identity } = command.payload;
    expect(bundle.files).toHaveLength(2);
    const cancel = () =>
      app.inject({ method: "POST", url: `${rolloutsURL}/${first.json().rollout_id}/cancel`, payload: {} });
    expect((await cancel()).json()).toEqual({ cancelled: 1 });
    const receipt = { ...identity, kind: "skill.install.result.v1" as const, outcome: "installed" as const };
    await recordSkillReceipt(ctx, node, { ...receipt, request_id: randomUUID() }, () => true);
    await recordSkillReceipt(ctx, node, { ...receipt, sha256: "b".repeat(64) }, () => true);
    await recordSkillReceipt(ctx, node, { ...receipt, runtime: "claude-code" }, () => true);
    await recordSkillReceipt(ctx, node, receipt, () => false);
    const statuses = async () => (await listSkillRollouts(ctx))[0]!.targets.map((item) => item.status).sort();
    expect(await statuses()).toEqual(["cancelled", "installing"]);
    await recordSkillReceipt(ctx, node, receipt, () => true);
    await recordSkillReceipt(ctx, node, { ...receipt, outcome: "conflict" }, () => true);
    expect(await statuses()).toEqual(["cancelled", "installed"]);
    expect((await ctx.db.db.select().from(skillRollouts))[0]!.bundle).toBeNull();
    const history = await app.inject({ url: rolloutsURL });
    expect(history.body).not.toMatch(/base64|manifest|token_lookup|bundle|SKILL.md/);
    expect((await app.inject({ url: "/api/v1/skills" })).json().skills).toHaveLength(0);
    expect((await start(request)).statusCode).toBe(202);
    ctx.clock = fixedClock(new Date(ctx.clock.now().getTime() + 86400001).toISOString());
    expect(await takeSkillInstall(ctx, node, true, ["codex"], () => true)).toBeNull();
    expect(await statuses()).toEqual(["expired", "expired"]);
  } finally {
    await server.close();
  }
});

it("denies writes and preview after losing administrator access, including queued work", async () => {
  const server = await buildTestServer();
  const { app, ctx } = server;
  try {
    const node = await enroll(server);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(skillArchive())));
    const { preview } = (await app.inject({ url: previewURL })).json();
    const payload = {
      version: 1,
      sha256: preview.sha256,
      runtime: "codex",
      reviewed: true,
      computer_ids: [node.computerId],
    };
    const start = () => app.inject({ method: "POST", url: rolloutsURL, payload });
    const batch = await start();
    expect(batch.statusCode).toBe(202);
    await ctx.db.db.update(users).set({ role: "member" }).where(eq(users.id, ctx.actorUserId));
    for (const url of [previewURL, "/api/v1/skills/machines", rolloutsURL])
      expect((await app.inject({ url })).statusCode).toBe(403);
    expect((await start()).statusCode).toBe(403);
    expect(
      (await app.inject({ method: "POST", url: `${rolloutsURL}/${batch.json().rollout_id}/cancel`, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(await takeSkillInstall(ctx, node, true, ["codex"], () => true)).toBe("next");
    expect((await listSkillRollouts(ctx))[0]!.targets[0]!.status).toBe("not_authorized");
  } finally {
    await server.close();
  }
});
