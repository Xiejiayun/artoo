import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export const REPOSITORY_LEASE_FILENAME = "artoo-results-executor.lock";

export interface LeaseMetadataV1 {
  version: 1;
  token: string;
  pid: number;
  hostname: string;
  created_at: string;
}

export interface StaleLeaseRecoveryReceipt {
  recovered: boolean;
  reason:
    | "no_lease"
    | "recovered_confirmed_dead"
    | "owner_alive_or_uncertain"
    | "git_index_locked"
    | "unsafe_lease_file";
  leasePath: string;
  observedPid: number | null;
  recoveredAt: string;
}

function defaultConfirmPidGone(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function parseLeaseMetadata(raw: string): LeaseMetadataV1 | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LeaseMetadataV1>;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.token === "string" &&
      parsed.token.length > 0 &&
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.hostname === "string" &&
      typeof parsed.created_at === "string"
    ) {
      return parsed as LeaseMetadataV1;
    }
  } catch {
    /* Legacy bare-UUID lease files have no owner PID and must fail closed. */
  }
  return null;
}

/**
 * Safely recovers a stale repository executor lease ONLY when:
 * 1. The lease file is a regular, single-link, non-symlink file.
 * 2. No git index.lock is present in the common git directory.
 * 3. The lease carries structured v1 owner PID metadata (legacy unknown-owner leases fail closed).
 * 4. The OS process owner is positively confirmed exited by confirmProcessGone(pid).
 * 5. The file identity (dev/ino/size) is unchanged immediately before unlink.
 */
export function recoverStaleRepositoryLease(options: {
  commonDir: string;
  confirmProcessGone?: (pid: number) => boolean;
  nowIso?: () => string;
}): StaleLeaseRecoveryReceipt {
  const leasePath = join(options.commonDir, REPOSITORY_LEASE_FILENAME);
  const now = options.nowIso ? options.nowIso() : new Date().toISOString();
  if (!existsSync(leasePath)) {
    return { recovered: false, reason: "no_lease", leasePath, observedPid: null, recoveredAt: now };
  }
  const indexLock = join(options.commonDir, "index.lock");
  if (existsSync(indexLock)) {
    return { recovered: false, reason: "git_index_locked", leasePath, observedPid: null, recoveredAt: now };
  }
  const before = lstatSync(leasePath);
  if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1 || before.size > 4096) {
    return { recovered: false, reason: "unsafe_lease_file", leasePath, observedPid: null, recoveredAt: now };
  }
  const raw = readFileSync(leasePath, "utf8");
  const meta = parseLeaseMetadata(raw);
  if (!meta) {
    // Unknown-owner lease cannot prove physical closure -> fail closed.
    return { recovered: false, reason: "owner_alive_or_uncertain", leasePath, observedPid: null, recoveredAt: now };
  }
  const confirmGone = options.confirmProcessGone ?? defaultConfirmPidGone;
  if (!confirmGone(meta.pid)) {
    return {
      recovered: false,
      reason: "owner_alive_or_uncertain",
      leasePath,
      observedPid: meta.pid,
      recoveredAt: now,
    };
  }
  const after = lstatSync(leasePath);
  if (
    after.isSymbolicLink() ||
    !after.isFile() ||
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    after.size !== before.size
  ) {
    return { recovered: false, reason: "unsafe_lease_file", leasePath, observedPid: meta.pid, recoveredAt: now };
  }
  unlinkSync(leasePath);
  return {
    recovered: true,
    reason: "recovered_confirmed_dead",
    leasePath,
    observedPid: meta.pid,
    recoveredAt: now,
  };
}
