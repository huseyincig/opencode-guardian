"use strict";

const NONE = "—";
const FRESH_RUNNING_MS = 15_000;
const FRESH_IDLE_MS = 300_000;
const MAX_ACTIVITY = 12;
const MAX_RULES = 16;
const MAX_PEERS = 12;
const MAX_INTERVENTION_MS = 300_000;

const BUILTIN_RULE_IDS = [
  "discipline/no-evasion", "discipline/no-apology", "quality/no-shortcuts", "integrity/no-stubs",
  "integrity/no-unverified-claims", "integrity/no-silent-failure", "safety/no-truncation",
  "safety/destructive-operations", "testing/no-cheat", "security/no-secrets", "manifest/no-ghost-deps",
  "runtime/circuit-breaker", "task/instruction-fidelity",
];
const ACTIVITY_NOISE = ["runtime-started", "preflight-allowed", "post-inspected", "statistics-reset", "clean"];

const PROTECTION_MODES = ["disabled", "standard", "critical", "strict"];
const PREFLIGHT_MODES = ["disabled", "critical", "strict"];
const PREFLIGHT_STATES = ["active", "inactive", "unknown"];
const TELEMETRY_LEVELS = ["violations", "all", "off"];
const SEVERITIES = ["error", "warn", "off"];
const VARIANTS = ["error", "warning", "info"];
const COUNTERS = [
  "inspected", "blocked", "redacted", "warnings", "remediations", "verified",
  "failed", "unverified", "errors", "streamStops", "streamVerified", "streamIneffective",
];

const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

/**
 * Strips terminal escapes, control and bidi characters, collapses whitespace and bounds length.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
function sanitizeToastText(value, max = 300) {
  if (typeof value !== "string") return "";
  const text = value
    .slice(0, max * 4)
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(UNSAFE, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @param {number} max */
function str(value, max) {
  return sanitizeToastText(value, max) || null;
}

/** @param {unknown} value */
function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/** @param {unknown} value */
function bool(value) {
  return typeof value === "boolean" ? value : null;
}

/** @param {unknown} value @param {string[]} allowed */
function oneOf(value, allowed) {
  return typeof value === "string" && allowed.includes(value) ? value : null;
}

/** @param {unknown} value */
function compact(value) {
  const n = count(value);
  if (n === null) return NONE;
  if (n < 1000) return String(n);
  const [scaled, suffix] = n < 999_950 ? [n / 1000, "k"] : [n / 1_000_000, "M"];
  return scaled.toFixed(1).replace(/\.0$/, "") + suffix;
}

/**
 * The largest whole unit elapsed since `then`, for localized display.
 * @param {unknown} then epoch milliseconds or an ISO timestamp
 * @param {number} now
 * @returns {{ unit: "seconds" | "minutes" | "hours" | "days", value: number } | null}
 */
function age(then, now) {
  const at = typeof then === "string" ? Date.parse(then) : then;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || !Number.isFinite(now)) return null;
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return { unit: "seconds", value: seconds };
  if (seconds < 3600) return { unit: "minutes", value: Math.floor(seconds / 60) };
  if (seconds < 86_400) return { unit: "hours", value: Math.floor(seconds / 3600) };
  return { unit: "days", value: Math.floor(seconds / 86_400) };
}

/**
 * @param {number | null | undefined} receivedAt client clock, so remote server skew cannot matter
 * @param {number} now
 * @param {boolean} running
 */
function isStale(receivedAt, now, running) {
  if (!receivedAt) return false;
  return now - receivedAt > (running ? FRESH_RUNNING_MS : FRESH_IDLE_MS);
}

/** @param {unknown} raw */
function normalizePluginUpdate(raw) {
  if (!isRecord(raw)) return null;
  const installKind = oneOf(raw.installKind, ["npm", "source"]);
  const current = str(raw.current, 40);
  if (!installKind || !current) return null;
  const latest = str(raw.latest, 40);
  return {
    current,
    latest,
    installKind,
    updateAvailable: raw.updateAvailable === true && latest !== null,
    pinnedSpec: str(raw.pinnedSpec, 120),
    restartRequired: raw.restartRequired === true,
    checkedAt: str(raw.checkedAt, 40),
  };
}

