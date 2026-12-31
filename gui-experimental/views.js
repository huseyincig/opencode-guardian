"use strict";

const ui = require("@opencode/ui");
const format = require("./format");

const VERSION = "0.20.0";
const { NONE } = format;

const CARD = Object.freeze({ fill: "surface-1", border: "border-weak", radius: 8, pad: 12, gap: 8 });
const HEADING = Object.freeze({ size: 13, weight: "semibold", color: "text-strong" });
const LABEL = Object.freeze({ size: 12, color: "text-weak" });
const HINT = Object.freeze({ size: 11, color: "text-weaker" });

/** @type {Record<string, "accent" | "warning" | "neutral">} */
const SEVERITY_VARIANT = { error: "accent", warn: "warning", off: "neutral" };

/** @type {Record<string, { variant: "subtle" | "neutral" | "accent" | "success" | "warning" | "danger", icon: BuiltinIconName }>} */
const KIND_STYLE = {
  "blocked": { variant: "danger", icon: "circle-ban-sign" },
  "preflight-blocked": { variant: "danger", icon: "circle-ban-sign" },
  "redacted": { variant: "accent", icon: "shield" },
  "secret-redacted": { variant: "accent", icon: "shield" },
  "warned": { variant: "warning", icon: "warning" },
  "post-warning": { variant: "warning", icon: "warning" },
  "post-remediation": { variant: "warning", icon: "warning" },
  "remediation-failed": { variant: "warning", icon: "warning" },
  "inspection-error": { variant: "warning", icon: "warning" },
  "remediation-verified": { variant: "success", icon: "check" },
  "stream-interrupt-verified": { variant: "success", icon: "check" },
  "runtime-started": { variant: "subtle", icon: "status" },
};

/** @param {number} [width] */
function layoutFor(width) {
  const w = typeof width === "number" && width > 0 ? width : 420;
  const compact = w < 380;
  return { width: w, compact, kpiColumns: w >= 560 ? 4 : 2, pad: compact ? 8 : 12 };
}

/** @param {any} T @param {unknown} then @param {number} now */
function ago(T, then, now) {
  const elapsed = format.age(then, now);
  return elapsed ? T("age." + elapsed.unit, { value: elapsed.value }) : NONE;
}

/** @param {any} T @param {string} group @param {string | null} value */
function named(T, group, value) {
  return value ? T(group + "." + value) : NONE;
}

/** @param {any} model @returns {UiNode | null} */
function updateControl(model) {
  const { T } = model;
  const update = model.snapshot && model.snapshot.pluginUpdate;
  if (!update || update.installKind !== "npm") return null;
  if (update.restartRequired) {
    return ui.badge({ key: "update-restart", text: T("update.reloadBadge"), help: T("update.reloadHelp"), variant: "success", icon: "check" });
  }
  if (!update.updateAvailable) return null;
  return ui.button({
    key: "update",
    text: T("update.button", { version: update.latest }),
    label: T("update.buttonLabel", { version: update.latest }),
    icon: "download",
    variant: "primary",
    size: "small",
    loading: model.updating,
    disabled: model.updating,
    onPress: model.actions.update,
  });
}

/** @param {any} model */
function header(model) {
  const { T, layout, snapshot } = model;
  const state = format.health(snapshot);
  const stale = Boolean(snapshot) && (model.failure !== null || format.isStale(model.receivedAt, model.now, model.running));

  /** @param {"refresh" | "reset"} id @param {BuiltinIconName} icon @param {UiHandler} onPress @param {boolean} busy @param {boolean} disabled */
  const action = (id, icon, onPress, busy, disabled) =>
    layout.compact
      ? ui.iconButton({ key: id, icon, label: T("action." + id), help: T("action." + id), size: "small", disabled: busy || disabled, onPress })
      : ui.button({ key: id, icon, text: T("action." + id), variant: "ghost", size: "small", loading: busy, disabled, onPress });

  return ui.row({ key: "header", gap: 8, align: "center", justify: "between", wrap: true }, [
    ui.row({ key: "lead", gap: 6, align: "center", wrap: true, shrink: true }, [
      ui.text("Guardian", { size: 15, weight: "semibold", color: "text-strong", role: "heading" }),
      ui.text("v" + ((snapshot && snapshot.version) || VERSION), HINT),
      updateControl(model),
    ]),
    ui.row({ key: "actions", gap: 4, align: "center", wrap: true }, [
      ui.badge({ key: "health", text: T(state.labelKey), variant: state.variant, icon: state.icon }),
      stale ? ui.badge({ key: "stale", text: T("state.stale"), variant: "warning", icon: "clock" }) : null,
      action("refresh", "refresh", model.actions.refresh, model.loading, false),
      action("reset", "reset", model.actions.reset, model.resetting, !snapshot),
    ]),
  ]);
}

