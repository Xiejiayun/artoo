import { createContext, createElement, useContext, type ReactNode } from "react";

export interface FeatureFlags {
  /** Hide non-MVP routes and enterprise/autonomous surfaces in production MVP builds. */
  mvpMode: boolean;
}

/**
 * Synchronous build-time check for MVP v1 surface gating.
 * Defaults to `false` in dev and tests so existing full-surface suites stay green.
 */
export function isMvpMode(override?: boolean): boolean {
  if (override !== undefined) return override;
  return import.meta.env.VITE_MVP_MODE === "true";
}

const FeatureFlagsContext = createContext<FeatureFlags | null>(null);

export function FeatureFlagsProvider({ mvpMode, children }: { mvpMode?: boolean; children: ReactNode }): ReactNode {
  return createElement(FeatureFlagsContext.Provider, { value: { mvpMode: isMvpMode(mvpMode) } }, children);
}

export function useFeatureFlags(): FeatureFlags {
  const ctx = useContext(FeatureFlagsContext);
  return ctx ?? { mvpMode: isMvpMode() };
}

export function useMvpMode(): boolean {
  return useFeatureFlags().mvpMode;
}
