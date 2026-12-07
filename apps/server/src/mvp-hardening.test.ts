import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { isMvpMode } from "./config/mvp-mode.js";
import { loadAiDataSharingPolicy } from "./config/ai-data-sharing.js";
import { buildRuntimeLoggerConfig, SERVER_LOGGER_REDACT_PATHS } from "./server-runtime.js";
import { buildTestServer, type TestServer } from "./test-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

describe("MVP P0 hardening (MVP mode, logger redaction, 500 sanitization, Windows x64 bootstrap, containerapp policy)", () => {
  let server: TestServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("parses ARTOO_MVP_MODE cleanly (default false)", () => {
    expect(isMvpMode({})).toBe(false);
    expect(isMvpMode({ ARTOO_MVP_MODE: "0" })).toBe(false);
    expect(isMvpMode({ ARTOO_MVP_MODE: "false" })).toBe(false);
    expect(isMvpMode({ ARTOO_MVP_MODE: "1" })).toBe(true);
    expect(isMvpMode({ ARTOO_MVP_MODE: "true" })).toBe(true);
  });

  it("configures Pino logger with strict redaction of auth headers, cookies, tokens, and codes", () => {
    const cfg = buildRuntimeLoggerConfig({ ARTOO_LOG_LEVEL: "warn" });
    expect(cfg.level).toBe("warn");
    expect(cfg.redact.censor).toBe("[REDACTED]");
    for (const required of [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers['sec-websocket-protocol']",
      "req.query.token",
      "*.token",
      "*.node_token",
      "*.control_token",
      "*.code",
    ]) {
      expect(SERVER_LOGGER_REDACT_PATHS).toContain(required);
      expect(cfg.redact.paths).toContain(required);
    }
  });

  it("sanitizes non-AppError 500 responses when sanitizeInternalErrors is enabled and returns 501 for stubbed delivery routes in MVP mode", async () => {
    server = await buildTestServer({
      mvpMode: true,
      sanitizeInternalErrors: true,
    });

    // Test 500 sanitization on a fresh app built with sanitizeInternalErrors: true (before ready).
    const sanitizedApp = buildApp(server.ctx, {
      assistantDispatcher: false,
      budgetMonitorIntervalMs: false,
      resetPresenceOnStart: false,
      mvpMode: true,
      sanitizeInternalErrors: true,
    });
    sanitizedApp.get("/api/v1/test-boom", async () => {
      throw new Error("postgres://user:supersecret@db.internal/prod connection refused");
    });
    await sanitizedApp.ready();
    try {
      const boom = await sanitizedApp.inject({ method: "GET", url: "/api/v1/test-boom" });
      expect(boom.statusCode).toBe(500);
      expect(boom.json()).toEqual({
        error: {
          code: "internal_error",
          message: "internal server error",
          details: {},
        },
      });
      expect(boom.body).not.toContain("supersecret");
    } finally {
      await sanitizedApp.close();
    }

    // Stubbed non-MVP routes fail closed with 501 in MVP mode.
    const deliveries = await server.app.inject({ method: "GET", url: "/api/v1/projects/proj_artoo/deliveries" });
    expect(deliveries.statusCode).toBe(501);
    const liveDeploy = await server.app.inject({ method: "GET", url: "/api/v1/projects/proj_artoo/live-deployments" });
    expect(liveDeploy.statusCode).toBe(501);

    // Core MVP endpoints stay operational.
    const boot = await server.app.inject({ method: "GET", url: "/api/v1/bootstrap" });
    expect(boot.statusCode).toBe(200);
    expect(boot.json().daemon_connect).toMatchObject({
      version: 1,
      package_name: "@jiayunxie/artood",
      supported_platforms: ["windows"],
      supported_architectures: ["x64"],
    });

    const presets = await server.app.inject({ method: "GET", url: "/api/v1/team-presets" });
    expect(presets.statusCode).toBe(200);
    expect(presets.json().presets[0]?.id).toBe("recommended_mvp_team_v1");
  });

  it("ships a valid ARTOO_AI_DATA_SHARING_POLICY and ARTOO_MVP_MODE=1 in deploy/azure/containerapp.yaml", () => {
    const yaml = readFileSync(resolve(REPO_ROOT, "deploy/azure/containerapp.yaml"), "utf8");
    expect(yaml).toContain("name: ARTOO_MVP_MODE");
    expect(yaml).toMatch(/name:\s*ARTOO_MVP_MODE\s*\r?\n\s*value:\s*'1'/);
    const match = yaml.match(/name:\s*ARTOO_AI_DATA_SHARING_POLICY\s*\r?\n\s*value:\s*'([^']+)'/);
    expect(match).not.toBeNull();
    const policy = loadAiDataSharingPolicy({ ARTOO_AI_DATA_SHARING_POLICY: match![1] });
    expect(policy).not.toBeNull();
    expect(policy?.mode).toBe("external");
    expect(policy?.providers.map((p) => p.id)).toEqual(["anthropic", "github", "google", "openai"]);
  });
});