/** @param {string} key @param {string} title @param {string} detail @param {BuiltinIconName} icon @param {Color} fill @param {Color} ink */
function banner(key, title, detail, icon, fill, ink) {
  return ui.row({ key, gap: 8, pad: 10, radius: 8, fill, role: "status", label: title }, [
    ui.icon(icon, { size: 16, color: ink }),
    ui.col({ gap: 2, grow: 1, shrink: true }, [
      ui.text(title, HEADING),
      detail ? ui.text(detail, LABEL, { wrap: true, selectable: true }) : null,
    ]),
  ]);
}

/** @param {any} model */
function statusStrip(model) {
  const { T, snapshot, failure } = model;
  if (failure) {
    const kind = failure.kind;
    return banner("status", T("status." + kind + ".title"),
      failure.detail || T("status." + kind + ".body"), "warning", "status-warning-bg", "status-warning");
  }
  if (snapshot) return null;
  if (model.loading) {
    return ui.row({ key: "status", gap: 8, pad: 12, align: "center", role: "status" }, [
      ui.loader(),
      ui.text(T("status.loading"), LABEL),
    ]);
  }
  return banner("status", T("status.idle.title"), T("status.idle.body"), "info", "surface-1", "icon-weak");
}

/** @param {any} model */
function interventionCard(model) {
  const { T, snapshot } = model;
  const intervention = snapshot.intervention;
  if (!intervention.active) return null;
  const error = intervention.variant === "error";
  const warning = intervention.variant === "warning";
  return ui.col({
    key: "intervention",
    gap: 8,
    pad: 12,
    radius: 8,
    fill: error ? "status-danger-bg" : warning ? "status-warning-bg" : "surface-1",
    border: error ? "status-danger" : warning ? "status-warning" : "border-base",
    role: "alert",
    label: intervention.title || T("intervention.title"),
  }, [
    ui.row({ gap: 8, align: "center" }, [
      ui.icon(intervention.variant === "info" ? "info" : "warning", {
        size: 16,
        color: error ? "status-danger" : warning ? "status-warning" : "status-info",
      }),
      ui.text(intervention.title || T("intervention.title"), HEADING, { grow: 1, shrink: true, wrap: true }),
      ui.button({
        key: "dismiss",
        text: T("action.dismiss"),
        variant: "outline",
        size: "small",
        loading: model.dismissing,
        onPress: model.actions.dismiss,
      }),
    ]),
    intervention.message ? ui.text(intervention.message, { size: 12, wrap: true, selectable: true }) : null,
  ]);
}

/** @param {string} key @param {string} label @param {UiNode | string} value */
function fact(key, label, value) {
  return ui.row({ key, gap: 8, align: "center", justify: "between", wrap: true }, [
    ui.text(label, LABEL),
    typeof value === "string" ? ui.text(value, { size: 12, shrink: true, wrap: true }) : value,
  ]);
}

