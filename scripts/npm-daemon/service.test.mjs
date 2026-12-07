import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saveConnection } from "./local-config.mjs";
import { initPrivateDirs, manageService, rotateDaemonLog, runDoctor, serviceDefinition } from "./service.mjs";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "artoo-service-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("rotateDaemonLog rotates oversized logs and bounds retained backups", (t) => {
  const dir = tempDir(t);
  const log = join(dir, "daemon.log");
  writeFileSync(log, "small");
  assert.equal(rotateDaemonLog(log, { maxBytes: 100, maxFiles: 2 }), false);
  assert.equal(readFileSync(log, "utf8"), "small");

  writeFileSync(log, "A".repeat(120));
  assert.equal(rotateDaemonLog(log, { maxBytes: 100, maxFiles: 2 }), true);
  assert.equal(existsSync(log), false);
  assert.equal(readFileSync(`${log}.1`, "utf8"), "A".repeat(120));

  writeFileSync(log, "B".repeat(120));
  assert.equal(rotateDaemonLog(log, { maxBytes: 100, maxFiles: 2 }), true);
  assert.equal(readFileSync(`${log}.1`, "utf8"), "B".repeat(120));
  assert.equal(readFileSync(`${log}.2`, "utf8"), "A".repeat(120));

  writeFileSync(log, "C".repeat(120));
  assert.equal(rotateDaemonLog(log, { maxBytes: 100, maxFiles: 2 }), true);
  assert.equal(readFileSync(`${log}.1`, "utf8"), "C".repeat(120));
  assert.equal(readFileSync(`${log}.2`, "utf8"), "B".repeat(120));
  assert.equal(existsSync(`${log}.3`), false);
});

test("serviceDefinition generates valid user-level descriptors for linux, darwin, and win32", (t) => {
  const dir = tempDir(t);
  const entry = join(dir, "bin", "artood.mjs");
  const linux = serviceDefinition({
    platform: "linux",
    directory: dir,
    executable: process.execPath,
    entry,
    home: dir,
  });
  assert.equal(linux.manager, "systemd-user");
  assert.match(linux.content, /ExecStart=.*--serve/);
  assert.match(linux.content, /Restart=on-failure/);

  const darwin = serviceDefinition({
    platform: "darwin",
    directory: dir,
    executable: process.execPath,
    entry,
    home: dir,
  });
  assert.equal(darwin.manager, "launchd");
  assert.match(darwin.content, /<string>com\.artoo\.daemon<\/string>/);
  assert.match(darwin.content, /<string>--serve<\/string>/);

  const win = serviceDefinition({ platform: "win32", directory: dir, executable: process.execPath, entry, home: dir });
  assert.equal(win.manager, "schtasks");
  assert.match(win.content, /--serve/);

  assert.throws(() =>
    serviceDefinition({ platform: "linux", directory: "relative", executable: process.execPath, entry }),
  );
});

test("manageService supports install, status, and uninstall with injected command runner", (t) => {
  const root = tempDir(t);
  const state = join(root, "state");
  const pkg = join(root, "pkg");
  const home = join(root, "home");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const calls = [];
  const execImpl = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status: 0, stdout: args.includes("is-active") ? "active\n" : "" };
  };
  const env = { ARTOO_HOME: state };
  let out = "";
  const installed = manageService({
    action: "install",
    env,
    packageDirectory: pkg,
    platform: "linux",
    home,
    execImpl,
    output: (s) => {
      out += s;
    },
  });
  assert.equal(installed.installed, true);
  assert.equal(installed.started, true);
  assert.equal(existsSync(installed.filePath), true);

  const st = manageService({
    action: "status",
    env,
    packageDirectory: pkg,
    platform: "linux",
    home,
    execImpl,
    output: (s) => {
      out += s;
    },
  });
  assert.equal(st.installed, true);
  assert.equal(st.active, true);

  const removed = manageService({
    action: "uninstall",
    env,
    packageDirectory: pkg,
    platform: "linux",
    home,
    execImpl,
    output: (s) => {
      out += s;
    },
  });
  assert.equal(removed.uninstalled, true);
  assert.equal(existsSync(installed.filePath), false);
  assert.match(out, /Installed user service/);
  assert.match(out, /Uninstalled user service/);
  assert.ok(calls.some((c) => c[0] === "systemctl" && c.includes("--user")));
});

