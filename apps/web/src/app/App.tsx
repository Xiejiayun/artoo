import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { BrowserRouter, HashRouter } from "react-router-dom";

import { ApiClient } from "../api/client.js";
import { AuthGate } from "../components/AuthGate.js";
import { DesktopGate } from "../components/DesktopSetup.js";
import { ApiProvider } from "./ApiContext.js";
import { AppRoutes } from "./AppRoutes.js";
import { FeatureFlagsProvider } from "./featureFlags.js";
import { createQueryClient } from "./queryClient.js";
import { RealtimeProvider } from "./RealtimeContext.js";
import { SelectionProvider } from "./SelectionContext.js";
import { ToastProvider } from "../ui/index.js";

export interface AppProps {
  client?: ApiClient;
  queryClient?: QueryClient;
  /** Force the #34 auth gate on/off; defaults to `VITE_AUTH_ENABLED === "true"`. */
  authEnabled?: boolean;
  /** Force MVP v1 surface gating on/off; defaults to `VITE_MVP_MODE === "true"`. */
  mvpMode?: boolean;
}

/** Root application: API + Query + Realtime + Selection providers, auth gate, then routes. */
export function App({ client, queryClient, authEnabled, mvpMode }: AppProps = {}): React.ReactNode {
  const desktop = desktopConfig();
  const [apiClient] = useState(
    () =>
      client ??
      new ApiClient({
        baseUrl: desktop?.apiBaseUrl,
        credentials: desktop === undefined ? "include" : "omit",
        tokenProvider: desktop === undefined ? undefined : () => window.artooDesktop?.getToken?.(),
      }),
  );
  const [resolvedQueryClient] = useState(() => queryClient ?? createQueryClient());
  const resolvedAuth = authEnabled ?? import.meta.env.VITE_AUTH_ENABLED === "true";
  const Router = desktop === undefined ? BrowserRouter : HashRouter;

  return (
    <FeatureFlagsProvider mvpMode={mvpMode}>
      <QueryClientProvider client={resolvedQueryClient}>
        <ToastProvider>
          <ApiProvider client={apiClient}>
            <DesktopGate>
              <RealtimeProvider
                onMessageRemoved={(roomId, messageId) => apiClient.noteMessageRemoved(roomId, messageId)}
                url={desktop?.wsUrl}
                tokenProvider={desktop === undefined ? undefined : () => window.artooDesktop?.getToken?.()}
              >
                <SelectionProvider>
                  <Router>
                    <AuthGate enabled={resolvedAuth || !!window.artooDesktop?.getConnection}>
                      <AppRoutes />
                    </AuthGate>
                  </Router>
                </SelectionProvider>
              </RealtimeProvider>
            </DesktopGate>
          </ApiProvider>
        </ToastProvider>
      </QueryClientProvider>
    </FeatureFlagsProvider>
  );
}

interface DesktopConfig {
  apiBaseUrl: string;
  wsUrl: string;
}

export function desktopConfig(): DesktopConfig | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const serverUrl = window.artooDesktop?.serverUrl?.replace(/\/$/, "");
  if (serverUrl === undefined || serverUrl === "") {
    return undefined;
  }
  const wsUrl = serverUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  return { apiBaseUrl: `${serverUrl}/api/v1`, wsUrl: `${wsUrl}/api/v1/ws` };
}
