import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const containsPath = (root, path) => {
  const part = relative(root, path);
  return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
};

export function stateDirectory(env = process.env) {
  const directory = env.ARTOO_HOME || join(homedir(), ".artoo", "daemon");
  if (!isAbsolute(directory) || /[\u0000-\u001f]/u.test(directory))
    throw Error("ARTOO_HOME must be an absolute local directory.");
  return resolve(directory);
}

function powershell(script, input) {
  const executable = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const result = spawnSync(
    executable,
    ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop';" + script],
    {
      input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 128 * 1024,
      // PowerShell 7 module paths can prevent Windows PowerShell 5's ACL and
      // cryptography cmdlets from loading. Let the system host build its own path.
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath")),
    },
  );
  // PowerShell errors can embed its input. Never propagate its stderr or argv.
  if (result.error || result.status !== 0) throw Error("Windows could not protect the local Artoo credentials.");
  return result.stdout.trim();
}

export function protectDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  const normalize = (value) => (process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value));
  if (!stat.isDirectory() || stat.isSymbolicLink() || normalize(realpathSync(directory)) !== normalize(directory))
    throw Error("Artoo configuration must use a physical directory outside agent workspaces.");
  if (process.platform === "win32") {
    powershell(
      "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()));" +
        "$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=[Security.AccessControl.DirectorySecurity]::new();" +
        "$acl.SetOwner($owner);$acl.SetAccessRuleProtection($true,$false);" +
        "foreach($sid in @($owner,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){" +
        "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};" +
        // Set-Acl may request SACL privileges when reapplying a protected DACL.
        // Persist only the owner/access sections that this descriptor changes.
        "[IO.Directory]::SetAccessControl($p,$acl)",
      Buffer.from(directory).toString("base64"),
    );
  } else {
    if (stat.uid !== process.getuid()) throw Error("Artoo configuration must be owned by the current user.");
    chmodSync(directory, 0o700);
  }
  return directory;
}

export function readPrivateFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256 * 1024)
    throw Error("Invalid local Artoo configuration file.");
  if (process.platform !== "win32" && (stat.uid !== process.getuid() || stat.mode & 0o077))
    throw Error("Artoo configuration is readable by other users. Restrict its permissions before continuing.");
  return readFileSync(path);
}

/** Inspect an operator-selected credential without reading it or changing its ACL. */
export function assertPrivateProviderKeyFile(path) {
  const stat = lstatSync(path);
  const normalize = (value) => (process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value));
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size < 1 ||
    stat.size > 4096 ||
    normalize(realpathSync.native(path)) !== normalize(path)
  )
    throw Error("Provider key requires a bounded physical single-link file.");
  if (process.platform !== "win32") {
    if (stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error("Provider key file must be private to the current user (mode 0600).");
    return;
  }
  try {
    powershell(
      "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()));" +
        "$trusted=@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464');" +
        "$fileMask=[Security.AccessControl.FileSystemRights]'Read,Write,ExecuteFile,Delete,ChangePermissions,TakeOwnership';" +
        "$parentMask=[Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles,Delete,ChangePermissions,TakeOwnership,WriteAttributes,WriteExtendedAttributes';" +
        "$cursor=[IO.FileInfo]::new($p);$first=$true;while($null -ne $cursor){" +
        "$acl=Get-Acl -LiteralPath $cursor.FullName;$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;" +
        "if($trusted -notcontains $owner){throw 'Untrusted credential owner'};" +
        "$raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0);" +
        "if(-not ($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclPresent) -or $null -eq $raw.DiscretionaryAcl){throw 'Missing credential DACL'};" +
        "foreach($ace in $raw.DiscretionaryAcl){" +
        "if($ace.AceType -notin @([Security.AccessControl.AceType]::AccessAllowed,[Security.AccessControl.AceType]::AccessDenied)){throw 'Unsupported credential ACE'};" +
        // Generic permission bits are not represented by FileSystemRights masks.
        "if($ace.AceType -eq [Security.AccessControl.AceType]::AccessAllowed -and -not ([int]$ace.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly) " +
        "-and $trusted -notcontains $ace.SecurityIdentifier.Value -and ([long]$ace.AccessMask -band [long]4026531840)){throw 'Untrusted generic credential rights'}};" +
        "$mask=if($first){$fileMask}else{$parentMask};" +
        "foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){" +
        "if($rule.AccessControlType -eq 'Allow' -and -not ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) " +
        "-and $trusted -notcontains $rule.IdentityReference.Value -and ($rule.FileSystemRights -band $mask)){throw 'Credential permissions are not private'}};" +
        "$cursor=if($first){$cursor.Directory}else{$cursor.Parent};$first=$false}",
      Buffer.from(path).toString("base64"),
    );
  } catch {
    throw Error(
      "Provider key file and its parent paths must have private, trusted Windows permissions; no ACL was changed.",
    );
  }
}

