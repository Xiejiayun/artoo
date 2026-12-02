import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recoverStaleRepositoryLease, REPOSITORY_LEASE_FILENAME } from "./stale-lease-recovery.js";
import { UnsupportedWorkspaceSourceError, WorkspaceSyncRegistry } from "../sync/workspace-sync-adapter.js";

const dirs: string[] = [];
function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "artoo-stale-lease-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("recoverStaleRepositoryLease & WorkspaceSyncRegistry (PR 08)", () => {
  it("refuses recovery when process is alive, owner is unknown, index.lock exists, or lease is a symlink", () => {
    const dir = makeTempDir();
    const leasePath = join(dir, REPOSITORY_LEASE_FILENAME);

    // No lease -> no-op
    expect(recoverStaleRepositoryLease({ commonDir: dir }).reason).toBe("no_lease");

    // Legacy bare-UUID lease without owner metadata fails closed
    writeFileSync(leasePath, "bare-uuid-token", "utf8");
    expect(recoverStaleRepositoryLease({ commonDir: dir, confirmProcessGone: () => true })).toMatchObject({
      recovered: false,
      reason: "owner_alive_or_uncertain",
    });
    expect(existsSync(leasePath)).toBe(true);

    // Structured lease with alive process fails closed
    writeFileSync(
      leasePath,
      JSON.stringify({ version: 1, token: "t1", pid: 99999, hostname: "host-a", created_at: "2026-12-02T00:00:00Z" }),
    );
    expect(recoverStaleRepositoryLease({ commonDir: dir, confirmProcessGone: () => false })).toMatchObject({
      recovered: false,
      reason: "owner_alive_or_uncertain",
      observedPid: 99999,
    });

    // Git index.lock blocks recovery even if PID is dead
    writeFileSync(join(dir, "index.lock"), "lock");
    expect(recoverStaleRepositoryLease({ commonDir: dir, confirmProcessGone: () => true })).toMatchObject({
      recovered: false,
      reason: "git_index_locked",
    });
    rmSync(join(dir, "index.lock"));

    // Confirmed dead owner safely recovers and unlinks lease
    expect(recoverStaleRepositoryLease({ commonDir: dir, confirmProcessGone: () => true })).toMatchObject({
      recovered: true,
      reason: "recovered_confirmed_dead",
      observedPid: 99999,
    });
    expect(existsSync(leasePath)).toBe(false);

    // Symlink lease is rejected and untouched
    const target = join(dir, "other.txt");
    writeFileSync(target, "keep");
    symlinkSync(target, leasePath);
    expect(recoverStaleRepositoryLease({ commonDir: dir, confirmProcessGone: () => true })).toMatchObject({
      recovered: false,
      reason: "unsafe_lease_file",
    });
    expect(existsSync(target)).toBe(true);
  });

  it("fails closed with UNSUPPORTED_WORKSPACE_SOURCE for unregistered workspace source kinds", () => {
    const registry = new WorkspaceSyncRegistry();
    expect(() =>
      registry.resolve({ version: 1, kind: "local_folder", root_path: "/tmp/x", sync_mode: "single_node" }),
    ).toThrow(UnsupportedWorkspaceSourceError);
    expect(() =>
      registry.resolve({ version: 1, kind: "vcs_plugin", vcs: "svn", endpoint: "https://svn.invalid/r" }),
    ).toThrow(/UNSUPPORTED_WORKSPACE_SOURCE/);
  });
});
