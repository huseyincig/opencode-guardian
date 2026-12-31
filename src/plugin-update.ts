/** Guardian self-update: registry check, install detection and an explicitly confirmed CLI update. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PACKAGE = "opencode-guardian";
const REGISTRY_HOST = "registry.npmjs.org";
const REGISTRY = `https://${REGISTRY_HOST}/${PACKAGE}/latest`;
const MAX_REGISTRY_BYTES = 256 * 1024;
const MAX_CONFIG_BYTES = 256 * 1024;
const REGISTRY_TIMEOUT_MS = 4_000;
const HOST_LIST_TIMEOUT_MS = 2_000;
const OK_CACHE_MS = 6 * 60 * 60 * 1000;
const FAIL_CACHE_MS = 5 * 60 * 1000;
const REFRESH_DEBOUNCE_MS = 30_000;
const INSTALL_CACHE_MS = 30_000;
// Matched case-insensitively: Windows names and proxy variables vary in casing.
const CHILD_ENV_ALLOWLIST =
  /^(PATH|HOME|USERPROFILE|TMPDIR|TEMP|TMP|LANG|LC_.*|XDG_.*|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_.*|SYSTEMROOT|WINDIR|COMSPEC|APPDATA|LOCALAPPDATA|PATHEXT|PROGRAMFILES|OPENCODE_PASSWORD|OPENCODE_SERVER_PASSWORD|OPENCODE_CONFIG_DIR|OPENCODE_SERVER_URL)$/i;
const VERSION_TIMEOUT_MS = 10_000;
const UPDATE_TIMEOUT_MS = 120_000;
const UPDATE_LOCK = Symbol.for("opencode-guardian.plugin-update.lock");

export interface PluginUpdateStatus {
  current: string;
  latest?: string;
  updateAvailable: boolean;
  installKind: "npm" | "source";
  pinnedSpec?: string;
  restartRequired?: boolean;
  checkedAt?: string;
}

export interface UpdatePluginOutput {
  ok: boolean;
  status: "updated" | "up_to_date" | "pinned" | "unsupported" | "in_progress" | "failed";
  current?: string;
  latest?: string;
  restartRequired?: boolean;
  command?: string;
  message: string;
}

export interface PluginUpdateCliResult {
  code: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string | undefined;
  timedOut?: boolean | undefined;
}

export interface PluginUpdateDeps {
  packageRoot: string;
  directory?: string | undefined;
  signal?: AbortSignal | undefined;
  listPlugins?: ((input?: { location?: { directory?: string } }) => Promise<unknown>) | undefined;
  fetcher?: typeof fetch | undefined;
  now?: (() => number) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  runCli?: ((
    command: string,
    args: readonly string[],
    options: { cwd?: string | undefined; env: NodeJS.ProcessEnv; timeoutMs: number }
  ) => Promise<PluginUpdateCliResult>) | undefined;
}

export interface PluginUpdateManager {
  getStatus(options?: {
    refresh?: boolean | undefined;
    directory?: string | undefined;
    /** `false` answers from the registry cache without any network I/O. */
    allowNetwork?: boolean | undefined;
    /** Answer from the registry cache and let a due check finish on its own; ignored with `refresh`. */
    background?: boolean | undefined;
  }): Promise<PluginUpdateStatus>;
  applyUpdate(options: { confirm: boolean; directory?: string | undefined }): Promise<UpdatePluginOutput>;
}

type InstallInfo =
  | { kind: "source" }
  | { kind: "npm"; target: string; pinnedSpec?: string };

interface RegistryCache {
  ok: boolean;
  at: number;
  latest?: string;
}

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** Only stable releases are offered, so a prerelease install is never downgraded to an older stable. */
function isNewerRelease(current: string, latest: string): boolean {
  const a = VERSION_PATTERN.exec(current);
  const b = VERSION_PATTERN.exec(latest);
  if (!a || !b || b[4] !== undefined) return false;
  for (let i = 1; i <= 3; i++) {
    const before = BigInt(a[i] ?? "0");
    const after = BigInt(b[i] ?? "0");
    if (before !== after) return after > before;
  }
  return a[4] !== undefined;
}