export function atomicPrivateFile(path, bytes) {
  const temporary = join(dirname(path), `.write-${randomUUID()}`);
  writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

export function saveConnection(directory, connection) {
  validateConnection(connection);
  protectDirectory(directory);
  const bytes = Buffer.from(JSON.stringify(connection));
  const protectedBytes =
    process.platform === "win32"
      ? Buffer.from(
          powershell(
            "Add-Type -AssemblyName System.Security;" +
              "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
              "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))",
            bytes.toString("base64"),
          ),
          "base64",
        )
      : bytes;
  atomicPrivateFile(join(directory, "connection.dat"), protectedBytes);
}

export function loadConnection(directory) {
  const path = join(directory, "connection.dat");
  if (!existsSync(path)) return null;
  const bytes = readPrivateFile(path);
  let connection;
  try {
    const plain =
      process.platform === "win32"
        ? Buffer.from(
            powershell(
              "Add-Type -AssemblyName System.Security;" +
                "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
                "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))",
              bytes.toString("base64"),
            ),
            "base64",
          )
        : bytes;
    connection = JSON.parse(plain.toString("utf8"));
  } catch {
    throw Error("Saved Artoo credentials cannot be read by this user.");
  }
  validateConnection(connection);
  return connection;
}

export function serverOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error("Use your Artoo HTTPS website address with --server.");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw Error("--server must be an HTTPS website origin (HTTP is allowed only on localhost).");
  return url.origin;
}

export function validateConnection(connection) {
  const token = (value) =>
    typeof value === "string" && value.length >= 16 && value.length <= 4096 && !/[\s\u0000-\u001f]/u.test(value);
  const id = (value) => typeof value === "string" && /^[A-Za-z0-9._:-]{1,256}$/u.test(value);
  const optionalBinary = (value) =>
    value === undefined ||
    value === null ||
    (typeof value === "string" && isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value));
  if (
    !plainObject(connection) ||
    connection.version !== 1 ||
    connection.origin !== serverOrigin(connection.origin) ||
    !id(connection.deviceId) ||
    (connection.computerId !== null && !id(connection.computerId)) ||
    !token(connection.nodeToken) ||
    (connection.controlToken !== null && !token(connection.controlToken)) ||
    !Array.isArray(connection.roots) ||
    !connection.roots.length ||
    connection.roots.some((root) => typeof root !== "string" || !isAbsolute(root) || /[,;\u0000-\u001f]/u.test(root)) ||
    !Array.isArray(connection.runtimes) ||
    connection.runtimes.some(
      (runtime) => !CONTROLLED_CLI_CATALOG.some((item) => item.id === runtime && item.kind === "existing"),
    ) ||
    (connection.codexBinary !== null &&
      (typeof connection.codexBinary !== "string" ||
        !isAbsolute(connection.codexBinary) ||
        /[\u0000-\u001f\u007f]/u.test(connection.codexBinary))) ||
    !optionalBinary(connection.claudeBinary) ||
    !optionalBinary(connection.copilotBinary) ||
    !optionalBinary(connection.agyBinary) ||
    !optionalBinary(connection.grokBinary)
  )
    throw Error("Saved Artoo connection is invalid. No connection was attempted.");
  return connection;
}

