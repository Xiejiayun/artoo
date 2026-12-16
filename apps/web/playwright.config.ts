import { defineConfig, devices } from "@playwright/test";
import { htmlEvidence } from "./playwright.reporting";

// E2E config for the artoo release flows. Playwright starts the real server
// (dev bootstrap: embedded PGlite + migrate + seed + listen) and the Vite dev
// server (which proxies /api + the client WS to the server).
const SERVER_PORT = process.env.ARTOO_PORT ?? "4010";
const WEB_PORT = process.env.WEB_PORT ?? "5179";
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  ...htmlEvidence(
    "workflows",
    "Web workflows against an isolated local development server; no native app or production deployment claim",
  ),
  use: {
    baseURL: WEB_URL,
    channel: process.env.ARTOO_CHROMIUM_CHANNEL?.trim() || undefined,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command:
        process.env.ARTOO_LIVE_SKILL_CATALOG === "1"
          ? "node ../server/dist/main.js"
          : "node --import ./e2e/catalog-fixture.mjs ../server/dist/main.js",
      // Explicit dev env: the server fails closed without a pairing pepper, and
      // the dev node-token escape is opt-in (never silently enabled in main.ts).
      env: {
        ARTOO_AI_DATA_SHARING_POLICY: JSON.stringify({ mode: "local", providers: [] }),
        ARTOO_PORT: SERVER_PORT,
        ARTOO_HOST: "127.0.0.1",
        ARTOO_PAIRING_PEPPER: "e2e-pairing-pepper",
        ARTOO_ALLOW_DEV_NODE_TOKEN: "1",
        ARTOO_ENABLE_DEV_ROUTES: "1",
      },
      url: `${SERVER_URL}/api/v1/bootstrap`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npm run dev -- --port ${WEB_PORT} --strictPort --host 127.0.0.1`,
      env: { ARTOO_SERVER_URL: SERVER_URL },
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