/** @param {unknown} raw */
function normalizeSnapshot(raw) {
  if (!isRecord(raw)) return null;
  const intervention = isRecord(raw.intervention) ? raw.intervention : {};
  const stats = isRecord(raw.stats) ? raw.stats : {};
  const mesh = isRecord(raw.mesh) ? raw.mesh : null;

  /** @type {Record<string, number | null>} */
  const counters = {};
  for (const name of COUNTERS) counters[name] = count(stats[name]);

  const rules = [];
  for (const rule of Array.isArray(raw.rules) ? raw.rules : []) {
    if (rules.length >= MAX_RULES) break;
    if (!isRecord(rule)) continue;
    const id = str(rule.id, 80);
    if (!id) continue;
    rules.push({
      id,
      severity: oneOf(rule.severity, SEVERITIES),
      defaultSeverity: oneOf(rule.defaultSeverity, SEVERITIES) || "error",
      isOverride: rule.isOverride === true,
      recentHits: count(rule.recentHits),
    });
  }

  const recentActivity = [];
  for (const event of Array.isArray(raw.recentActivity) ? raw.recentActivity : []) {
    if (recentActivity.length >= MAX_ACTIVITY) break;
    if (!isRecord(event)) continue;
    const kind = str(event.kind, 60);
    if (!kind) continue;
    /** @type {string[]} */
    const ids = [];
    for (const id of Array.isArray(event.rules) ? event.rules.slice(0, 5) : []) {
      const clean = str(id, 80);
      if (clean) ids.push(clean);
    }
    recentActivity.push({ at: str(event.at, 40), kind, tool: str(event.tool, 40), rules: ids });
  }

  const hooks = isRecord(raw.hooksRegistered) ? raw.hooksRegistered : null;

  /** @type {string[]} */
  const peers = [];
  for (const peer of mesh && Array.isArray(mesh.peers) ? mesh.peers : []) {
    if (peers.length >= MAX_PEERS) break;
    const name = str(peer, 60);
    if (name && !peers.includes(name)) peers.push(name);
  }

  const snapshot = {
    hasCustomConfig: raw.hasCustomConfig === true,
    restartReported: typeof raw.restartRequired === "boolean",
    // Older servers do not report hooks, so their absence must not ask for a reload.
    hooksReported: hooks !== null,
    hooksRegistered: {
      preflight: hooks !== null && hooks.preflight === true,
      secrets: hooks === null || hooks.secrets !== false,
    },
    version: str(raw.version, 40),
    now: count(raw.now),
    sessionID: str(raw.sessionID, 256),
    configValid: bool(raw.configValid),
    enabled: bool(raw.enabled),
    protectionMode: oneOf(raw.protectionMode, PROTECTION_MODES),
    preflightMode: oneOf(raw.preflightMode, PREFLIGHT_MODES),
    preflightState: oneOf(raw.preflightState, PREFLIGHT_STATES),
    secretsEnabled: bool(raw.secretsEnabled),
    telemetryLevel: oneOf(raw.telemetryLevel, TELEMETRY_LEVELS),
    remediationBudget: count(raw.remediationBudget),
    allowProjectOverrides: bool(raw.allowProjectOverrides),
    intervention: {
      active: intervention.active === true,
      title: sanitizeToastText(intervention.title, 120),
      message: sanitizeToastText(intervention.message, 600),
      variant: oneOf(intervention.variant, VARIANTS) || "info",
      duration: Math.min(MAX_INTERVENTION_MS, count(intervention.duration) || 0),
    },
    stats: {
      ...counters,
      lastKind: str(stats.lastKind, 60),
      lastAt: str(stats.lastAt, 40),
      truncated: stats.truncated === true,
    },
    rules,
    recentActivity,
    mesh: mesh
      ? {
          protocol: str(mesh.protocol, 24),
          wireMajor: count(mesh.wireMajor),
          revision: str(mesh.revision, 24),
          peerCount: count(mesh.peerCount),
          peers,
          blockingLease: str(mesh.blockingLease, 80),
        }
      : null,
    pluginUpdate: normalizePluginUpdate(raw.pluginUpdate),
  };
  return {
    ...snapshot,
    restartRequired: snapshot.restartReported ? raw.restartRequired === true : hooksMissing(snapshot),
  };
}