export function prepareWorkspace(path, state, packageDirectory) {
  if (typeof path !== "string" || !isAbsolute(path) || /[,;\u0000-\u001f]/u.test(path))
    throw Error("--workspace must be an absolute local directory without commas, semicolons or control characters.");
  const selected = resolve(path);
  // Protect credentials and installed executable files from task write scopes.
  if (containsPath(selected, state) || containsPath(selected, packageDirectory) || containsPath(state, selected))
    throw Error("Choose a workspace outside the Artoo configuration and installation directories.");
  mkdirSync(selected, { recursive: true });
  const physical = realpathSync(selected);
  if (/[,;\u0000-\u001f]/u.test(physical))
    throw Error("The workspace resolves to a path containing commas, semicolons or control characters.");
  if (containsPath(physical, state) || containsPath(physical, packageDirectory) || containsPath(state, physical))
    throw Error("The workspace resolves into the Artoo configuration or installation.");
  return physical;
}

export const CONTROLLED_CLI_CATALOG = Object.freeze([
  Object.freeze({ id: "codex", displayName: "Codex", command: "codex", kind: "existing" }),
  Object.freeze({ id: "claude-code", displayName: "Claude Code", command: "claude", kind: "existing" }),
  Object.freeze({ id: "copilot", displayName: "GitHub Copilot CLI", command: "copilot", kind: "existing" }),
  Object.freeze({ id: "agy", displayName: "Antigravity CLI", command: "agy", kind: "existing" }),
  Object.freeze({ id: "grok", displayName: "Grok Build CLI", command: "grok", kind: "existing" }),
  Object.freeze({ id: "gemini", displayName: "Gemini CLI", command: "gemini", kind: "unsupported" }),
  Object.freeze({ id: "opencode", displayName: "OpenCode", command: "opencode", kind: "unsupported" }),
  Object.freeze({ id: "cursor", displayName: "Cursor CLI", command: "cursor", kind: "unsupported" }),
]);

const NPM_SHIM_SCRIPT_RE = /["']%dp0%[\\/]([^"'\r\n]+\.(?:c?js|mjs))["']/i;
const SEMVER_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)\b/;

function minimalProbeEnvironment(env) {
  const allowed = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TMP|TEMP|TMPDIR|LANG|LC_ALL)$/i.test(key)) {
      allowed[key] = value;
    }
  }
  return allowed;
}

function fileFingerprint(filePath) {
  const stat = statSync(filePath);
  if (!stat.isFile()) return null;
  const physical = realpathSync(filePath);
  const hash = createHash("sha256");
  hash.update(physical);
  hash.update("\0");
  hash.update(String(stat.size));
  hash.update("\0");
  hash.update(String(Math.trunc(stat.mtimeMs)));
  if (stat.size <= 16 * 1024 * 1024) {
    hash.update("\0");
    hash.update(readFileSync(physical));
  }
  return { physical, fingerprint: `sha256:${hash.digest("hex")}` };
}