function readBoundedFile(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    const read = fs.readSync(fd, buffer, 0, stat.size, 0);
    return buffer.toString("utf8", 0, read);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parseJsonc(text: string): unknown {
  const json = text
    .replace(/^\uFEFF/, "")
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, str: string | undefined) => str ?? "")
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_match, str: string | undefined) => str ?? "");
  return JSON.parse(json);
}

/** Classifies a configured plugin spec; undefined means it does not refer to Guardian. */
function classifySpec(spec: string): InstallInfo | undefined {
  const trimmed = spec.trim();
  if (trimmed.startsWith("-")) return undefined;
  const bare = trimmed.replace(/^npm:/, "");
  if (bare === PACKAGE || bare === `${PACKAGE}@latest`) return { kind: "npm", target: trimmed };
  if (bare.startsWith(`${PACKAGE}@`)) {
    return /[/\\]|^(git|https?|file|github|ssh):/.test(bare.slice(PACKAGE.length + 1))
      ? { kind: "source" }
      : { kind: "npm", target: trimmed, pinnedSpec: trimmed };
  }
  if (!trimmed.startsWith("@") && /(^|[/\\:])opencode-guardian(\.git)?([#@].*)?[/\\]?$/.test(trimmed)) {
    return { kind: "source" };
  }
  return undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** Host plugin entries, with the one identifying itself as Guardian first. */
function hostEntries(response: unknown): Record<string, unknown>[] {
  const data = Array.isArray(response) ? response : record(response)?.data;
  if (!Array.isArray(data)) return [];
  const entries = data.map(record).filter((entry) => entry !== undefined);
  return entries.sort((a, b) => Number(b.id === PACKAGE) - Number(a.id === PACKAGE));
}

function fromHostList(response: unknown): InstallInfo | undefined {
  for (const entry of hostEntries(response)) {
    const source = record(entry.source);
    if (!source) continue;
    if (source.type === "local" && entry.id === PACKAGE) return { kind: "source" };
    if (source.type === "package" && typeof source.target === "string") {
      const info = classifySpec(source.target);
      if (info) return info;
    }
  }
  return undefined;
}

function hostPackageVersion(response: unknown): string | undefined {
  for (const entry of hostEntries(response)) {
    const source = record(entry.source);
    if (source?.type === "package" && typeof source.target === "string" &&
        typeof source.version === "string" && classifySpec(source.target)?.kind === "npm") {
      return source.version;
    }
  }
  return undefined;
}

function readManifestVersion(packageRoot: string): string | undefined {
  const raw = readBoundedFile(path.join(packageRoot, "package.json"));
  try {
    const version = raw === undefined ? undefined : record(JSON.parse(raw))?.version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

async function queryHost(deps: PluginUpdateDeps, directory: string | undefined): Promise<unknown> {
  if (!deps.listPlugins) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), HOST_LIST_TIMEOUT_MS);
      timer.unref?.();
    });
    const listed = deps.listPlugins(directory ? { location: { directory } } : undefined);
    return await Promise.race([listed, expired]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function globalConfigDirectory(env: NodeJS.ProcessEnv): string {
  if (env.OPENCODE_CONFIG_DIR?.trim()) return path.resolve(env.OPENCODE_CONFIG_DIR.trim());
  if (env.XDG_CONFIG_HOME?.trim()) return path.join(path.resolve(env.XDG_CONFIG_HOME.trim()), "opencode");
  return path.join(env.HOME || os.homedir(), ".config", "opencode");
}

function configSpecs(directory: string): InstallInfo[] {
  const found: InstallInfo[] = [];
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const raw = readBoundedFile(path.join(directory, name));
    if (raw === undefined) continue;
    let config: Record<string, unknown> | undefined;
    try { config = record(parseJsonc(raw)); } catch { continue; }
    for (const list of [config?.plugins, config?.plugin]) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const spec: unknown = Array.isArray(item) ? item[0] : record(item)?.package ?? item;
        const info = typeof spec === "string" ? classifySpec(spec) : undefined;
        if (info) found.push(info);
      }
    }
  }
  return found;
}