/** @param {any} model */
function protectionCard(model) {
  const { T, snapshot } = model;
  const mismatch = format.preflightMismatch(snapshot);
  const mode = snapshot.protectionMode;
  const mesh = snapshot.mesh;

  /** @param {boolean | null} value @param {string} on @param {string} off */
  const flag = (value, on, off) => (value === null ? NONE : T(value ? on : off));

  const preflight = snapshot.preflightMode === "disabled"
    ? T("preflight.disabled")
    : named(T, "preflight", snapshot.preflightMode) + " · " + named(T, "preflightState", snapshot.preflightState);

  return ui.col(CARD, { key: "protection" }, [
    ui.row({ gap: 8, align: "center", justify: "between", wrap: true }, [
      ui.text(T("protection.title"), HEADING),
      ui.badge({
        key: "mode",
        text: named(T, "mode", mode),
        variant: mode === "disabled" ? "warning" : mode === "strict" ? "success" : mode ? "accent" : "subtle",
        icon: "shield",
      }),
    ]),
    snapshot.configValid === false
      ? banner("config", T("protection.configInvalid"), T("protection.configInvalidBody"), "warning", "status-danger-bg", "status-danger")
      : null,
    mismatch
      ? banner("mismatch", T("protection.mismatch"), T("protection.mismatchBody"), "circle-exclamation", "status-warning-bg", "status-warning")
      : null,
    fact("preflight", T("protection.preflight"), preflight),
    fact("secrets", T("protection.secrets"), ui.badge({
      text: flag(snapshot.secretsEnabled, "value.on", "value.off"),
      variant: snapshot.secretsEnabled ? "success" : snapshot.secretsEnabled === false ? "warning" : "subtle",
    })),
    fact("telemetry", T("protection.telemetry"), ui.badge({ text: named(T, "telemetry", snapshot.telemetryLevel), variant: "neutral" })),
    fact("budget", T("protection.budget"), snapshot.remediationBudget === null ? NONE : String(snapshot.remediationBudget)),
    fact("overrides", T("protection.overrides"), flag(snapshot.allowProjectOverrides, "value.allowed", "value.locked")),
    ui.divider(),
    fact("mesh", mesh && mesh.protocol && mesh.wireMajor !== null ? mesh.protocol + " v" + mesh.wireMajor : T("mesh.title"),
      mesh && mesh.peerCount !== null ? T("mesh.peers", { count: mesh.peerCount }) : NONE),
    mesh && mesh.peers.length
      ? ui.row({ key: "peers", gap: 4, wrap: true, w: "full", minW: 0 },
        mesh.peers.map((/** @type {string} */ name) => ui.badge({ key: name, text: name, variant: "subtle", mono: true })))
      : null,
    mesh
      ? fact("lease", T("mesh.lease"), mesh.blockingLease
        ? ui.badge({ text: mesh.blockingLease, variant: "warning", icon: "lock", mono: true })
        : T("mesh.noLease"))
      : null,
  ]);
}

/**
 * A thin proportional bar. Empty shares are left out.
 * @param {string} key @param {string} label @param {number} height
 * @param {[string, number | null, Color][]} shares
 */
function shareBar(key, label, height, shares) {
  return ui.row({ key, w: "full", h: height, radius: height / 2, clip: true, fill: "surface-4", role: "img", label },
    shares.map(([id, value, fill]) => (value ? ui.box({ key: id, grow: value, h: height, minW: 0, fill }) : null)));
}

/** @param {any} model */
function outcomeBar(model) {
  const { T, snapshot } = model;
  const { remediations, verified, failed, unverified } = snapshot.stats;
  if (!remediations || !(verified || failed || unverified)) return null;
  const n = format.compact;
  return shareBar("outcome-bar", T("kpi.outcomes", { verified: n(verified), failed: n(failed), unverified: n(unverified) }), 4, [
    ["verified", verified, "status-success"],
    ["failed", failed, "status-danger"],
    ["unverified", unverified, "surface-4"],
  ]);
}

/** @param {string} key @param {string} label @param {number | null} value @param {(string | null)[]} details @param {Color} ink @param {UiNode | null} [extra] */
function kpi(key, label, value, details, ink, extra) {
  return ui.col(CARD, { key, gap: 2, role: "group", label: label + ": " + (value === null ? NONE : value) }, [
    ui.text(label, LABEL),
    ui.text(format.compact(value), { size: 22, weight: "semibold", tabular: true, color: value ? ink : "text-strong" }),
    ...details.map((detail) => (detail ? ui.text(detail, HINT, { wrap: true }) : null)),
    extra,
  ]);
}

