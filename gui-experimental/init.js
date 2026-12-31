"use strict";

const plugin = require("@opencode/plugin");
const format = require("./format");
const views = require("./views");

const RPC = "opencode-guardian.intervention";
const PANEL = "guardian";
const MAX_SESSIONS = 32;
const EVENT_THROTTLE_SECONDS = 1;
const FRESHNESS_TICK_SECONDS = 5;
const UPDATE_TIMEOUT_SECONDS = 180;
const RPC_MISSING_TYPES = ["rpc.unavailable", "rpc.method_not_found"];
const RPC_MISSING_TEXT = /\brpc\.(?:unavailable|method_not_found)\b|\brpc(?: method)?(?: is)? (?:not found|unavailable|not registered)\b/i;

/**
 * OpenCode reports a missing RPC as HTTP 400 `RpcError`; 404 is normally an unknown location.
 * @param {ServerResponse} response
 */
function isUnregistered(response) {
  if (response.status !== 400 && response.status !== 404) return false;
  const body = response.json || {};
  if (body._tag === "LocationNotFoundError") return false;
  if (typeof body.type === "string") return RPC_MISSING_TYPES.includes(body.type);
  return RPC_MISSING_TEXT.test([body.message, response.error, response.text].join(" "));
}

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions");
  const Server = ctx.GetService("Server");
  const Layout = ctx.GetService("Layout");
  const Toast = ctx.GetService("Toast");
  const I18n = ctx.GetService("I18n");
  /** @type {DialogService | null} */
  let Dialog = null;
  try {
    Dialog = ctx.GetService("Dialog");
  } catch {
    Dialog = null;
  }

  /** @param {string} key @param {Record<string, any>} [args] */
  const T = (key, args) => I18n.T(key, args);
  const changed = ctx.CreateSignal();
  const redraw = () => changed.Fire();

  /** @type {Map<string, any>} */
  const entries = new Map();
  /** Version each server ran before an update it has not loaded yet. @type {Map<string, string>} */
  const pendingRestart = new Map();
  /** @type {TaskHandle | null} */
  let freshness = null;
  let disposed = false;

  const blank = () => ({
    snapshot: null,
    receivedAt: 0,
    attemptedAt: 0,
    failure: null,
    loading: false,
    queued: false,
    queuedRefresh: false,
    dismissing: false,
    resetting: false,
    updating: false,
    rulesOpen: false,
    activityOpen: true,
    rulesEditing: false,
    /** @type {Record<string, string>} */ rulesDraft: {},
    ruleFilter: "all",
    activityFilter: "all",
    configuring: false,
    hookRestartRequired: false,
    /** Bumped around writes so a snapshot read before them cannot overwrite the result. */
    generation: 0,
    /** @type {TaskHandle | null} */ fetch: null,
    /** @type {TaskHandle | null} */ throttle: null,
    expiresAt: 0,
    /** @type {TaskHandle | null} */ expiry: null,
  });
  const EMPTY = Object.freeze(blank());

  /** @param {any} session */
  const keyOf = (session) => session.serverId + "\u0000" + session.id;

  /** @param {any} entry */
  const disarmExpiry = (entry) => {
    if (entry.expiry) entry.expiry.cancel();
    entry.expiry = null;
  };

  /** @param {any} entry */
  const deactivateIntervention = (entry) => {
    disarmExpiry(entry);
    entry.expiresAt = 0;
    const snapshot = entry.snapshot;
    if (snapshot && snapshot.intervention.active) {
      entry.snapshot = { ...snapshot, intervention: { ...snapshot.intervention, active: false } };
      redraw();
    }
  };

  /** Only the routed session holds a timer. @param {any} session @param {any} entry */
  const armExpiry = (session, entry) => {
    disarmExpiry(entry);
    const routed = Sessions.Routed();
    if (disposed || !entry.expiresAt || !routed || keyOf(routed) !== keyOf(session)) return;
    const left = entry.expiresAt - Date.now();
    if (left <= 0) {
      deactivateIntervention(entry);
      return;
    }
    entry.expiry = task.delay(left / 1000, () => {
      entry.expiry = null;
      deactivateIntervention(entry);
    });
  };

  /** @param {any} entry */
  const release = (entry) => {
    disarmExpiry(entry);
    if (entry.fetch) entry.fetch.cancel();
    if (entry.throttle) entry.throttle.cancel();
    entry.fetch = null;
    entry.throttle = null;
  };

  /** @param {any} session */
  const entryFor = (session) => {
    const key = keyOf(session);
    let entry = entries.get(key);
    if (entry) entries.delete(key);
    else entry = blank();
    entries.set(key, entry);
    while (entries.size > MAX_SESSIONS) {
      const [oldest, evicted] = entries.entries().next().value || [];
      if (oldest === undefined) break;
      release(evicted);
      entries.delete(oldest);
    }
    return entry;
  };

  /** @param {string} sid @param {{ directory?: string, server?: string }} [hint] */
  const sessionFor = (sid, hint = {}) => {
    const routed = Sessions.Routed();
    if (routed && routed.id === sid && (!hint.server || hint.server === routed.serverId)) return routed;
    const known = Sessions.Get(sid, hint.server);
    if (known) return known;
    return {
      id: sid,
      serverId: hint.server || (routed && routed.serverId) || "local",
      directory: hint.directory || "",
      busy: false,
    };
  };

  /** @param {any} session */
  const isVisible = (session) => {
    const routed = Sessions.Routed();
    return Boolean(
      !disposed && session && routed && routed.id === session.id && routed.serverId === session.serverId &&
      Layout.PanelState(PANEL, session.id) === "visible"
    );
  };

  /** @param {any} session @param {Record<string, any>} input */
  const scoped = (session, input) =>
    session.directory ? { ...input, directory: session.directory } : input;

  /** @param {any} session @param {string} method @param {Record<string, any>} input @param {number} [timeout] */
  const call = async (session, method, input, timeout = 30) => {
    const response = await Server.RpcAsync(RPC, method, input, {
      server: session.serverId,
      directory: session.directory || undefined,
      timeout,
    });
    if (!response || !response.ok) {
      // A missing RPC keeps the localized install guidance instead of the server's text.
      if (response && isUnregistered(response)) throw { kind: "rpcUnavailable", detail: "" };
      throw {
        kind: "rpcError",
        detail: format.sanitizeToastText(response && (response.error || (response.json && response.json.message))),
      };
    }
    const body = response.json;
    return body && typeof body === "object" && "output" in body ? body.output : body;
  };

  /** @param {any} error */
  const failureOf = (error) => ({
    kind: error && error.kind === "rpcUnavailable" ? "rpcUnavailable" : "rpcError",
    detail: format.sanitizeToastText(error && (error.detail || error.message)),
  });

  const armFreshness = () => {
    if (freshness || !isVisible(Sessions.Routed())) return;
    freshness = task.delay(FRESHNESS_TICK_SECONDS, () => {
      freshness = null;
      const session = Sessions.Routed();
      if (!session || !isVisible(session)) return;
      const entry = entries.get(keyOf(session)) || EMPTY;
      const now = Date.now();
      // Measured from the last attempt, so a failing server is not retried every tick.
      if (!entry.attemptedAt || format.isStale(entry.attemptedAt, now, session.busy)) {
        fetchSnapshot(session, false);
      }
      redraw();
      armFreshness();
    });
  };

  /** @param {any} session @param {any} entry @param {any} snapshot */
  const applySnapshot = (session, entry, snapshot) => {
    const preUpdateVersion = pendingRestart.get(session.serverId);
    const update = snapshot.pluginUpdate;
    if (preUpdateVersion && update) {
      if (update.current !== preUpdateVersion) pendingRestart.delete(session.serverId);
      else snapshot.pluginUpdate = { ...update, restartRequired: true };
    }
    entry.snapshot = snapshot;
    entry.receivedAt = Date.now();
    entry.failure = null;
    if (snapshot.restartReported) entry.hookRestartRequired = snapshot.restartRequired;
    const { active, duration } = snapshot.intervention;
    entry.expiresAt = active && duration > 0 ? entry.receivedAt + duration : 0;
    armExpiry(session, entry);
  };

  /** @param {any} session @param {boolean} refresh */
  const fetchSnapshot = (session, refresh) => {
    if (disposed) return;
    const entry = entryFor(session);
    if (entry.loading) {
      entry.queued = true;
      entry.queuedRefresh = entry.queuedRefresh || refresh;
      return;
    }
    entry.loading = true;
    entry.attemptedAt = Date.now();
    redraw();
    const generation = entry.generation;
    entry.fetch = task.spawn(async () => {
      try {
        const output = await call(session, "snapshot", scoped(session, { sessionID: session.id, refresh }));
        if (disposed || entries.get(keyOf(session)) !== entry) return;
        const snapshot = output && output.ok ? format.normalizeSnapshot(output.snapshot) : null;
        if (generation !== entry.generation) {
          // Read before a settings write finished.
        } else if (!snapshot) {
          entry.failure = { kind: "notLoaded", detail: "" };
        } else {
          applySnapshot(session, entry, snapshot);
        }
      } catch (error) {
        if (disposed || entries.get(keyOf(session)) !== entry) return;
        if (generation === entry.generation) entry.failure = failureOf(error);
      }
      entry.loading = false;
      redraw();
      if (entry.queued) {
        const forced = entry.queuedRefresh;
        entry.queued = false;
        entry.queuedRefresh = false;
        if (forced) fetchSnapshot(session, true);
        else schedule(session);
      }
    });
  };

  /** @param {any} session */
  const schedule = (session) => {
    if (!session || !isVisible(session)) return;
    armFreshness();
    const entry = entryFor(session);
    if (entry.throttle) return;
    entry.throttle = task.delay(EVENT_THROTTLE_SECONDS, () => {
      entry.throttle = null;
      if (isVisible(session)) fetchSnapshot(session, false);
    });
  };

  /** @param {any} session */
  const loadIfVisible = (session) => {
    task.defer(() => {
      if (!isVisible(session)) return;
      // A load already in flight answers this one too.
      if (!entryFor(session).loading) fetchSnapshot(session, false);
      armFreshness();
    });
  };

  /** @param {string} sid */
  const refresh = (sid) => fetchSnapshot(sessionFor(sid), true);

  /** @param {string} sid */
  const dismissIntervention = async (sid) => {
    const session = sessionFor(sid);
    const entry = entryFor(session);
    if (entry.dismissing) return;
    entry.dismissing = true;
    redraw();
    try {
      const output = await call(session, "clear", scoped(session, { sessionID: sid }));
      if (disposed) return;
      if (output && output.cleared === true) deactivateIntervention(entry);
      else Toast.Error(T("intervention.dismissFailed"));
      fetchSnapshot(session, false);
    } catch (error) {
      if (disposed) return;
      Toast.Error(T("intervention.dismissFailed"), failureOf(error).detail || undefined);
    }
    entry.dismissing = false;
    redraw();
  };

  /** @param {DialogConfirmSpec} spec @returns {Promise<boolean>} */
  const confirm = async (spec) => {
    if (!Dialog || typeof Dialog.ConfirmAsync !== "function") {
      Toast.Error(spec.title, T("confirm.unavailable"));
      return false;
    }
    return (await Dialog.ConfirmAsync(spec)) === true;
  };

  /** @param {string} sid */
  const resetStats = async (sid) => {
    const session = sessionFor(sid);
    const entry = entryFor(session);
    if (entry.resetting) return;
    entry.resetting = true;
    redraw();
    try {
      const accepted = await confirm({
        title: T("reset.title"),
        body: T("reset.body"),
        confirmLabel: T("reset.confirm"),
        cancelLabel: T("action.cancel"),
        destructive: true,
      });
      if (accepted && !disposed) {
        const output = await call(session, "reset", scoped(session, {}));
        if (disposed) return;
        const title = format.sanitizeToastText(output && output.title, 120);
        const message = format.sanitizeToastText(output && output.message);
        if (output && output.ok) Toast.Success(title || T("reset.done"), message || undefined);
        else Toast.Error(title || T("reset.failed"), message || undefined);
        fetchSnapshot(session, false);
      }
    } catch (error) {
      if (disposed) return;
      Toast.Error(T("reset.failed"), failureOf(error).detail || undefined);
    }
    entry.resetting = false;
    redraw();
  };

  /** @type {Record<string, string>} */
  const SETTING_LABELS = {
    secretsEnabled: "protection.secrets",
    preflightMode: "protection.preflight",
    remediationBudget: "protection.budget",
    telemetryLevel: "protection.telemetry",
  };

  /** Names of the settings a project or plugin layer still overrides. @param {unknown} raw */
  const overriddenFields = (raw) =>
    (Array.isArray(raw) ? raw : [])
      .map((field) => format.sanitizeToastText(field, 80))
      .filter(Boolean)
      .map((field) => (Object.hasOwn(SETTING_LABELS, field) ? T(SETTING_LABELS[field]) : field))
      .join(", ");

  /**
   * @param {string} sid @param {Record<string, any>} patch
   * @param {DialogConfirmSpec} [confirmation]
   * @returns {Promise<boolean>} whether the server saved the change
   */
  const configure = async (sid, patch, confirmation) => {
    const session = sessionFor(sid);
    const entry = entryFor(session);
    if (entry.configuring) return false;
    entry.configuring = true;
    redraw();
    let saved = false;
    try {
      if (!confirmation || (await confirm(confirmation) && !disposed)) {
        entry.generation++;
        const output = await call(session, "configure", scoped(session, { sessionID: sid, ...patch }));
        if (disposed) return false;
        entry.generation++;
        if (output && output.ok) {
          saved = true;
          const snapshot = format.normalizeSnapshot(output.snapshot);
          if (snapshot) applySnapshot(session, entry, snapshot);
          else fetchSnapshot(session, false);
          entry.hookRestartRequired = output.restartRequired === true || Boolean(snapshot && snapshot.restartRequired);
          const reload = entry.hookRestartRequired ? T("controls.reloadHooks") : "";
          const fields = overriddenFields(output.overridden);
          if (fields) {
            const body = format.sanitizeToastText(T("configure.overriddenBody", { fields }));
            Toast.Info(T("configure.overridden"), [body, reload].filter(Boolean).join(" · "));
          } else {
            Toast.Success(T("configure.saved"), reload || undefined);
          }
        } else {
          Toast.Error(T("configure.failed"), format.sanitizeToastText(output && output.message) || undefined);
        }
      }
    } catch (error) {
      if (disposed) return false;
      const failure = failureOf(error);
      Toast.Error(T("configure.failed"), failure.kind === "rpcUnavailable" ? T("configure.unsupported") : failure.detail || undefined);
    }
    entry.configuring = false;
    redraw();
    return saved;
  };

  /** @param {string} sid @param {(entry: any) => void} change */
  const edit = (sid, change) => {
    change(entryFor(sessionFor(sid)));
    redraw();
  };

  const closeEditor = (/** @type {any} */ entry) => {
    entry.rulesEditing = false;
    entry.rulesDraft = {};
  };

  /** @param {string} sid */
  const saveRules = async (sid) => {
    const entry = entryFor(sessionFor(sid));
    /** @type {Record<string, string>} */
    const rules = {};
    for (const rule of entry.snapshot ? entry.snapshot.rules : []) {
      const next = entry.rulesDraft[rule.id];
      if (next && next !== rule.severity) rules[rule.id] = next;
    }
    if (Object.keys(rules).length && await configure(sid, { rules })) edit(sid, closeEditor);
  };

  /** @param {string} sid @param {boolean} enabled */
  const setSecrets = (sid, enabled) => configure(sid, { secretsEnabled: enabled }, enabled ? undefined : {
    title: T("secrets.disableTitle"),
    body: T("secrets.disableBody"),
    confirmLabel: T("secrets.disableConfirm"),
    cancelLabel: T("action.cancel"),
    destructive: true,
  });

  /** @param {string} sid @param {string} mode */
  const setPreflight = (sid, mode) => {
    const snapshot = entryFor(sessionFor(sid)).snapshot;
    if (!snapshot || snapshot.preflightMode === mode) return;
    return configure(sid, { preflightMode: mode }, mode !== "disabled" ? undefined : {
      title: T("preflightOff.title"),
      body: T("preflightOff.body"),
      confirmLabel: T("preflightOff.confirm"),
      cancelLabel: T("action.cancel"),
      destructive: true,
    });
  };

  /** @param {string} sid */
  const resetDefaults = async (sid) => {
    const snapshot = entryFor(sessionFor(sid)).snapshot;
    const saved = await configure(sid, { resetDefaults: true }, {
      title: T("defaults.title"),
      body: T(snapshot && snapshot.preflightMode !== "disabled" ? "defaults.bodyPreflight" : "defaults.body"),
      confirmLabel: T("controls.defaults"),
      cancelLabel: T("action.cancel"),
      destructive: true,
    });
    if (saved) edit(sid, closeEditor);
  };

  /** @param {any} entry @param {Record<string, any>} patch */
  const patchUpdate = (entry, patch) => {
    const snapshot = entry.snapshot;
    if (snapshot && snapshot.pluginUpdate) {
      entry.snapshot = { ...snapshot, pluginUpdate: { ...snapshot.pluginUpdate, ...patch } };
    }
  };

  /** @param {string} sid */
  const updatePlugin = async (sid) => {
    const session = sessionFor(sid);
    const entry = entryFor(session);
    const update = entry.snapshot && entry.snapshot.pluginUpdate;
    if (entry.updating || !update || update.installKind !== "npm" || !update.updateAvailable || update.restartRequired) return;
    if (update.pinnedSpec) {
      Toast.Info(T("update.pinnedTitle"), T("update.pinned", { spec: update.pinnedSpec }));
      return;
    }
    entry.updating = true;
    redraw();
    try {
      const accepted = await confirm({
        title: T("update.title"),
        body: T("update.body", { current: update.current, latest: update.latest }),
        confirmLabel: T("update.confirm"),
        cancelLabel: T("action.cancel"),
      });
      if (accepted && !disposed) {
        const output = await call(session, "update", scoped(session, { confirm: true }), UPDATE_TIMEOUT_SECONDS);
        if (disposed) return;
        const status = output && output.status;
        const message = format.sanitizeToastText(output && output.message);
        const command = format.sanitizeToastText(output && output.command, 160);
        if (status === "in_progress") {
          Toast.Info(T("update.inProgress"), message || undefined);
        } else if (output && output.ok && status === "up_to_date") {
          patchUpdate(entry, { updateAvailable: false });
          Toast.Info(T("update.upToDate"), message || undefined);
        } else if (output && output.ok && status === "updated") {
          const installed = format.sanitizeToastText(output.latest, 40) || update.latest || "";
          pendingRestart.set(session.serverId, format.sanitizeToastText(output.current, 40) || update.current);
          patchUpdate(entry, { updateAvailable: false, restartRequired: true });
          Toast.Success(T("update.done"), T("update.doneBody", { version: installed }));
        } else if (status === "pinned") {
          Toast.Info(T("update.pinnedTitle"), [message, command].filter(Boolean).join(" · ") || undefined);
        } else {
          Toast.Error(T("update.failed"), [message, command].filter(Boolean).join(" · ") || undefined);
        }
      }
    } catch (error) {
      if (disposed) return;
      Toast.Error(T("update.failed"), failureOf(error).detail || undefined);
    }
    entry.updating = false;
    redraw();
  };

  /** @param {string} [sid] */
  const togglePanel = (sid) => {
    const routed = Sessions.Routed();
    const session = sid ? sessionFor(sid) : routed;
    if (!session) return;
    Layout.TogglePanel(PANEL, { sessionId: session.id });
    redraw();
    loadIfVisible(session);
  };

  /** @param {string} sid @param {"rulesOpen" | "activityOpen"} field @param {UiEvent} event */
  const toggleSection = (sid, field, event) => {
    const entry = entryFor(sessionFor(sid));
    entry[field] = event && typeof event.open === "boolean" ? event.open : !entry[field];
    redraw();
  };

  /** @param {PanelProps} props */
  const retry = (props) => loadIfVisible(sessionFor(props.sessionId, { directory: props.directory }));

  ctx.AddPanel({
    id: PANEL,
    title: T("panel.title"),
    tabTitle: () => T("panel.title"),
    description: T("panel.description"),
    icon: "shield",
    width: 420,
    order: 37,
    mobile: { title: T("panel.title"), order: 46, kind: "drawer", icon: "shield" },
    onFocus: retry,
    render: (view, props) => {
      const sid = props.sessionId;
      const session = sessionFor(sid, { directory: props.directory });
      const entry = entries.get(keyOf(session)) || EMPTY;
      const now = Date.now();
      const version = [
        changed.Version(), keyOf(session), I18n.Locale().id, props.width, session.busy,
        Math.floor(now / (FRESHNESS_TICK_SECONDS * 1000)),
      ].join("|");
      return view.Memo("guardian-panel", version, () => views.panel({
        T,
        now,
        running: Boolean(session.busy),
        layout: views.layoutFor(props.width),
        snapshot: entry.snapshot,
        receivedAt: entry.receivedAt,
        failure: entry.failure,
        loading: entry.loading,
        dismissing: entry.dismissing,
        resetting: entry.resetting,
        updating: entry.updating,
        rulesOpen: entry.rulesOpen,
        activityOpen: entry.activityOpen,
        rulesEditing: entry.rulesEditing,
        rulesDraft: entry.rulesDraft,
        ruleFilter: entry.ruleFilter,
        activityFilter: entry.activityFilter,
        configuring: entry.configuring,
        hookRestartRequired: entry.hookRestartRequired,
        actions: {
          editRules: view.Handler(() => edit(sid, (target) => {
            target.rulesOpen = true;
            target.rulesEditing = true;
          })),
          cancelRules: view.Handler(() => edit(sid, closeEditor)),
          defaultRules: view.Handler(() => edit(sid, (target) => {
            target.rulesDraft = Object.fromEntries(
              (target.snapshot ? target.snapshot.rules : []).map((/** @type {any} */ rule) => [rule.id, rule.defaultSeverity]),
            );
          })),
          setRule: (/** @type {string} */ id, /** @type {string} */ level) => view.Handler(() => edit(sid, (target) => {
            target.rulesDraft = { ...target.rulesDraft, [id]: level };
          })),
          saveRules: view.Handler(() => saveRules(sid)),
          filterRules: (/** @type {string} */ id) => view.Handler(() => edit(sid, (target) => {
            target.ruleFilter = id;
          })),
          filterActivity: (/** @type {string} */ id) => view.Handler(() => edit(sid, (target) => {
            target.activityFilter = id;
          })),
          setSecrets: view.Handler((event) => setSecrets(sid, event.checked === true)),
          setPreflight: (/** @type {string} */ mode) => view.Handler(() => setPreflight(sid, mode)),
          setBudget: (/** @type {number} */ budget) => view.Handler(() => {
            if (entry.snapshot && entry.snapshot.remediationBudget !== budget) configure(sid, { remediationBudget: budget });
          }),
          setTelemetry: (/** @type {string} */ level) => view.Handler(() => {
            if (entry.snapshot && entry.snapshot.telemetryLevel !== level) configure(sid, { telemetryLevel: level });
          }),
          resetDefaults: view.Handler(() => resetDefaults(sid)),
          refresh: view.Handler(() => refresh(sid)),
          dismiss: view.Handler(() => dismissIntervention(sid)),
          reset: view.Handler(() => resetStats(sid)),
          update: view.Handler(() => updatePlugin(sid)),
          toggleRules: view.Handler((event) => toggleSection(sid, "rulesOpen", event)),
          toggleActivity: view.Handler((event) => toggleSection(sid, "activityOpen", event)),
        },
      }));
    },
  });

  const addCommand = () => ctx.AddCommand({
    id: "toggle",
    title: T("command.toggle"),
    description: T("command.toggleDesc"),
    keywords: "guardian security preflight secrets rules discipline",
    section: "session",
    requiresSession: true,
    run: () => togglePanel(),
  });
  let command = addCommand();

  ctx.AddSlot({
    id: "guardian-header",
    at: "session.header",
    order: 21,
    render: (view, props) => {
      const sid = props.sessionId;
      if (!sid) return null;
      const session = sessionFor(sid, { directory: props.directory, server: props.server });
      const entry = entries.get(keyOf(session)) || EMPTY;
      const open = Layout.PanelState(PANEL, sid) === "visible";
      const version = [changed.Version(), keyOf(session), I18n.Locale().id, props.compact, open].join("|");
      return view.Memo("guardian-header", version, () => views.headerButton({
        T,
        snapshot: entry.snapshot,
        narrow: Boolean(props.compact),
        open,
        actions: { toggle: view.Handler(() => togglePanel(sid)) },
      }));
    },
  });

  Sessions.RoutedChanged.Connect((session) => {
    for (const entry of entries.values()) disarmExpiry(entry);
    const entry = session && entries.get(keyOf(session));
    if (entry) armExpiry(session, entry);
    redraw();
    if (session) schedule(session);
  });
  Sessions.Changed.Connect((session) => schedule(session));
  Server.OnEvent("session.", { server: "*" }).Connect((event) => {
    if (event.type.includes("delta")) return;
    const session = Sessions.Routed();
    if (!session || (event.serverId && event.serverId !== session.serverId)) return;
    const sid = event.data && event.data.sessionID;
    if (sid && sid !== session.id) return;
    schedule(session);
  });
  Server.OnEvent("plugin.updated", { server: "*" }).Connect(() => schedule(Sessions.Routed()));
  Server.Connected.Connect((up) => {
    if (up) schedule(Sessions.Routed());
  });
  I18n.Changed.Connect(() => {
    command.Withdraw();
    command = addCommand();
    redraw();
  });

  ctx.Disposing.Connect(() => {
    disposed = true;
    if (freshness) freshness.cancel();
    freshness = null;
    for (const entry of entries.values()) release(entry);
    entries.clear();
    pendingRestart.clear();
  });

  // A panel already on screen after a hot reload gets no focus event.
  loadIfVisible(Sessions.Routed());
});