/** @param {any} snapshot */
function hooksMissing(snapshot) {
  if (!snapshot || !snapshot.hooksReported || snapshot.enabled === false) return false;
  return Boolean(
    (snapshot.preflightMode && snapshot.preflightMode !== "disabled" && !snapshot.hooksRegistered.preflight) ||
    (snapshot.secretsEnabled && !snapshot.hooksRegistered.secrets)
  );
}

/**
 * Collapses runs of bare `runtime-started` events, keeping the newest timestamp.
 * @param {{ at: string | null, kind: string, tool: string | null, rules: string[] }[]} events
 * @param {"all" | "violations"} [filter]
 */
function groupRecentActivity(events, filter = "all") {
  /** @type {{ at: string | null, kind: string, tool: string | null, rules: string[], count: number }[]} */
  const out = [];
  /** @param {{ kind: string, tool: string | null, rules: string[] }} event */
  const bareStart = (event) => event.kind === "runtime-started" && !event.tool && !event.rules.length;
  for (const event of events) {
    if (filter === "violations" && ACTIVITY_NOISE.includes(event.kind) &&
        (event.kind === "runtime-started" || !event.rules.length)) continue;
    const last = out[out.length - 1];
    if (last && bareStart(last) && bareStart(event)) {
      last.count++;
      if (Date.parse(event.at || "") > (Date.parse(last.at || "") || 0)) last.at = event.at;
    } else out.push({ ...event, count: 1 });
  }
  return out;
}

/** @param {any} snapshot */
function preflightMismatch(snapshot) {
  // Without telemetry the server cannot observe preflight, so "unknown" is expected.
  if (snapshot && snapshot.preflightState === "unknown" && snapshot.telemetryLevel === "off") return false;
  return Boolean(
    snapshot && snapshot.enabled !== false && snapshot.preflightMode &&
    snapshot.preflightMode !== "disabled" && snapshot.preflightState !== "active"
  );
}

/** @type {Record<string, { variant: "subtle" | "neutral" | "success" | "warning" | "danger", icon: BuiltinIconName }>} */
const HEALTH = {
  idle: { variant: "subtle", icon: "status" },
  disabled: { variant: "neutral", icon: "circle-ban-sign" },
  protected: { variant: "success", icon: "shield" },
  caution: { variant: "warning", icon: "circle-exclamation" },
  alert: { variant: "danger", icon: "warning" },
};

/** @param {any} snapshot */
function healthState(snapshot) {
  if (!snapshot) return "idle";
  if (snapshot.configValid === false) return "alert";
  if (snapshot.enabled === false || snapshot.protectionMode === "disabled") return "disabled";
  const intervention = snapshot.intervention;
  if (intervention && intervention.active && intervention.variant === "error") return "alert";
  if ((intervention && intervention.active && intervention.variant === "warning") ||
      preflightMismatch(snapshot) || snapshot.secretsEnabled === false) return "caution";
  return snapshot.enabled === true && snapshot.protectionMode ? "protected" : "idle";
}

/** @param {any} snapshot */
function health(snapshot) {
  const state = healthState(snapshot);
  return { state, labelKey: "health." + state, ...HEALTH[state] };
}

module.exports = {
  NONE,
  BUILTIN_RULE_IDS,
  SEVERITIES,
  hooksMissing,
  groupRecentActivity,
  FRESH_RUNNING_MS,
  FRESH_IDLE_MS,
  compact,
  age,
  isStale,
  sanitizeToastText,
  normalizePluginUpdate,
  normalizeSnapshot,
  preflightMismatch,
  health,
};
