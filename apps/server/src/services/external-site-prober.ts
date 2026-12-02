import { createHash } from "node:crypto";
import type { ExternalProbeInput } from "./live-deployment-service.js";

export interface ProbeExternalHttpSiteOptions {
  url: string;
  functionalChecks: Array<{
    name: string;
    path: string;
    expectText: string;
  }>;
  timeoutMs?: number;
}

/**
 * Performs real external HTTP requests against a deployed target site,
 * extracting X-Artoo-Release-Id and X-Artoo-Artifact-Digest headers and
 * validating concrete business/functional text checks (never trusting HTTP 200 alone).
 */
export async function probeExternalHttpSite(options: ProbeExternalHttpSiteOptions): Promise<ExternalProbeInput> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  let observedReleaseId: string | null = null;
  let observedArtifactDigest: string | null = null;
  let rootStatus = 500;
  const functionalResults: Array<{ name: string; passed: boolean; detail?: string }> = [];

  for (let i = 0; i < options.functionalChecks.length; i++) {
    const check = options.functionalChecks[i]!;
    const targetUrl = new URL(check.path, options.url).toString();
    try {
      const response = await fetch(targetUrl, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const bodyText = await response.text();
      if (i === 0) {
        rootStatus = response.status;
        observedReleaseId = response.headers.get("x-artoo-release-id");
        observedArtifactDigest = response.headers.get("x-artoo-artifact-digest");
      }
      const bodySha = `sha256:${createHash("sha256").update(bodyText, "utf8").digest("hex")}`;
      const textMatched = response.status >= 200 && response.status < 300 && bodyText.includes(check.expectText);
      functionalResults.push({
        name: check.name,
        passed: textMatched,
        detail: textMatched
          ? `HTTP ${response.status} (${bodySha.slice(0, 19)}…)`
          : `HTTP ${response.status}; expected text '${check.expectText}' not found`,
      });
    } catch (error) {
      functionalResults.push({
        name: check.name,
        passed: false,
        detail: error instanceof Error ? error.message : "external probe fetch failed",
      });
    }
  }

  return {
    observed_url: options.url,
    http_status: rootStatus,
    observed_release_id: observedReleaseId,
    observed_artifact_digest: observedArtifactDigest,
    functional_checks: functionalResults,
    probed_at: new Date().toISOString(),
  };
}
