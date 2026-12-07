/**
 * MVP mode configuration (`ARTOO_MVP_MODE=1`).
 *
 * Defaults to `false` so local development and the full test suite exercise all
 * routes and background dispatchers unchanged. In MVP production deployments
 * (`ARTOO_MVP_MODE=1`), non-MVP background DB polling workers are skipped to
 * avoid contending on PostgresDbClient's single connection, and stubbed
 * delivery/deployment-gate routes fail closed with HTTP 501.
 */
export function isMvpMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ARTOO_MVP_MODE?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}
