import { buildAiDataSharingPolicy, type AiDataSharingPolicy } from "./config/ai-data-sharing.js";
import { loadMigrationStatements, seed } from "@artoo/db";
import type { Clock, IdGen } from "@artoo/domain";
import { PgliteDbClient, type ContentAddressedBlobStore } from "@artoo/storage";
import type { FastifyInstance } from "fastify";

import { buildApp, type DesktopCorsOptions } from "./app.js";
import type { ClaimLimiter } from "./claim-rate-limit.js";
import { testAuthConfig, type AuthConfig } from "./auth/auth-config.js";
import { createFakeOidcProvider, type FakeOidcProvider } from "./auth/fake-oidc.js";
import { testDeviceAuthConfig } from "./config/device-auth.js";
import type { DeviceAuthConfig } from "./config/device-auth.js";
import { loadSchedulerRollout } from "./config/scheduler-rollout.js";
import type { ServerContext } from "./context.js";
import { createEventPublisher, type EventPublisher } from "./ws/event-publisher.js";
import { createNodeRegistry, type NodeRegistry } from "./ws/node-registry.js";
import type { ClientWsHooks } from "./ws/client-ws.js";
import type { GraceWindowManager } from "./ws/grace-window.js";
import { createWsHub, type WsHub } from "./ws/ws-hub.js";

const FIXED_ISO = "2026-06-13T00:00:00.000Z";

/** Deterministic clock (Gate 0) — every test sees the same timestamp. */
export function fixedClock(iso: string = FIXED_ISO): Clock {
  const date = new Date(iso);
  return { now: () => date, nowIso: () => iso };
}

/** Deterministic, per-prefix counter IdGen so ids are stable/asserts-friendly. */
export function sequentialIdGen(): IdGen {
  const counters = new Map<string, number>();
  return {
    generate: (prefix: string): string => {
      const next = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, next);
      return `${prefix}_${String(next).padStart(6, "0")}`;
    },
  };
}

export interface TestServer {
  app: FastifyInstance;
  ctx: ServerContext;
  db: PgliteDbClient;
  nodeRegistry: NodeRegistry;
  wsHub: WsHub;
  publisher: EventPublisher;
  /** The in-process fake OIDC provider wired as ctx.oidcHttp (#34). */
  fakeOidc: FakeOidcProvider;
  close: () => Promise<void>;
}

export interface BuildTestServerOptions {
  /** Scoped tests register each handle immediately, including failed setup before a TestServer is returned. */
  onResourceAcquired?: (resource: { close(): Promise<void> }) => void;
  /** Default fixtures use deterministic local processes. Live provider tests must override this declaration. */
  aiDataSharingPolicy?: AiDataSharingPolicy | null;
  assistantDispatcher?: boolean;
  resetPresenceOnStart?: boolean;
  budgetMonitorIntervalMs?: number | false;
  enableDevRoutes?: boolean;
  artifactDir?: string;
  artifactStore?: ContentAddressedBlobStore;
  /**
   * Override the seeded instance/project workspace root. The default seed points
   * at the live repo (`C:/workspace/artoo`), which is fine for ordinary runs (no
   * materialization) but MUST be a tmpdir for any real branch-backed worktree
   * test so `git worktree add` never touches the repo (#23 gated smoke).
   */
  workspaceRoot?: string;
  /** Override device-auth config (e.g. `{ devNodeToken: null }` to assert the
   *  production path rejects `token=dev`). Defaults to a dev-escape-on fixture. */
  deviceAuth?: DeviceAuthConfig;
  /** Override Google-auth config (e.g. `{ enforceApiAuth: true }`). The fake OIDC
   *  provider is created to match the resulting issuer/clientId. */
  authConfig?: Partial<AuthConfig>;
  /** Serve a built web SPA from this dir (same-origin static, #34). */
  webDistDir?: string;
  /** Control-WS hooks (#28 slice 3b) — inject an `onAuthenticated` spy to assert
   *  the resolved connection identity. */
  clientWsHooks?: ClientWsHooks;
  /** Inject a claim rate-limiter (#28 4b) so tests can assert a tight bound. */
  claimLimiter?: ClaimLimiter;
  trustedProxies?: string[];
  /** Enable packaged-desktop CORS for targeted route tests. */
  desktopCors?: DesktopCorsOptions;
  /** Inject a node disconnect grace manager for WS reconnect tests. */
  graceWindow?: GraceWindowManager;
  /** Toggle MVP mode in targeted tests. */
  mvpMode?: boolean;
  /** Toggle production 500 error sanitization in targeted tests. */
  sanitizeInternalErrors?: boolean;
}

/** A fully wired server over an embedded, migrated, seeded database. */
export async function buildTestServer(options: BuildTestServerOptions = {}): Promise<TestServer> {
  const db = await PgliteDbClient.create();
  options.onResourceAcquired?.(db);
  await db.migrate(await loadMigrationStatements());
  await seed(db, FIXED_ISO, { workspaceRoot: options.workspaceRoot });
  const authConfig = testAuthConfig(options.authConfig);
  const fakeOidc = createFakeOidcProvider({
    issuer: authConfig.google.issuer,
    audience: authConfig.google.clientId,
    nowMs: Date.parse(FIXED_ISO),
  });
  const ctx: ServerContext = {
    // Dedicated opt-in integration config only; production rollout environment
    // never leaks into this deterministic default-off fixture.
    schedulerRollout: loadSchedulerRollout({ ARTOO_SCHEDULER_ROLLOUT: process.env.ARTOO_TEST_SCHEDULER_ROLLOUT }),
    db,
    aiDataSharingPolicy:
      options.aiDataSharingPolicy === undefined
        ? buildAiDataSharingPolicy({ mode: "local", providers: [] })
        : options.aiDataSharingPolicy,
    clock: fixedClock(),
    idGen: sequentialIdGen(),
    organizationId: "org_default",
    actorUserId: "user_owner",
    deviceAuth: options.deviceAuth ?? testDeviceAuthConfig(),
    authConfig,
    oidcHttp: fakeOidc.http,
  };
  const nodeRegistry = createNodeRegistry();
  const wsHub = createWsHub();
  const app = buildApp(ctx, {
    assistantDispatcher: options.assistantDispatcher ?? false,
    resetPresenceOnStart: options.resetPresenceOnStart ?? false,
    budgetMonitorIntervalMs: options.budgetMonitorIntervalMs ?? false,
    enableDevRoutes: options.enableDevRoutes ?? true,
    artifactDir: options.artifactDir,
    artifactStore: options.artifactStore,
    nodeRegistry,
    wsHub,
    webDistDir: options.webDistDir,
    clientWsHooks: options.clientWsHooks,
    claimLimiter: options.claimLimiter,
    trustedProxies: options.trustedProxies,
    desktopCors: options.desktopCors,
    graceWindow: options.graceWindow,
    mvpMode: options.mvpMode,
    sanitizeInternalErrors: options.sanitizeInternalErrors,
  });
  options.onResourceAcquired?.({
    close: async () => {
      await app.close();
    },
  });
  const publisher = createEventPublisher(ctx, wsHub);
  options.onResourceAcquired?.({
    close: async () => {
      publisher.stop();
    },
  });
  await app.ready();
  return {
    app,
    ctx,
    db,
    nodeRegistry,
    wsHub,
    publisher,
    fakeOidc,
    close: async () => {
      publisher.stop();
      await app.close();
      await db.close();
    },
  };
}