test("runDoctor checks node, git, state directory, and never leaks saved tokens", (t) => {
  const root = tempDir(t);
  const state = join(root, "state");
  const workspace = join(root, "ws");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  saveConnection(state, {
    version: 1,
    origin: "https://artoo.example.com",
    deviceId: "dev_1",
    computerId: "comp_1",
    nodeToken: "sk_device_secret_should_never_appear",
    controlToken: null,
    roots: [workspace],
    runtimes: ["codex"],
    codexBinary: null,
  });
  let out = "";
  const report = runDoctor({
    env: { ARTOO_HOME: state, PATH: "" },
    execImpl: (cmd) => (cmd === "git" ? { status: 0, stdout: "git version 2.45.0\n" } : { status: 1, stdout: "" }),
    output: (s) => {
      out += s;
    },
  });
  assert.equal(report.ok, true);
  assert.doesNotMatch(out, /sk_device_secret_should_never_appear/);
  assert.match(out, /comp_1/);
});

test("initPrivateDirs requires --confirm, creates 0700 directories, and rejects symlinks", (t) => {
  const root = tempDir(t);
  const state = join(root, "state");
  const workspace = join(root, "ws");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  assert.throws(() => initPrivateDirs({ args: [], env: { ARTOO_HOME: state } }), /--confirm/);

  const res = initPrivateDirs({ args: ["--confirm"], env: { ARTOO_HOME: state } });
  assert.equal(existsSync(res.temporaryDirectory), true);
  assert.equal(existsSync(res.codexHomeDirectory), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(res.temporaryDirectory).mode & 0o777, 0o700);
    assert.equal(statSync(res.codexHomeDirectory).mode & 0o777, 0o700);
  }

  const state2 = join(root, "state2");
  mkdirSync(state2, { mode: 0o700 });
  symlinkSync(workspace, join(state2, "private"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => initPrivateDirs({ args: ["--confirm"], env: { ARTOO_HOME: state2 } }), /symlink/);
});

test("manageService on win32 registers, starts, queries status accurately, and uninstalls", (t) => {
  const root = tempDir(t);
  const state = join(root, "state");
  const pkg = join(root, "pkg");
  const home = join(root, "home");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const calls = [];
  let runSucceeds = true;
  let running = true;
  const execImpl = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "schtasks" && args[0] === "/Create") return { status: 0, stdout: "SUCCESS\n" };
    if (cmd === "schtasks" && args[0] === "/Run") return { status: runSucceeds ? 0 : 1, stdout: "" };
    if (cmd === "schtasks" && args[0] === "/Query") {
      return { status: 0, stdout: `TaskName: \\ArtooDaemon\nStatus: ${running ? "Running" : "Ready"}\n` };
    }
    if (cmd === "schtasks" && args[0] === "/Delete") return { status: 0, stdout: "" };
    return { status: 1, stdout: "" };
  };
  const env = { ARTOO_HOME: state };
  const installed = manageService({ action: "install", env, packageDirectory: pkg, platform: "win32", home, execImpl });
  assert.equal(installed.installed, true);
  assert.equal(installed.started, true);
  assert.ok(calls.some((c) => c[0] === "schtasks" && c[1] === "/Create"));
  assert.ok(calls.some((c) => c[0] === "schtasks" && c[1] === "/Run"));

  const activeStatus = manageService({
    action: "status",
    env,
    packageDirectory: pkg,
    platform: "win32",
    home,
    execImpl,
  });
  assert.equal(activeStatus.installed, true);
  assert.equal(activeStatus.active, true);

  running = false;
  const inactiveStatus = manageService({
    action: "status",
    env,
    packageDirectory: pkg,
    platform: "win32",
    home,
    execImpl,
  });
  assert.equal(inactiveStatus.installed, true);
  assert.equal(inactiveStatus.active, false);

  runSucceeds = false;
  const notStarted = manageService({
    action: "install",
    env,
    packageDirectory: pkg,
    platform: "win32",
    home,
    execImpl,
  });
  assert.equal(notStarted.installed, true);
  assert.equal(notStarted.started, false);

  const removed = manageService({ action: "uninstall", env, packageDirectory: pkg, platform: "win32", home, execImpl });
  assert.equal(removed.uninstalled, true);
  assert.equal(existsSync(installed.filePath), false);
});