/** The nearest configuration level naming Guardian wins; a pin on that level is respected. */
function fromConfigFiles(directory: string | undefined, env: NodeJS.ProcessEnv): InstallInfo | undefined {
  const levels: string[][] = [];
  if (directory) {
    let current = path.resolve(directory);
    for (let depth = 0; depth < 32; depth++) {
      levels.push([path.join(current, ".opencode"), current]);
      const parent = path.dirname(current);
      if (parent === current || fs.existsSync(path.join(current, ".git"))) break;
      current = parent;
    }
  }
  levels.push([globalConfigDirectory(env)]);
  for (const level of levels) {
    const found = level.flatMap(configSpecs);
    if (found.length === 0) continue;
    return found.find((info) => info.kind === "npm" && info.pinnedSpec !== undefined) ?? found[0];
  }
  return undefined;
}

function isSourceCheckout(packageRoot: string): boolean {
  let root = path.resolve(packageRoot);
  try { root = fs.realpathSync(root); } catch {}
  return fs.existsSync(path.join(root, ".git")) || !root.split(path.sep).includes("node_modules");
}

function realpathLoose(target: string): string {
  try { return fs.realpathSync(target); } catch { return path.resolve(target); }
}

function isInside(candidate: string, base: string): boolean {
  const relative = path.relative(base, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function enclosingGitRoot(directory: string): string | undefined {
  let current = directory;
  while (!fs.existsSync(path.join(current, ".git"))) {
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return current;
}

function cliCandidates(env: NodeJS.ProcessEnv, workspaces: readonly string[]): string[] {
  const home = realpathLoose(env.HOME || os.homedir());
  // A home or filesystem-root "workspace" would exclude every user-level install.
  const excluded = workspaces
    .map(realpathLoose)
    .flatMap((workspace) => [workspace, enclosingGitRoot(workspace)])
    .filter((root) => root !== undefined)
    .filter((root) => !isInside(home, root));
  // Windows .cmd/.bat/.ps1 shims require a shell and are deliberately not considered.
  const names = process.platform === "win32" ? ["opencode.exe", "opencode-cli.exe"] : ["opencode", "opencode-cli"];
  const directories = (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry) && !/[/\\]node_modules[/\\]\.bin[/\\]?$/.test(entry));
  directories.push(path.join(home, ".opencode", "bin"));
  const paths = directories.flatMap((directory) => names.map((name) => path.join(directory, name)));
  if (names.includes(path.basename(process.execPath))) paths.unshift(process.execPath);

  return paths.flatMap((candidate) => {
    try {
      const real = fs.realpathSync(candidate);
      const stat = fs.statSync(real);
      if (!stat.isFile()) return [];
      if (excluded.some((root) => isInside(candidate, root) || isInside(real, root))) return [];
      if (process.platform !== "win32") {
        if ((stat.mode & 0o002) !== 0) return [];
        const trustedOwner = stat.uid === 0 || stat.uid === process.getuid?.();
        if ((stat.mode & 0o020) !== 0 && !trustedOwner) return [];
        fs.accessSync(real, fs.constants.X_OK);
      }
      return [real];
    } catch {
      return [];
    }
  });
}

function sanitizedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => CHILD_ENV_ALLOWLIST.test(key)));
}

const executeCli: NonNullable<PluginUpdateDeps["runCli"]> = (command, args, options) =>
  new Promise((resolve) => {
    execFile(command, [...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: options.env,
      shell: false,
      windowsHide: true,
      timeout: options.timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    }, (error, stdout, stderr) => {
      resolve({
        code: !error ? 0 : typeof error.code === "number" ? error.code : null,
        stdout,
        stderr,
        ...(typeof error?.code === "string" ? { errorCode: error.code } : {}),
        ...(error?.killed && typeof error.code !== "string" ? { timedOut: true } : {}),
      });
    });
  });

/** Maps CLI failures to static text; raw output may carry paths or credentials and is never returned. */
function describeCliFailure(result: PluginUpdateCliResult): string {
  if (result.timedOut) return "The OpenCode CLI update timed out.";
  const text = `${result.errorCode ?? ""}\n${result.stderr}\n${result.stdout}`;
  if (/ENOENT/.test(result.errorCode ?? "")) return "The OpenCode CLI could not be started.";
  if (/EACCES|EPERM|permission denied/i.test(text)) return "The update was denied by filesystem permissions.";
  if (/unknown (sub)?command|unrecognized (sub)?command/i.test(text)) return "This OpenCode CLI does not support plugin updates.";
  if (/unauthorized|\b401\b/i.test(text)) return "The OpenCode server rejected the CLI credentials.";
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|fetch failed/i.test(text)) {
    return "The update failed because of a network or server connection error.";
  }
  return "The OpenCode CLI reported that the update failed.";
}

