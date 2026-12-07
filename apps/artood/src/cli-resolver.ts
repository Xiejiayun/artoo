import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function knownWindowsBinaryPath(command: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData || !isAbsolute(localAppData)) return undefined;
  switch (command) {
    case "codex":
      return join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe");
    case "copilot":
      return join(localAppData, "GitHubCopilotCLI", "copilot.exe");
    case "agy":
      return join(localAppData, "agy", "bin", "agy.exe");
    default:
      return undefined;
  }
}

/** Resolve operator-installed executables without invoking a shell or searching a task's cwd. */
export function resolveCliCommand(command: string, searchPath = process.env.PATH ?? ""): string[] | undefined {
  const extensions = process.platform === "win32" && !extname(command) ? [".exe", ".cmd", ""] : [""];
  const candidates = isAbsolute(command)
    ? extensions.map((extension) => command + extension)
    : searchPath
        .split(delimiter)
        .filter((directory) => directory && isAbsolute(directory))
        .flatMap((directory) => extensions.map((extension) => join(directory, command + extension)));
  if (!isAbsolute(command)) {
    const known = knownWindowsBinaryPath(command);
    if (known) candidates.push(known);
  }
  for (const candidate of candidates) {
    if (!executable(candidate)) continue;
    if (/\.(cmd|bat)$/i.test(candidate)) {
      // npm's Windows shim points to its Node entrypoint. Resolve that exact
      // script and pass argv directly; never execute arbitrary batch syntax.
      const shim = readFileSync(candidate, "utf8");
      const script = /["']%dp0%[\\/]([^"'\r\n]+\.(?:c?js|mjs))["']/i.exec(shim)?.[1];
      if (!script) continue;
      const entry = resolve(dirname(candidate), script);
      if (!existsSync(entry) || !statSync(entry).isFile()) continue;
      return [process.execPath, entry];
    }
    return [candidate];
  }
  return undefined;
}

export function runtimeAvailable(runtime: string, binaryPath?: string): boolean {
  return resolveCliCommand(binaryPath ?? (runtime === "claude-code" ? "claude" : runtime)) !== undefined;
}
