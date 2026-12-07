import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { discoverCliCatalog, loadConnection, protectDirectory, stateDirectory } from "./local-config.mjs";
import { rotateDaemonLog } from "./managed.mjs";

export { rotateDaemonLog };

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function quoteSystemd(value) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Build the user-level service descriptor for the target OS without touching host state. */
export function serviceDefinition({
  platform = process.platform,
  directory,
  executable = process.execPath,
  entry,
  home = homedir(),
}) {
  if (!isAbsolute(directory) || !isAbsolute(executable) || !isAbsolute(entry)) {
    throw Error("Service definitions require absolute paths.");
  }
  if (/[\r\n\u0000]/u.test(directory + executable + entry)) {
    throw Error("Service paths contain unsafe control characters.");
  }
  if (platform === "linux") {
    const unitPath = join(home, ".config", "systemd", "user", "artood.service");
    const content = [
      "[Unit]",
      "Description=Artoo local agent daemon",
      "After=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      `WorkingDirectory=${quoteSystemd(directory)}`,
      `Environment=${quoteSystemd(`ARTOO_HOME=${directory}`)}`,
      `ExecStart=${quoteSystemd(executable)} ${quoteSystemd(entry)} --serve`,
      "Restart=on-failure",
      "RestartSec=5",
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");
    return { platform, manager: "systemd-user", name: "artood.service", filePath: unitPath, content };
  }
  if (platform === "darwin") {
    const plistPath = join(home, "Library", "LaunchAgents", "com.artoo.daemon.plist");
    const logPath = join(directory, "daemon.log");
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key><string>com.artoo.daemon</string>",
      "  <key>ProgramArguments</key>",
      "  <array>",
      `    <string>${escapeXml(executable)}</string>`,
      `    <string>${escapeXml(entry)}</string>`,
      "    <string>--serve</string>",
      "  </array>",
      "  <key>EnvironmentVariables</key>",
      "  <dict>",
      `    <key>ARTOO_HOME</key><string>${escapeXml(directory)}</string>`,
      "  </dict>",
      `  <key>WorkingDirectory</key><string>${escapeXml(directory)}</string>`,
      `  <key>StandardOutPath</key><string>${escapeXml(logPath)}</string>`,
      `  <key>StandardErrorPath</key><string>${escapeXml(logPath)}</string>`,
      "  <key>RunAtLoad</key><true/>",
      "  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    return { platform, manager: "launchd", name: "com.artoo.daemon", filePath: plistPath, content };
  }
  if (platform === "win32") {
    const scriptPath = join(directory, "artood-service.cmd");
    const content = `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "ARTOO_HOME=${directory}"\r\n"${executable}" "${entry}" --serve\r\nexit /b %errorlevel%\r\n`;
    return {
      platform,
      manager: "schtasks",
      name: "ArtooDaemon",
      filePath: scriptPath,
      content,
    };
  }
  throw Error(`Unsupported service platform: ${platform}`);
}

function defaultExec(command, args) {
  return spawnSync(command, args, { encoding: "utf8", timeout: 15_000, windowsHide: true });
}

export function manageService({
  action,
  env = process.env,
  packageDirectory,
  platform = process.platform,
  home = homedir(),
  execImpl = defaultExec,
  output = () => {},
}) {
  if (!["install", "uninstall", "status"].includes(action)) {
    throw Error("Usage: artood service <install|uninstall|status>");
  }
  const directory = protectDirectory(stateDirectory(env));
  const entry = join(packageDirectory, "bin", "artood.mjs");
  const def = serviceDefinition({ platform, directory, executable: process.execPath, entry, home });

  if (action === "status") {
    const installed = existsSync(def.filePath);
    let active = false;
    if (installed) {
      if (platform === "linux") {
        const res = execImpl("systemctl", ["--user", "is-active", def.name]);
        active = res.status === 0 && (res.stdout ?? "").trim() === "active";
      } else if (platform === "darwin") {
        const res = execImpl("launchctl", ["list", def.name]);
        active = res.status === 0;
      } else if (platform === "win32") {
        const res = execImpl("schtasks", ["/Query", "/TN", def.name, "/FO", "LIST"]);
        active = res.status === 0 && /Status:\s*Running/i.test(res.stdout ?? "");
      }
    }
    const result = { manager: def.manager, name: def.name, installed, active, filePath: def.filePath };
    output(
      `Service (${def.manager}): ${installed ? (active ? "installed (active)" : "installed (inactive)") : "not installed"}\n`,
    );
    return result;
  }

  if (action === "install") {
    mkdirSync(dirname(def.filePath), { recursive: true, mode: 0o700 });
    writeFileSync(def.filePath, def.content, { mode: 0o600 });
    if (platform === "linux") {
      execImpl("systemctl", ["--user", "daemon-reload"]);
      const res = execImpl("systemctl", ["--user", "enable", "--now", def.name]);
      if (res.status !== 0) {
        output(`Unit written to ${def.filePath}. Enable manually if user systemd is inactive.\n`);
        return { installed: true, started: false, manager: def.manager, filePath: def.filePath };
      }
    } else if (platform === "darwin") {
      execImpl("launchctl", ["unload", def.filePath]);
      const res = execImpl("launchctl", ["load", "-w", def.filePath]);
      if (res.status !== 0) {
        output(`LaunchAgent written to ${def.filePath}. Load manually with launchctl if needed.\n`);
        return { installed: true, started: false, manager: def.manager, filePath: def.filePath };
      }
    } else if (platform === "win32") {
      const res = execImpl("schtasks", [
        "/Create",
        "/F",
        "/SC",
        "ONLOGON",
        "/TN",
        def.name,
        "/TR",
        `"${def.filePath}"`,
      ]);
      if (res.status !== 0) throw Error("Could not register Windows user scheduled task ArtooDaemon.");
      const started = execImpl("schtasks", ["/Run", "/TN", def.name]);
      if (started.status !== 0) {
        output(
          `Installed user service ${def.name} (${def.manager}), but could not start it immediately. Run artood start or log out and back in.\\n`,
        );
        return { installed: true, started: false, manager: def.manager, filePath: def.filePath };
      }
    }
    output(`Installed user service ${def.name} (${def.manager}).\n`);
    return { installed: true, started: true, manager: def.manager, filePath: def.filePath };
  }

  // uninstall
  if (platform === "linux") {
    execImpl("systemctl", ["--user", "disable", "--now", def.name]);
  } else if (platform === "darwin" && existsSync(def.filePath)) {
    execImpl("launchctl", ["unload", "-w", def.filePath]);
  } else if (platform === "win32") {
    execImpl("schtasks", ["/Delete", "/F", "/TN", def.name]);
  }
  if (existsSync(def.filePath)) unlinkSync(def.filePath);
  if (platform === "linux") execImpl("systemctl", ["--user", "daemon-reload"]);
  output(`Uninstalled user service ${def.name} (${def.manager}).\n`);
  return { uninstalled: true, manager: def.manager, name: def.name };
}

/** Run local host health checks without printing secrets. */
export function runDoctor({ env = process.env, execImpl = defaultExec, output = () => {} } = {}) {
  const checks = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    id: "node",
    ok: nodeMajor >= 24,
    detail: `Node.js ${process.versions.node}`,
  });

  const git = execImpl("git", ["--version"]);
  checks.push({
    id: "git",
    ok: git.status === 0,
    detail: git.status === 0 ? (git.stdout ?? "").trim() : "git executable not found on PATH",
  });

  const directory = stateDirectory(env);
  let stateOk = false;
  let stateDetail = "not initialized";
  if (existsSync(directory)) {
    const st = lstatSync(directory);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      stateDetail = "state path must be a real directory, not a symlink";
    } else if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
      stateDetail = "state directory permissions are too broad (expected 0700)";
    } else {
      stateOk = true;
      stateDetail = "protected directory ok";
    }
  } else {
    stateOk = true;
  }
  checks.push({ id: "state_directory", ok: stateOk, detail: stateDetail });

  let connectionOk = false;
  let connectionDetail = "not paired yet (run artood connect)";
  try {
    const conn = existsSync(directory) ? loadConnection(directory) : null;
    if (conn) {
      connectionOk = Boolean(conn.computerId && conn.origin);
      connectionDetail = conn.computerId
        ? `paired to ${conn.origin} (computer ${conn.computerId})`
        : `paired to ${conn.origin}, awaiting admin enrollment`;
    }
  } catch {
    connectionDetail = "saved connection file could not be read";
  }
  checks.push({ id: "connection", ok: connectionOk, detail: connectionDetail });

  const catalog = discoverCliCatalog(env);
  const installedClis = catalog
    .filter((item) => item.installStatus === "installed")
    .map((item) => `${item.id}@${item.version ?? "unknown"}`);
  checks.push({
    id: "cli_discovery",
    ok: installedClis.length > 0,
    detail: installedClis.length > 0 ? `detected: ${installedClis.join(", ")}` : "no supported model CLI detected",
  });

  const ok = checks.filter((c) => c.id === "node" || c.id === "git" || c.id === "state_directory").every((c) => c.ok);
  for (const check of checks) {
    output(`[${check.ok ? "OK" : "WARN"}] ${check.id}: ${check.detail}\n`);
  }
  return { ok, checks };
}

function isInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Explicitly provision private 0700 directories for temporary_directory and codex.home_directory. */
export function initPrivateDirs({ args = [], env = process.env, output = () => {} } = {}) {
  if (!args.includes("--confirm")) {
    throw Error("Refusing to create private directories without explicit --confirm flag.");
  }
  const directory = protectDirectory(stateDirectory(env));
  const conn = loadConnection(directory);
  const workspaceRoots = conn?.roots ?? [];
  const privateBase = join(directory, "private");
  const temporaryDirectory = join(privateBase, "tmp");
  const codexHomeDirectory = join(privateBase, "codex-home");
  for (const target of [privateBase, temporaryDirectory, codexHomeDirectory]) {
    for (const root of workspaceRoots) {
      if (isInside(target, root) || isInside(root, target)) {
        throw Error("Private directories must stay outside every agent workspace root.");
      }
    }
    if (existsSync(target)) {
      const info = lstatSync(target);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw Error(`Refusing to use non-directory or symlink path: ${target}`);
      }
      if (process.platform !== "win32") chmodSync(target, 0o700);
    } else {
      mkdirSync(target, { recursive: false, mode: 0o700 });
    }
    const stat = statSync(target);
    if (!stat.isDirectory()) throw Error(`Failed to initialize private directory: ${target}`);
  }
  output(
    `Initialized private directories:\n  temporary_directory: ${temporaryDirectory}\n  codex.home_directory: ${codexHomeDirectory}\n`,
  );
  return { temporaryDirectory, codexHomeDirectory };
}