/** Resolve one controlled CLI candidate on PATH without invoking a shell. */
export function inspectCliEntrypoint(command, env = process.env, { binaryOverride, platform = process.platform } = {}) {
  const checkCandidate = (candidatePath, extension) => {
    try {
      const lst = lstatSync(candidatePath);
      if (!lst.isFile() && !lst.isSymbolicLink()) return null;
      const st = statSync(candidatePath);
      if (!st.isFile()) return null;
      accessSync(candidatePath, platform === "win32" ? constants.F_OK : constants.X_OK);
      if (platform === "win32" && (extension === ".cmd" || extension === ".bat")) {
        const shim = readFileSync(candidatePath, "utf8");
        const script = NPM_SHIM_SCRIPT_RE.exec(shim)?.[1];
        if (!script) return { status: "unverified_shim" };
        const entry = resolve(dirname(candidatePath), script);
        const identity = fileFingerprint(entry);
        if (!identity) return { status: "unverified_shim" };
        return {
          status: "resolved",
          executable: process.execPath,
          prefixArgs: [identity.physical],
          entrypointPath: identity.physical,
          fingerprint: identity.fingerprint,
        };
      }
      const identity = fileFingerprint(candidatePath);
      if (!identity) return null;
      return {
        status: "resolved",
        executable: identity.physical,
        prefixArgs: [],
        entrypointPath: identity.physical,
        fingerprint: identity.fingerprint,
      };
    } catch {
      return null;
    }
  };

  if (binaryOverride) {
    if (
      typeof binaryOverride !== "string" ||
      !isAbsolute(binaryOverride) ||
      /[\u0000-\u001f\u007f]/.test(binaryOverride)
    ) {
      return { status: "missing" };
    }
    const ext = binaryOverride.toLowerCase().endsWith(".cmd")
      ? ".cmd"
      : binaryOverride.toLowerCase().endsWith(".bat")
        ? ".bat"
        : "";
    return checkCandidate(binaryOverride, ext) ?? { status: "missing" };
  }

  const paths =
    Object.entries(env)
      .find(([key]) => key.toLowerCase() === "path")?.[1]
      ?.split(delimiter)
      .filter(isAbsolute) ?? [];
  const extensions = platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  for (const directory of paths) {
    for (const extension of extensions) {
      const match = checkCandidate(join(directory, command + extension), extension);
      if (match) return match;
    }
  }
  if (platform === "win32") {
    for (const candidate of knownWindowsCliCandidates(command, env)) {
      const match = checkCandidate(candidate, ".exe");
      if (match) return match;
    }
  }
  return { status: "missing" };
}

function runBoundedCliProbe(executable, args, env, timeoutMs, maxBuffer = 16 * 1024) {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    cwd: tmpdir(),
    env: minimalProbeEnvironment(env),
  });
  if (result.error || result.signal !== null || result.status !== 0) return null;
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
}