/** @param {any} model */
function kpis(model) {
  const { T, snapshot, layout, now } = model;
  const stats = snapshot.stats;
  const n = format.compact;
  return ui.col({ key: "kpis", gap: 4 }, [
    ui.box({ cols: layout.kpiColumns, gap: 8 }, [
      kpi("blocked", T("kpi.blocked"), stats.blocked,
        [T("kpi.redacted", { value: n(stats.redacted) })], "status-danger"),
      kpi("remediations", T("kpi.remediations"), stats.remediations,
        [T("kpi.outcomes", { verified: n(stats.verified), failed: n(stats.failed), unverified: n(stats.unverified) })], "text-strong",
        outcomeBar(model)),
      kpi("warnings", T("kpi.warnings"), stats.warnings,
        [T("kpi.streamStops", { value: n(stats.streamStops) })], "status-warning"),
      kpi("inspected", T("kpi.inspected"), stats.inspected, [
        stats.lastKind ? T("kpi.last", { kind: stats.lastKind, age: ago(T, stats.lastAt, now) }) : null,
        stats.errors ? T("kpi.errors", { value: n(stats.errors) }) : null,
      ], "text-strong"),
    ]),
    stats.truncated ? ui.text(T("kpi.truncated"), HINT, { wrap: true }) : null,
  ]);
}

/**
 * Rune's `ui.collapsible` hides its chevron while closed and can ignore header clicks, so this draws its own.
 * `trailing` is a sibling of the clickable header, so its press never toggles the card.
 * @param {{ key: string, title: string, icon: BuiltinIconName, count: number, open: boolean, onToggle: UiHandler, trailing?: UiNode }} spec
 * @param {UiNode[]} body
 */
function disclosureCard({ key, title, icon, count, open, onToggle, trailing }, body) {
  const badge = count ? String(count) : "";
  const head = ui.row({
      key: key + "-head",
      w: trailing ? undefined : "full",
      grow: trailing ? 1 : undefined,
      shrink: true,
      minW: 0,
      px: 10,
      py: 8,
      gap: 8,
      radius: 6,
      align: "center",
      justify: "between",
      role: "button",
      label: badge ? title + " (" + badge + ")" : title,
      focusable: true,
      cursor: "pointer",
      hover: "surface-hover",
      onPress: onToggle,
    }, [
      ui.row({ gap: 6, align: "center", grow: 1, shrink: true, minW: 0 }, [
        ui.icon(icon, { size: 14, color: "text-weak" }),
        ui.text(title, HEADING, { shrink: true, minW: 0, truncate: true }),
        badge ? ui.badge({ key: key + "-count", text: badge, variant: "subtle" }) : null,
      ]),
      ui.icon(open ? "chevron-down" : "chevron-right", { key: key + "-chevron", size: 14, color: "text-weak" }),
    ]);
  return ui.col({ key, fill: "surface-1", border: "border-weak", radius: 8, pad: 2, w: "full", minW: 0 }, [
    trailing ? ui.row({ key: key + "-bar", gap: 4, pr: 6, align: "center", w: "full", minW: 0 }, [head, trailing]) : head,
    open ? ui.divider() : null,
    open ? ui.col({ key: key + "-body", gap: 2, px: 6, pb: 8, w: "full", minW: 0 }, body) : null,
  ]);
}

/**
 * A compact single-choice button.
 * @param {string} key @param {string} text @param {boolean} active @param {UiHandler} onPress
 * @param {{ disabled?: boolean, variant?: "primary" | "neutral" }} [options]
 */
function choice(key, text, active, onPress, { disabled = false, variant = "primary" } = {}) {
  return ui.button({ key, text, size: "small", variant: active ? variant : "ghost", pressed: active, disabled, onPress });
}

/** @param {any} model @param {any} rule */
function ruleHelp(model, rule) {
  return format.BUILTIN_RULE_IDS.includes(rule.id) ? model.T("ruleDesc." + rule.id) : rule.id;
}

