import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG } from "./engine.js";
import type { Severity } from "./types.js";

export interface GuardianConfigPatch {
  rules?: Record<string, Severity>;
  secretsEnabled?: boolean;
  preflightMode?: "disabled" | "critical" | "strict";
  remediationBudget?: number;
  telemetryLevel?: "violations" | "all" | "off";
  resetDefaults?: boolean;
}

export interface GuardianConfigUpdateResult {
  ok: boolean;
  changed: boolean;
  message: string;
}

const MAX_CONFIG_BYTES = 256 * 1024;
const PATCH_KEYS = new Set([
  "rules", "secretsEnabled", "preflightMode", "remediationBudget", "telemetryLevel", "resetDefaults",
]);
const FORBIDDEN_RULE_IDS = new Set(["__proto__", "constructor", "prototype"]);
const SEVERITIES: readonly unknown[] = ["error", "warn", "off"];
const PREFLIGHT_MODES: readonly unknown[] = ["disabled", "critical", "strict"];
const TELEMETRY_LEVELS: readonly unknown[] = ["violations", "all", "off"];

class ConfigUpdateError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function section(config: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = config[key];
  return isObject(value) ? { ...value } : {};
}

function validatePatch(patch: unknown, validRuleIds: ReadonlySet<string>): string | undefined {
  if (!isObject(patch)) return "Configuration update must be an object.";
  if (Object.keys(patch).some((key) => !PATCH_KEYS.has(key))) return "Unknown configuration field.";
  const { rules, secretsEnabled, preflightMode, remediationBudget, telemetryLevel, resetDefaults } = patch;
  if (rules !== undefined) {
    if (!isObject(rules)) return "rules must be an object.";
    for (const [id, severity] of Object.entries(rules)) {
      if (FORBIDDEN_RULE_IDS.has(id) || !validRuleIds.has(id)) return "Unknown rule ID.";
      if (!SEVERITIES.includes(severity)) return "Rule severity must be error, warn or off.";
    }
  }
  if (secretsEnabled !== undefined && typeof secretsEnabled !== "boolean") return "secretsEnabled must be a boolean.";
  if (preflightMode !== undefined && !PREFLIGHT_MODES.includes(preflightMode)) {
    return "preflightMode must be disabled, critical or strict.";
  }
  if (remediationBudget !== undefined &&
      (typeof remediationBudget !== "number" || !Number.isInteger(remediationBudget) ||
       remediationBudget < 0 || remediationBudget > 5)) {
    return "remediationBudget must be an integer from 0 to 5.";
  }
  if (telemetryLevel !== undefined && !TELEMETRY_LEVELS.includes(telemetryLevel)) {
    return "telemetryLevel must be violations, all or off.";
  }
  if (resetDefaults !== undefined && typeof resetDefaults !== "boolean") return "resetDefaults must be a boolean.";
  return undefined;
}

/** Returns undefined only when the file does not exist. */
function readConfigText(filePath: string): string | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!stat.isFile()) throw new ConfigUpdateError("Refused: the configuration file is a symlink or not a regular file.");
  if (stat.size > MAX_CONFIG_BYTES) throw new ConfigUpdateError("Refused: the configuration file is too large.");
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function parseConfig(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed)) {
    throw new ConfigUpdateError("Refused: the existing configuration is not a valid JSON object.");
  }
  return parsed;
}

function applyPatch(config: Record<string, unknown>, patch: GuardianConfigPatch): void {
  if (patch.resetDefaults) {
    delete config.rules;
    config.secrets = { ...section(config, "secrets"), enabled: true };
    const preflight: Record<string, unknown> = { ...section(config, "preflight"), enabled: false };
    delete preflight.mode;
    config.preflight = preflight;
    config.remediationBudget = DEFAULT_CONFIG.remediationBudget ?? 1;
    config.telemetry = { ...section(config, "telemetry"), enabled: true, level: "violations" };
  }

  if (patch.rules && Object.keys(patch.rules).length > 0) {
    const rules = section(config, "rules");
    for (const [id, severity] of Object.entries(patch.rules)) {
      const current = rules[id];
      const next = isObject(current) ? { ...current, severity } : severity;
      const redundant = severity === DEFAULT_CONFIG.rules?.[id] &&
        (!isObject(next) || Object.keys(next).length === 1);
      if (redundant) delete rules[id];
      else rules[id] = next;
    }
    if (Object.keys(rules).length > 0) config.rules = rules;
    else delete config.rules;
  }

  if (patch.secretsEnabled !== undefined) {
    config.secrets = { ...section(config, "secrets"), enabled: patch.secretsEnabled };
  }
  if (patch.preflightMode !== undefined) {
    const preflight: Record<string, unknown> = {
      ...section(config, "preflight"),
      enabled: patch.preflightMode !== "disabled",
    };
    if (patch.preflightMode === "disabled") delete preflight.mode;
    else preflight.mode = patch.preflightMode;
    config.preflight = preflight;
  }
  if (patch.remediationBudget !== undefined) config.remediationBudget = patch.remediationBudget;
  if (patch.telemetryLevel !== undefined) {
    config.telemetry = {
      ...section(config, "telemetry"),
      ...(patch.telemetryLevel === "off"
        ? { enabled: false }
        : { enabled: true, level: patch.telemetryLevel }),
    };
  }
}

function writeAtomically(filePath: string, content: string): void {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, filePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Resolves symlinks in the existing part of a path, so it can be checked before anything is created. */
function isInsideProjectConfig(directory: string): boolean {
  let current = directory;
  const missing: string[] = [];
  while (!fs.existsSync(current) && path.dirname(current) !== current) {
    missing.unshift(path.basename(current));
    current = path.dirname(current);
  }
  return path.join(fs.realpathSync(current), ...missing)
    .split(path.sep)
    .some((segment) => (process.platform === "win32" ? segment.toLowerCase() : segment) === ".opencode");
}

/** Merges a validated patch into the global Guardian configuration, preserving unrelated keys. */
export function applyGuardianConfigUpdate(
  globalConfigPath: string,
  patch: GuardianConfigPatch,
  validRuleIds: ReadonlySet<string>
): GuardianConfigUpdateResult {
  const invalid = validatePatch(patch, validRuleIds);
  if (invalid) return { ok: false, changed: false, message: invalid };

  try {
    const directory = path.dirname(path.resolve(globalConfigPath));
    const refused = { ok: false, changed: false, message: "Refused: project .opencode directories are never written." };
    if (isInsideProjectConfig(directory)) return refused;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (isInsideProjectConfig(directory)) return refused;
    const existing = readConfigText(globalConfigPath);
    // A new opencode-guardian.json shadows the legacy file, so carry its settings over.
    const source = existing ?? readConfigText(path.join(directory, "opencode-guard.json")) ?? "{}";
    const before = JSON.stringify(parseConfig(source));
    const config = parseConfig(source);
    applyPatch(config, patch);
    if (JSON.stringify(config) === before) {
      return { ok: true, changed: false, message: "Configuration is already up to date." };
    }
    const content = `${JSON.stringify(config, null, 2)}\n`;
    if (Buffer.byteLength(content) > MAX_CONFIG_BYTES) {
      return { ok: false, changed: false, message: "Refused: the configuration file would be too large." };
    }
    writeAtomically(globalConfigPath, content);
    return { ok: true, changed: true, message: "Configuration saved." };
  } catch (error) {
    return {
      ok: false,
      changed: false,
      message: error instanceof ConfigUpdateError ? error.message : "Could not write the global configuration.",
    };
  }
}