async function readRegistryBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (declared > MAX_REGISTRY_BYTES) throw new Error("registry response too large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("registry response has no body");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REGISTRY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("registry response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createGuardianUpdateManager(deps: PluginUpdateDeps): PluginUpdateManager {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const current = readManifestVersion(deps.packageRoot) ?? "unknown";
  const installCache = new Map<string, { at: number; info: Promise<InstallInfo> }>();
  let cache: RegistryCache | undefined;
  let pending: Promise<RegistryCache | undefined> | undefined;
  let restartRequired = false;

  const fetchLatest = async (): Promise<RegistryCache | undefined> => {
    try {
      const timeout = AbortSignal.timeout(REGISTRY_TIMEOUT_MS);
      const response = await (deps.fetcher ?? fetch)(REGISTRY, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout,
      });
      if (response.url) {
        const url = new URL(response.url);
        if (url.protocol !== "https:" || url.host !== REGISTRY_HOST) throw new Error("unexpected registry host");
      }
      if (!response.ok) throw new Error("registry request failed");
      const body = record(JSON.parse(await readRegistryBody(response)));
      const version = body?.version;
      if (body?.name !== PACKAGE || typeof version !== "string" || !VERSION_PATTERN.test(version) || version.includes("-")) {
        throw new Error("unexpected registry payload");
      }
      cache = { ok: true, at: now(), latest: version };
    } catch {
      if (!deps.signal?.aborted) {
        cache = { ok: false, at: now(), ...(cache?.latest ? { latest: cache.latest } : {}) };
      }
    }
    return cache;
  };

  const checkRegistry = async (refresh: boolean): Promise<RegistryCache | undefined> => {
    if (deps.signal?.aborted) return cache;
    if (cache) {
      const ttl = refresh ? REFRESH_DEBOUNCE_MS : cache.ok ? OK_CACHE_MS : FAIL_CACHE_MS;
      if (now() - cache.at < ttl) return cache;
    }
    pending ??= fetchLatest().finally(() => { pending = undefined; });
    return pending;
  };

  const detectInstall = async (directory: string | undefined): Promise<InstallInfo> => {
    if (isSourceCheckout(deps.packageRoot)) return { kind: "source" };
    return fromHostList(await queryHost(deps, directory)) ??
      fromConfigFiles(directory, env) ??
      { kind: "npm", target: PACKAGE };
  };

  const cachedInstall = (directory: string | undefined, refresh: boolean): Promise<InstallInfo> => {
    const key = directory ?? "";
    const hit = installCache.get(key);
    if (!refresh && hit && now() - hit.at < INSTALL_CACHE_MS) return hit.info;
    const info = detectInstall(directory);
    if (installCache.size >= 64) installCache.clear();
    installCache.set(key, { at: now(), info });
    return info;
  };

  const buildStatus = (install: InstallInfo, registry: RegistryCache | undefined): PluginUpdateStatus => ({
    current,
    ...(registry?.latest ? { latest: registry.latest } : {}),
    updateAvailable: install.kind === "npm" && !restartRequired &&
      registry?.latest !== undefined && isNewerRelease(current, registry.latest),
    installKind: install.kind,
    ...(install.kind === "npm" && install.pinnedSpec ? { pinnedSpec: install.pinnedSpec } : {}),
    ...(restartRequired ? { restartRequired: true } : {}),
    ...(registry ? { checkedAt: new Date(registry.at).toISOString() } : {}),
  });

  const performUpdate = async (directory: string | undefined): Promise<UpdatePluginOutput> => {
    const install = await detectInstall(directory);
    if (install.kind === "source") {
      return {
        ok: false, status: "unsupported", current,
        message: "Guardian runs from a source checkout. Update it with your version control tool and rebuild.",
      };
    }
    if (install.pinnedSpec) {
      return {
        ok: false, status: "pinned", current,
        message: "Guardian is pinned in the OpenCode configuration. Change the pinned version to update.",
      };
    }
    if (restartRequired) {
      return {
        ok: true, status: "up_to_date", current, restartRequired: true,
        message: "Guardian was already updated. Restart OpenCode to load the new version.",
      };
    }
    const command = `opencode plugin update ${install.target}`;
    const registry = await checkRegistry(true);
    if (!registry?.ok || !registry.latest) {
      return {
        ok: false, status: "failed", current, command,
        message: "Could not confirm the latest version from the npm registry.",
      };
    }
    const versions = { current, latest: registry.latest };
    if (!isNewerRelease(current, registry.latest)) {
      return { ok: true, status: "up_to_date", ...versions, message: "Guardian is already up to date." };
    }

    const previousHost = hostPackageVersion(await queryHost(deps, directory)) ?? current;
    const workspaces = [deps.directory, directory].filter((value) => value !== undefined);
    const childEnv = sanitizedEnv(env);
    const cwd = workspaces.length && fs.existsSync(workspaces.at(-1)!) ? workspaces.at(-1) : undefined;
    const run = deps.runCli ?? executeCli;
    let cli: string | undefined;
    for (const candidate of cliCandidates(env, workspaces)) {
      const probe = await run(candidate, ["--version"], { cwd: os.tmpdir(), env: childEnv, timeoutMs: VERSION_TIMEOUT_MS });
      const major = /(?:^|[\sv])(\d+)\.\d+\.\d+/.exec(probe.stdout)?.[1];
      if (probe.code === 0 && major !== undefined && Number(major) >= 2) {
        cli = candidate;
        break;
      }
    }
    if (!cli) {
      return {
        ok: false, status: "failed", ...versions, command,
        message: "No OpenCode v2 or newer CLI was found. Run the command manually.",
      };
    }
    if (deps.signal?.aborted) {
      return { ok: false, status: "failed", ...versions, message: "The plugin is shutting down." };
    }
    // Not bound to the plugin signal: the update itself may reload the plugin and must not be killed midway.
    const result = await run(cli, ["plugin", "update", install.target], { cwd, env: childEnv, timeoutMs: UPDATE_TIMEOUT_MS });
    if (result.code !== 0) {
      return { ok: false, status: "failed", ...versions, command, message: describeCliFailure(result) };
    }
    installCache.clear();
    // A new version may be installed beside this one, so an unchanged manifest alone proves nothing.
    const manifest = readManifestVersion(deps.packageRoot);
    const host = hostPackageVersion(await queryHost(deps, directory));
    const manifestChanged = manifest !== undefined && manifest !== current;
    if (!manifestChanged && host !== undefined && host === previousHost && host !== registry.latest) {
      return {
        ok: false, status: "failed", ...versions, command,
        message: "The OpenCode CLI finished, but the installed version did not change. Run the command manually.",
      };
    }
    restartRequired = true;
    return {
      ok: true, status: "updated", ...versions, restartRequired: true,
      message: "Guardian was updated. Restart OpenCode to load the new version.",
    };
  };

  return {
    async getStatus(options = {}) {
      const refresh = options.refresh === true;
      const install = cachedInstall(options.directory ?? deps.directory, refresh);
      if (options.allowNetwork === false) return buildStatus(await install, cache);
      const registry = checkRegistry(refresh);
      if (options.background === true && !refresh) return buildStatus(await install, cache);
      return buildStatus(await install, await registry);
    },
    async applyUpdate(options) {
      if (options?.confirm !== true) {
        return { ok: false, status: "failed", current, message: "The update requires explicit confirmation." };
      }
      if (deps.signal?.aborted) {
        return { ok: false, status: "failed", current, message: "The plugin is shutting down." };
      }
      const shared = globalThis as Record<symbol, unknown>;
      if (shared[UPDATE_LOCK]) {
        return { ok: false, status: "in_progress", current, message: "A Guardian update is already in progress." };
      }
      shared[UPDATE_LOCK] = true;
      try {
        return await performUpdate(options.directory ?? deps.directory);
      } catch {
        return { ok: false, status: "failed", current, message: "The Guardian update failed unexpectedly." };
      } finally {
        delete shared[UPDATE_LOCK];
      }
    },
  };
}