/** @param {any} model @param {any[]} rules */
function policyBreakdown(model, rules) {
  const { T } = model;
  const [block, warn, off] = format.SEVERITIES.map((level) => rules.filter((rule) => rule.severity === level).length);
  const legend = T("rules.legend", { block, warn, off });
  return ui.col({ key: "rules-breakdown", gap: 4, px: 4, py: 4, w: "full", minW: 0 }, [
    shareBar("rules-bar-shares", legend, 6, [
      ["block", block, "accent"],
      ["warn", warn, "status-warning"],
      ["off", off, "surface-4"],
    ]),
    ui.text(legend, HINT, { wrap: true }),
  ]);
}

/** @param {any} model @param {any} rule */
function ruleRow(model, rule) {
  const { T } = model;
  const help = ruleHelp(model, rule);
  return ui.row({ key: rule.id, gap: 6, py: 4, px: 4, align: "center", justify: "between", wrap: true, w: "full", minW: 0, help }, [
    ui.text(rule.id, { size: 12, mono: true, shrink: true, minW: 0, truncate: true, help }),
    ui.row({ key: "badges", gap: 4, align: "center", wrap: true }, [
      rule.isOverride ? ui.badge({ key: "override", text: T("rules.override"), variant: "subtle" }) : null,
      rule.recentHits
        ? ui.badge({ key: "hits", text: T("rules.hits", { value: format.compact(rule.recentHits) }), variant: "danger" })
        : null,
      ui.badge({
        key: "severity",
        text: named(T, "severity", rule.severity),
        variant: SEVERITY_VARIANT[rule.severity] || "subtle",
      }),
    ]),
  ]);
}

/** @param {any} model @param {any} rule the rule with any draft severity applied */
function ruleEditor(model, rule) {
  const { T } = model;
  const help = ruleHelp(model, rule);
  return ui.row({ key: rule.id, gap: 6, py: 4, px: 4, align: "center", justify: "between", wrap: true, w: "full", minW: 0, help }, [
    ui.text(rule.id, { size: 12, mono: true, shrink: true, minW: 0, truncate: true, help }),
    ui.row({ key: "policy", gap: 2, align: "center", wrap: true, role: "group", label: rule.id },
      format.SEVERITIES.map((level) => choice(
        "policy-" + rule.id + "-" + level,
        T("severity." + level),
        rule.severity === level,
        model.actions.setRule(rule.id, level),
        { disabled: model.configuring },
      ))),
  ]);
}

/** @param {any} model */
function rulesBody(model) {
  const { T, snapshot, actions } = model;
  const rules = snapshot.rules;
  if (!rules.length) return [ui.text(T("rules.empty"), LABEL, { pad: 8, wrap: true })];

  if (model.rulesEditing) {
    const draft = model.rulesDraft;
    const drafted = rules.map((/** @type {any} */ rule) => (draft[rule.id] ? { ...rule, severity: draft[rule.id] } : rule));
    const dirty = rules.some((/** @type {any} */ rule) => draft[rule.id] && draft[rule.id] !== rule.severity);
    return [
      ui.row({ key: "rules-actions", gap: 6, px: 4, py: 4, align: "center", wrap: true, w: "full", minW: 0 }, [
        ui.button({
          key: "rules-save", text: T("action.save"), variant: "primary", size: "small",
          loading: model.configuring, disabled: !dirty || model.configuring, onPress: actions.saveRules,
        }),
        ui.button({
          key: "rules-cancel", text: T("action.cancel"), variant: "ghost", size: "small",
          disabled: model.configuring, onPress: actions.cancelRules,
        }),
        ui.button({
          key: "rules-defaults", text: T("action.defaults"), help: T("rules.defaultsHelp"), variant: "outline", size: "small",
          disabled: model.configuring, onPress: actions.defaultRules,
        }),
      ]),
      policyBreakdown(model, drafted),
      ...drafted.map((/** @type {any} */ rule) => ruleEditor(model, rule)),
    ];
  }

  const filter = model.ruleFilter;
  const visible = rules.filter((/** @type {any} */ rule) =>
    filter === "custom" ? rule.isOverride : filter === "hits" ? rule.recentHits > 0 : true);
  return [
    policyBreakdown(model, rules),
    ui.row({ key: "rules-filters", gap: 4, px: 4, wrap: true, w: "full", minW: 0 },
      ["all", "custom", "hits"].map((id) =>
        choice("rules-filter-" + id, T("filter." + id), filter === id, actions.filterRules(id), { variant: "neutral" }))),
    ...(visible.length
      ? visible.map((/** @type {any} */ rule) => ruleRow(model, rule))
      : [ui.text(T("rules.noMatch"), LABEL, { key: "rules-none", pad: 8, wrap: true })]),
  ];
}