/** Confirm CLI product identity and extract sanitized version without spending model quota. */
export function probeCliVersionAndIdentity(id, resolved, env = process.env, { timeoutMs = 3000 } = {}) {
  const versionOutput = runBoundedCliProbe(resolved.executable, [...resolved.prefixArgs, "--version"], env, timeoutMs);
  if (!versionOutput) return { confirmed: false, version: null };
  const cleanVersion = (match) => (match && match[1] && match[1].length <= 64 ? match[1] : null);
  switch (id) {
    case "grok": {
      const version = cleanVersion(
        /^(?:grok(?:[- ](?:build|cli))?\s+)?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/im.exec(versionOutput),
      );
      if (!version) return { confirmed: false, version: null };
      const help = runBoundedCliProbe(
        resolved.executable,
        [...resolved.prefixArgs, "--help"],
        env,
        timeoutMs,
        64 * 1024,
      );
      const required = [
        "--prompt-file",
        "--verbatim",
        "--no-auto-update",
        "--output-format",
        "--permission-mode",
        "--tools",
        "--rules",
        "--deny",
      ];
      const flags = new Set(help?.match(/--[a-z][a-z0-9-]*/g));
      if (!help || !/\bgrok\b/i.test(help) || !required.every((flag) => flags.has(flag)))
        return { confirmed: false, version: null };
      return { confirmed: true, version };
    }
    case "copilot": {
      const version = cleanVersion(/GitHub Copilot CLI\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput));
      return version ? { confirmed: true, version } : { confirmed: false, version: null };
    }
    case "agy": {
      if (/copilot|gemini\s+cli|cursor|opencode|codex|claude/i.test(versionOutput))
        return { confirmed: false, version: null };
      const named = /antigravity[^\r\n]*?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput);
      const bare = /^\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)\s*$/m.exec(versionOutput);
      const version = cleanVersion(named ?? bare);
      if (!version) return { confirmed: false, version: null };
      if (!named) {
        const help = runBoundedCliProbe(resolved.executable, [...resolved.prefixArgs, "acp", "--help"], env, timeoutMs);
        if (!help || !/antigravity/i.test(help)) return { confirmed: false, version: null };
      }
      return { confirmed: true, version };
    }
    case "gemini": {
      if (/antigravity|copilot|cursor|opencode|codex|claude/i.test(versionOutput))
        return { confirmed: false, version: null };
      const named = /gemini[^\r\n]*?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput);
      const bare = /^\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)\s*$/m.exec(versionOutput);
      const version = cleanVersion(named ?? bare);
      if (!version) return { confirmed: false, version: null };
      if (!named) {
        const help = runBoundedCliProbe(resolved.executable, [...resolved.prefixArgs, "--help"], env, timeoutMs);
        if (!help || !/gemini/i.test(help)) return { confirmed: false, version: null };
      }
      return { confirmed: true, version };
    }
    case "opencode": {
      const version = cleanVersion(/opencode[^\r\n]*?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput));
      return version ? { confirmed: true, version } : { confirmed: false, version: null };
    }
    case "cursor": {
      const version = cleanVersion(/cursor[^\r\n]*?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput));
      return version ? { confirmed: true, version } : { confirmed: false, version: null };
    }
    case "codex": {
      const version = cleanVersion(
        /codex[^\r\n]*?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)/i.exec(versionOutput) ??
          /^\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z._-]+)?)\s*$/m.exec(versionOutput),
      );
      return version ? { confirmed: true, version } : { confirmed: false, version: null };
    }
    case "claude-code": {
      const match = /claude/i.test(versionOutput) ? SEMVER_RE.exec(versionOutput) : null;
      const version = cleanVersion(match);
      return version ? { confirmed: true, version } : { confirmed: false, version: null };
    }
    default:
      return { confirmed: false, version: null };
  }
}

/** Probe all built-in CLIs into memory without changing connection.dat v1 runtimes. */
export function discoverCliCatalog(env = process.env, options = {}) {
  const overrides = options.binaryOverrides ?? {};
  const probe = options.probeVersion ?? probeCliVersionAndIdentity;
  return CONTROLLED_CLI_CATALOG.map((item) => {
    const inspected = inspectCliEntrypoint(item.command, env, {
      binaryOverride: overrides[item.id],
      platform: options.platform ?? process.platform,
    });
    if (inspected.status === "missing") {
      return {
        id: item.id,
        displayName: item.displayName,
        kind: item.kind,
        installStatus: "missing",
        reasonCode: "not_installed",
        version: null,
        fingerprint: null,
        resolved: null,
      };
    }
    if (inspected.status === "unverified_shim") {
      return {
        id: item.id,
        displayName: item.displayName,
        kind: item.kind,
        installStatus: "unverified_entrypoint",
        reasonCode: "unverified_windows_shim",
        version: null,
        fingerprint: null,
        resolved: null,
      };
    }
    const identity = probe(item.id, inspected, env, { timeoutMs: options.timeoutMs });
    if (!identity?.confirmed) {
      return {
        id: item.id,
        displayName: item.displayName,
        kind: item.kind,
        installStatus: "unverified_entrypoint",
        reasonCode: "identity_unconfirmed",
        version: null,
        fingerprint: null,
        resolved: null,
      };
    }
    return {
      id: item.id,
      displayName: item.displayName,
      kind: item.kind,
      installStatus: "installed",
      reasonCode: null,
      version: identity.version,
      fingerprint: inspected.fingerprint,
      resolved: inspected,
    };
  });
}