/** @param {any} model */
function rulesCard(model) {
  const { T, snapshot } = model;
  const open = Boolean(model.rulesOpen);
  const editing = Boolean(model.rulesEditing);
  return disclosureCard({
    key: "rules",
    title: T("rules.title"),
    icon: "checklist",
    count: snapshot.rules.length,
    open,
    onToggle: model.actions.toggleRules,
    trailing: snapshot.rules.length
      ? ui.iconButton({
        key: "rules-edit", icon: "pencil-line", label: T("rules.edit"), help: T("rules.edit"),
        size: "small", variant: "ghost", pressed: editing, disabled: editing && open, onPress: model.actions.editRules,
      })
      : undefined,
  }, open ? rulesBody(model) : []);
}

/** @param {any} model @param {any} event @param {number} index */
function activityRow(model, event, index) {
  const { T, now } = model;
  const style = KIND_STYLE[event.kind] || { variant: "neutral", icon: "info" };
  return ui.col({ key: "event-" + index, gap: 4, py: 6, px: 4, w: "full", minW: 0 }, [
    ui.row({ gap: 6, align: "center", justify: "between", wrap: true, w: "full", minW: 0 }, [
      ui.row({ key: "what", gap: 4, align: "center", wrap: true, shrink: true, minW: 0 }, [
        ui.badge({ key: "kind", text: event.kind, variant: style.variant, icon: style.icon }),
        event.count > 1 ? ui.badge({ key: "times", text: "×" + event.count, variant: "subtle" }) : null,
      ]),
      ui.row({ key: "when", gap: 8, align: "center" }, [
        event.tool ? ui.text(event.tool, HINT, { mono: true }) : null,
        ui.text(ago(T, event.at, now), HINT, { tabular: true, help: event.at || undefined }),
      ]),
    ]),
    event.rules.length
      ? ui.row({ gap: 4, wrap: true }, event.rules.map((/** @type {string} */ id) => ui.badge({ key: id, text: id, variant: "subtle", mono: true })))
      : null,
  ]);
}

/** @param {any} model */
function activityBody(model) {
  const { T, snapshot, actions } = model;
  const events = snapshot.recentActivity;
  if (!events.length) return [ui.text(T("activity.empty"), LABEL, { pad: 8, wrap: true })];
  const filter = model.activityFilter;
  const grouped = format.groupRecentActivity(events, filter);
  return [
    ui.row({ key: "activity-filters", gap: 4, px: 4, py: 4, wrap: true, w: "full", minW: 0 },
      ["all", "violations"].map((id) =>
        choice("activity-filter-" + id, T("filter." + id), filter === id, actions.filterActivity(id), { variant: "neutral" }))),
    ...(grouped.length
      ? grouped.map((event, index) => activityRow(model, event, index))
      : [ui.text(T("activity.noViolations"), LABEL, { key: "activity-none", pad: 8, wrap: true })]),
  ];
}

/** @param {any} model */
function activityCard(model) {
  const { T, snapshot } = model;
  const open = Boolean(model.activityOpen);
  return disclosureCard({
    key: "activity",
    title: T("activity.title"),
    icon: "clock",
    count: snapshot.recentActivity.length,
    open,
    onToggle: model.actions.toggleActivity,
  }, open ? activityBody(model) : []);
}

/**
 * @param {string} key @param {string} label @param {[string, string, any][]} options id, text, value
 * @param {any} current @param {(value: any) => UiHandler} select @param {boolean} disabled
 */
function presetRow(key, label, options, current, select, disabled) {
  return ui.row({ key, gap: 8, align: "center", justify: "between", wrap: true, w: "full", minW: 0 }, [
    ui.text(label, LABEL),
    ui.row({ key: "options", gap: 2, align: "center", wrap: true, role: "group", label },
      options.map(([id, text, value]) => choice(key + "-" + id, text, current === value, select(value), { disabled }))),
  ]);
}