function knownWindowsCliCandidates(command, env) {
  if (command === "grok") {
    const home = Object.entries(env).find(([key]) => key.toLowerCase() === "userprofile")?.[1];
    return home && isAbsolute(home) ? [join(home, ".grok", "bin", "grok.exe")] : [];
  }
  const localAppData = Object.entries(env).find(([key]) => key.toLowerCase() === "localappdata")?.[1];
  if (!localAppData || !isAbsolute(localAppData)) return [];
  switch (command) {
    case "codex":
      return [join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe")];
    case "copilot":
      return [join(localAppData, "GitHubCopilotCLI", "copilot.exe")];
    case "agy":
      return [join(localAppData, "agy", "bin", "agy.exe")];
    default:
      return [];
  }
}

export function discoverRuntimes(env = process.env) {
  const paths =
    Object.entries(env)
      .find(([key]) => key.toLowerCase() === "path")?.[1]
      ?.split(delimiter)
      .filter(isAbsolute) ?? [];
  const checkFile = (path, extension) => {
    try {
      if (!lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink()) return null;
      accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      if (extension === ".cmd" && !/["']%dp0%[\\/]([^"'\r\n]+\.(?:c?js|mjs))["']/i.test(readFileSync(path, "utf8")))
        return null;
      return realpathSync(path);
    } catch {
      return null;
    }
  };
  const find = (name) => {
    for (const directory of paths)
      for (const extension of process.platform === "win32" ? [".exe", ".cmd", ""] : [""]) {
        const match = checkFile(join(directory, name + extension), extension);
        if (match) return match;
      }
    if (process.platform === "win32") {
      for (const candidate of knownWindowsCliCandidates(name, env)) {
        const match = checkFile(candidate, ".exe");
        if (match) return match;
      }
    }
    return null;
  };
  const codexBinary = find("codex"),
    claudeBinary = find("claude"),
    copilotBinary = find("copilot"),
    agyBinary = find("agy");
  const grokBinary = process.platform === "win32" && process.arch === "x64" ? find("grok") : null;
  const grok = grokBinary && inspectCliEntrypoint("grok", env, { binaryOverride: grokBinary });
  const grokReady = grok?.status === "resolved" && probeCliVersionAndIdentity("grok", grok, env).confirmed;
  return {
    codexBinary,
    ...(claudeBinary ? { claudeBinary } : {}),
    ...(copilotBinary ? { copilotBinary } : {}),
    ...(agyBinary ? { agyBinary } : {}),
    ...(grokReady ? { grokBinary } : {}),
    runtimes: [
      ...(codexBinary ? ["codex"] : []),
      ...(claudeBinary ? ["claude-code"] : []),
      ...(copilotBinary ? ["copilot"] : []),
      ...(agyBinary ? ["agy"] : []),
      ...(grokReady ? ["grok"] : []),
    ],
  };
}

export function connectionEnvironment(connection, base = process.env) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !/^ARTOO_/i.test(key)));
  const url = new URL("/api/v1/node", connection.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("token", connection.nodeToken);
  return {
    ...env,
    ARTOO_NODE_URL: url.href,
    ARTOO_NODE_ID: connection.computerId,
    ARTOO_ALLOWED_ROOTS: connection.roots.join(";"),
    ARTOO_RUNTIMES: connection.runtimes.length ? connection.runtimes.join(",") : "none",
    ...(base.ARTOO_ALLOW_SKILL_INSTALL === "1" ? { ARTOO_ALLOW_SKILL_INSTALL: "1" } : {}),
    ...(connection.codexBinary ? { ARTOO_CODEX_BINARY: connection.codexBinary } : {}),
    ...(connection.claudeBinary ? { ARTOO_CLAUDE_BINARY: connection.claudeBinary } : {}),
    ...(connection.copilotBinary ? { ARTOO_COPILOT_BINARY: connection.copilotBinary } : {}),
    ...(connection.agyBinary ? { ARTOO_AGY_BINARY: connection.agyBinary } : {}),
    ...(connection.grokBinary ? { ARTOO_GROK_BINARY: connection.grokBinary } : {}),
  };
}