/** @param {any} model */
function controlsCard(model) {
  const { T, snapshot, actions } = model;
  const busy = Boolean(model.configuring);
  return ui.col(CARD, { key: "controls", w: "full", minW: 0 }, [
    ui.text(T("controls.title"), HEADING),
    ui.text(T("controls.scope"), HINT, { key: "controls-scope", wrap: true }),
    model.hookRestartRequired || snapshot.restartRequired
      ? ui.row({ key: "hooks-restart", gap: 6, pad: 8, radius: 6, fill: "status-warning-bg", align: "center", role: "status", w: "full", minW: 0 }, [
        ui.icon("info", { size: 14, color: "status-warning" }),
        ui.text(T("controls.reloadHooks"), { size: 12, grow: 1, shrink: true, minW: 0, wrap: true }),
      ])
      : null,
    ui.row({ key: "controls-secrets", gap: 8, align: "center", justify: "between", w: "full", minW: 0 }, [
      ui.text(T("protection.secrets"), LABEL, { shrink: true, minW: 0, wrap: true }),
      ui.switch({
        key: "secrets-switch",
        label: T("protection.secrets"),
        checked: snapshot.secretsEnabled === true,
        disabled: busy || snapshot.secretsEnabled === null,
        onChange: actions.setSecrets,
      }),
    ]),
    presetRow("preflight-preset", T("protection.preflight"), [
      ["disabled", T("controls.disabled"), "disabled"],
      ["critical", T("preflight.critical"), "critical"],
      ["strict", T("preflight.strict"), "strict"],
    ], snapshot.preflightMode, actions.setPreflight, busy),
    presetRow("budget-preset", T("protection.budget"), [
      ["0", "0", 0],
      ["1", "1", 1],
      ["2", "2", 2],
    ], snapshot.remediationBudget, actions.setBudget, busy),
    presetRow("telemetry-preset", T("protection.telemetry"), [
      ["violations", T("filter.violations"), "violations"],
      ["all", T("filter.all"), "all"],
      ["off", T("value.off"), "off"],
    ], snapshot.telemetryLevel, actions.setTelemetry, busy),
    ui.row({ key: "controls-footer", justify: "end", w: "full" }, [
      ui.button({
        key: "controls-defaults", text: T("controls.defaults"), variant: "outline", size: "small",
        disabled: busy || !snapshot.hasCustomConfig, onPress: actions.resetDefaults,
      }),
    ]),
  ]);
}

/** @param {any} model */
function panel(model) {
  const { layout, snapshot } = model;
  return ui.col({ key: "guardian", w: "full", h: "full", scrollY: true, pad: layout.pad, gap: 10 }, [
    header(model),
    statusStrip(model),
    ...(snapshot
      ? [interventionCard(model), protectionCard(model), kpis(model), rulesCard(model), activityCard(model), controlsCard(model)]
      : []),
  ]);
}

/** @param {any} model */
function headerButton(model) {
  const { T, snapshot } = model;
  const intervening = Boolean(snapshot && snapshot.intervention.active);
  const blocked = snapshot ? snapshot.stats.blocked : null;
  const indicator = intervening ? "!" : blocked ? format.compact(blocked) : "";
  const label = intervening
    ? T("header.intervention")
    : blocked ? T("header.blocked", { value: blocked }) : T("header.open");

  if (model.narrow && !indicator) {
    return ui.iconButton({
      key: "guardian-header",
      icon: "shield",
      label,
      help: label,
      size: "small",
      pressed: model.open,
      onPress: model.actions.toggle,
    });
  }
  return ui.button({
    key: "guardian-header",
    icon: "shield",
    text: model.narrow ? indicator : indicator ? "Guardian · " + indicator : "Guardian",
    label,
    help: label,
    variant: intervening ? "outline" : "ghost",
    size: "small",
    pressed: model.open,
    onPress: model.actions.toggle,
  });
}

module.exports = { VERSION, layoutFor, panel, headerButton, updateControl };
