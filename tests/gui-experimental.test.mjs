import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, root), "utf8");
const json = (file) => JSON.parse(read(file));
const plain = (value) => JSON.parse(JSON.stringify(value));

const SOURCES = ["format.js", "views.js", "init.js"];
const en = json("gui-experimental/locales/en.json");
const tr = json("gui-experimental/locales/tr.json");
const RPC = "opencode-guardian.intervention";
const RULE_IDS = [
  "discipline/no-evasion", "discipline/no-apology", "quality/no-shortcuts", "integrity/no-stubs",
  "integrity/no-unverified-claims", "integrity/no-silent-failure", "safety/no-truncation",
  "safety/destructive-operations", "testing/no-cheat", "security/no-secrets", "manifest/no-ghost-deps",
  "runtime/circuit-breaker", "task/instruction-fidelity",
];

const builtinIcons = new Set(
  read("node_modules/@opencode/plugin/gui-experimental/opencode.d.ts")
    .split("type BuiltinIconName =")[1].split(";")[0].match(/"[^"]+"/g).map((name) => name.slice(1, -1)),
);

function fixture(patch = {}) {
  return {
    version: "0.19.0", now: 1_000_000, sessionID: "s1", configValid: true, enabled: true,
    protectionMode: "strict", preflightMode: "strict", preflightState: "active", secretsEnabled: true,
    telemetryLevel: "violations", remediationBudget: 1, allowProjectOverrides: false,
    intervention: { active: false, title: "", message: "", variant: "info", duration: 0 },
    stats: {
      inspected: 40, blocked: 3, redacted: 2, warnings: 4, remediations: 5, verified: 3, failed: 1,
      unverified: 1, errors: 0, streamStops: 1, streamVerified: 1, streamIneffective: 0,
      lastKind: "preflight-blocked", lastAt: "1970-01-01T00:16:00.000Z", truncated: false,
    },
    rules: RULE_IDS.map((id, index) => ({
      id, severity: index === 7 ? "warn" : "error", isOverride: index === 1, recentHits: index === 0 ? 2 : 0,
    })),
    recentActivity: [{ at: "1970-01-01T00:16:00.000Z", kind: "preflight-blocked", tool: "bash", rules: ["security/no-secrets"] }],
    mesh: { protocol: "hi-mesh", wireMajor: 1, revision: "1.0.0", peerCount: 2, blockingLease: null },
    ...patch,
  };
}

const npmUpdate = (patch = {}) => ({ current: "0.19.0", latest: "0.20.0", updateAvailable: true, installKind: "npm", ...patch });

// --- Rune VM harness ---------------------------------------------------------------------------

function uiMock() {
  const node = (type, args) => {
    const out = { type, props: {}, children: [] };
    for (const arg of args) {
      if (Array.isArray(arg)) out.children = arg.filter(Boolean);
      else if (arg && typeof arg === "object") Object.assign(out.props, arg);
      else if (arg !== undefined) out.value = arg;
    }
    return out;
  };
  return new Proxy({}, { get: (_target, type) => (...args) => node(type, args) });
}

function createVm({ locale = "en" } = {}) {
  const clock = { now: 1_000_000 };
  const timers = [];
  const deferred = [];
  const handleFor = (entry) => ({ cancel: () => { entry.cancelled = true; } });
  const task = {
    spawn(fn) {
      const entry = {};
      void fn();
      return handleFor(entry);
    },
    defer(fn) {
      const entry = { fn };
      deferred.push(entry);
      return handleFor(entry);
    },
    delay(seconds, fn) {
      const entry = { fn, seconds, at: clock.now + seconds * 1000 };
      timers.push(entry);
      return handleFor(entry);
    },
  };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }

  const state = { locale };
  const catalogs = { en, tr };
  const I18n = {
    T(key, args = {}) {
      const message = catalogs[state.locale][key];
      assert.ok(message, `missing ${state.locale} message: ${key}`);
      return message.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(args[name] ?? ""));
    },
    Locale: () => ({ id: state.locale }),
  };

  const context = vm.createContext({ task, Date: FakeDate, console });
  const cache = new Map();
  const host = {};
  const ui = uiMock();
  const load = (name) => {
    if (name === "@opencode/ui") return ui;
    if (name === "@opencode/plugin") return { defineWindow: (setup) => (host.setup = setup) };
    const file = name.replace(/^\.\//, "").replace(/\.js$/, "") + ".js";
    if (!cache.has(file)) {
      const module = { exports: {} };
      cache.set(file, module);
      const wrapper = vm.runInContext(`(function (require, module, exports) {${read("gui-experimental/" + file)}\n})`, context, { filename: file });
      wrapper(load, module, module.exports);
    }
    return cache.get(file).exports;
  };

  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      for (const entry of deferred.splice(0)) if (!entry.cancelled) entry.fn();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const advance = async (seconds) => {
    const end = clock.now + seconds * 1000;
    await settle();
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && !t.done && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock.now = due.at;
      due.done = true;
      due.fn();
      await settle();
    }
    clock.now = end;
  };

  return { load, host, I18n, state, clock, timers, settle, advance };
}

function signal() {
  const listeners = [];
  let version = 0;
  return {
    Connect(fn) { listeners.push(fn); return { Disconnect() {} }; },
    Fire(...args) { version++; for (const fn of listeners) fn(...args); },
    Version: () => version,
  };
}

async function boot({ respond, dialog = true, confirm = true, locale, panel = "closed" } = {}) {
  const runtime = createVm({ locale });
  const calls = [];
  const toasts = [];
  const confirms = [];
  const commands = [];
  const registered = {};
  const server = { snapshot: fixture(), confirm };
  const session = { id: "s1", serverId: "local", directory: "/repo", busy: false };
  const view = { routed: session, panel };

  const defaults = {
    snapshot: () => ({ ok: true, snapshot: server.snapshot }),
    clear: () => {
      server.snapshot = fixture({ ...server.snapshot, intervention: { active: false, title: "", message: "", variant: "info", duration: 0 } });
      return { cleared: true };
    },
    reset: () => ({ ok: true, title: "Reset done", message: "Counters reset." }),
    update: () => ({ ok: true, status: "updated", latest: "0.20.0", restartRequired: true, message: "Installed." }),
  };

  const services = {
    Sessions: {
      Routed: () => view.routed,
      Get: (id) => (id === session.id ? session : null),
      RoutedChanged: signal(),
      Changed: signal(),
    },
    Server: {
      events: new Map(),
      Connected: signal(),
      OnEvent(prefix) {
        const source = signal();
        this.events.set(prefix, source);
        return source;
      },
      async RpcAsync(id, method, input, options) {
        calls.push({ id, method, input: plain(input), options: plain(options) });
        const custom = respond && (await respond(method, input, server));
        return custom || { ok: true, status: 200, text: "", json: { output: defaults[method]() } };
      },
    },
    Layout: {
      PanelState: () => view.panel,
      TogglePanel: () => { view.panel = view.panel === "visible" ? "closed" : "visible"; },
    },
    Toast: Object.fromEntries(["Info", "Success", "Error"].map((kind) => [kind, (title, body) => toasts.push({ kind, title, body })])),
    I18n: Object.assign(runtime.I18n, { Changed: signal() }),
    Dialog: dialog ? { ConfirmAsync: async (spec) => { confirms.push(spec); return server.confirm; } } : undefined,
  };

  const disposing = signal();
  const ctx = {
    GetService: (name) => services[name],
    CreateSignal: signal,
    AddPanel: (spec) => (registered.panel = spec),
    AddSlot: (spec) => (registered.slot = spec),
    AddCommand: (spec) => {
      const entry = { spec, withdrawn: false };
      commands.push(entry);
      return { Withdraw: () => { entry.withdrawn = true; } };
    },
    Disposing: disposing,
  };

  runtime.load("./init");
  runtime.host.setup(ctx);
  await runtime.settle();

  const memo = new Map();
  const handlers = new WeakSet();
  const memoView = {
    Handler(callback) {
      const wrapped = (event) => callback(event);
      handlers.add(wrapped);
      return wrapped;
    },
    Memo(key, version, build) {
      const hit = memo.get(key);
      if (hit && hit.version === version) return hit.node;
      const node = build();
      memo.set(key, { version, node });
      return node;
    },
  };
  const render = (width = 420) =>
    registered.panel.render(memoView, { sessionId: "s1", directory: "/repo", width, height: 700, active: true, placement: "side" });
  const header = (compact = false) => registered.slot.render(memoView, { sessionId: "s1", server: "local", compact });
  const open = async () => {
    view.panel = "visible";
    registered.panel.onFocus({ sessionId: "s1", directory: "/repo" });
    await runtime.settle();
  };
  const press = async (key, width) => {
    const target = find(render(width), (n) => n.props.key === key);
    assert.ok(target, `no control with key ${key}`);
    target.props.onPress({ kind: "press" });
    await runtime.settle();
  };
  const methods = () => calls.map((call) => call.method);

  return { ...runtime, calls, methods, toasts, confirms, commands, registered, server, session, view, services, disposing, handlers, render, header, open, press };
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const child of node.children) walk(child, visit);
}
function findAll(node, predicate) {
  const out = [];
  walk(node, (n) => predicate(n) && out.push(n));
  return out;
}
const find = (node, predicate) => findAll(node, predicate)[0];
const byKey = (node, key) => find(node, (n) => n.props.key === key);
const ruleRows = (body) => body.children.filter((n) => RULE_IDS.includes(n.props.key));
const eventRows = (body) => body.children.filter((n) => String(n.props.key).startsWith("event-"));
const textOf = (node) => {
  const parts = [];
  walk(node, (n) => parts.push(n.value, n.props.text, n.props.title));
  return parts.filter((part) => part !== undefined).join(" | ");
};

// --- Package contract --------------------------------------------------------------------------

test("plugin.toml matches the contract and package version", () => {
  const manifest = Object.fromEntries(
    read("gui-experimental/plugin.toml").trim().split("\n").map((line) => {
      const [, key, value] = line.match(/^(\w+) = (.+)$/);
      return [key, JSON.parse(value)];
    }),
  );
  const schema = json("node_modules/@opencode/plugin/gui-experimental/plugin.schema.json");
  for (const key of schema.required) assert.ok(manifest[key], key);
  for (const key of Object.keys(manifest)) assert.ok(schema.properties[key], `unknown manifest key ${key}`);
  assert.equal(manifest.id, "opencode-guardian");
  assert.equal(manifest.contract, "1.23");
  assert.equal(manifest.entry, "init.js");
  assert.deepEqual(manifest.capabilities, ["server-rpc"]);
  assert.deepEqual(manifest.os, ["windows", "macos", "linux"]);

  const pkg = json("package.json");
  assert.equal(manifest.version, pkg.version);
  assert.equal(createVm().load("./views").VERSION, pkg.version);
  assert.equal(pkg.exports["./gui-experimental"], "./gui-experimental/plugin.toml");
  assert.ok(pkg.files.includes("gui-experimental"));
  assert.match(pkg.scripts.verify, /typecheck:gui/);
});

test("tsconfig extends the host GUI config", () => {
  assert.deepEqual(json("gui-experimental/tsconfig.json"), {
    extends: "@opencode/plugin/gui-experimental/tsconfig.json",
    include: ["./**/*.js"],
  });
});

test("EN and TR catalogs have identical sorted keys and placeholders", () => {
  assert.deepEqual(Object.keys(en), Object.keys(en).sort());
  assert.deepEqual(Object.keys(tr), Object.keys(en));
  const placeholders = (message) => (message.match(/\{\{\w+\}\}/g) ?? []).sort();
  for (const key of Object.keys(en)) {
    for (const message of [en[key], tr[key]]) {
      assert.ok(message.trim(), key);
      assert.doesNotMatch(message.replace(/\{\{\w+\}\}/g, ""), /[{}]/, key);
    }
    assert.deepEqual(placeholders(tr[key]), placeholders(en[key]), key);
  }
});

test("GUI sources stay native: no Node, DOM, Electron, Vite or hex colors", () => {
  for (const file of [...SOURCES, "locales/en.json", "locales/tr.json", "plugin.toml"]) {
    const source = read("gui-experimental/" + file);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\b(rgb|hsl)a?\(/, file);
    assert.doesNotMatch(source, /require\(["'](node:|fs|path|os|child_process|electron)|\b(document|window|process|localStorage)\.|innerHTML|\bvite\b|\bfetch\(|^import /im, file);
  }
});

test("every literal icon name is a host built-in", () => {
  const used = new Set();
  for (const file of SOURCES) {
    const source = read("gui-experimental/" + file);
    const patterns = [
      /\bicon: "([^"]+)"/g,
      /ui\.icon\("([^"]+)"/g,
      /ui\.icon\([^"\n]*"[^"]+" \? "([^"]+)" : "[^"]+"/g,
      /ui\.icon\([^"\n]*"[^"]+" \? "[^"]+" : "([^"]+)"/g,
      /action\("\w+", "([^"]+)"/g,
      /, "([^"]+)", "(?:status-[\w-]+|surface-1)", "/g,
    ];
    for (const pattern of patterns) for (const match of source.matchAll(pattern)) used.add(match[1]);
  }
  assert.ok(used.size >= 10);
  for (const icon of used) assert.ok(builtinIcons.has(icon), `unknown icon ${icon}`);
});

// --- format.js ---------------------------------------------------------------------------------

test("format: compact, age and staleness", () => {
  const format = createVm().load("./format");
  assert.equal(format.compact(0), "0");
  assert.equal(format.compact(999), "999");
  assert.equal(format.compact(1500), "1.5k");
  assert.equal(format.compact(999_999), "1M");
  for (const bad of [null, undefined, -1, NaN, "5"]) assert.equal(format.compact(bad), format.NONE);
  assert.deepEqual(plain(format.age(1_000, 46_000)), { unit: "seconds", value: 45 });
  assert.deepEqual(plain(format.age("1970-01-01T00:00:01.000Z", 7_201_000)), { unit: "hours", value: 2 });
  assert.equal(format.age("nonsense", 5), null);
  assert.equal(format.age(null, 5), null);
  assert.equal(format.isStale(0, 1e9, true), false);
  assert.equal(format.isStale(1, 1 + format.FRESH_RUNNING_MS + 1, true), true);
  assert.equal(format.isStale(1, 1 + format.FRESH_RUNNING_MS + 1, false), false);
  assert.equal(format.isStale(1, 1 + format.FRESH_IDLE_MS + 1, false), true);
});

test("format: text sanitizing and update normalization", () => {
  const format = createVm().load("./format");
  assert.equal(format.sanitizeToastText("\u001b[31mred\u001b[0m\n\u0007bell\u202e"), "red bell");
  assert.equal(format.sanitizeToastText("\u001b]8;;http://x\u0007link\u001b]8;;\u0007"), "link");
  assert.equal(format.sanitizeToastText("a".repeat(50), 10).length, 10);
  assert.equal(format.sanitizeToastText({}), "");
  assert.equal(format.normalizePluginUpdate({ current: "1.0.0", installKind: "other" }), null);
  assert.equal(format.normalizePluginUpdate(null), null);
  assert.equal(format.normalizePluginUpdate({ current: "1.0.0", installKind: "npm", updateAvailable: true }).updateAvailable, false);
});

test("format: snapshot normalization bounds data and never invents numbers", () => {
  const format = createVm().load("./format");
  for (const bad of [null, 5, "x", []]) assert.equal(format.normalizeSnapshot(bad), null);
  const empty = format.normalizeSnapshot({});
  assert.equal(empty.stats.blocked, null);
  assert.equal(empty.enabled, null);
  assert.equal(empty.protectionMode, null);
  assert.equal(empty.mesh, null);
  assert.equal(empty.pluginUpdate, null);

  const noisy = format.normalizeSnapshot(fixture({
    protectionMode: "turbo",
    stats: { blocked: -2, warnings: "9", inspected: Infinity },
    rules: Array.from({ length: 30 }, (_, i) => ({ id: "rule-" + i, severity: "fatal" })),
    recentActivity: Array.from({ length: 30 }, (_, i) => ({ kind: "\u001b[1mk" + i, rules: "x" })),
  }));
  assert.equal(noisy.protectionMode, null);
  assert.deepEqual([noisy.stats.blocked, noisy.stats.warnings, noisy.stats.inspected], [null, null, null]);
  assert.equal(noisy.rules.length, 16);
  assert.equal(noisy.rules[0].severity, null);
  assert.equal(noisy.recentActivity.length, 12);
  assert.equal(noisy.recentActivity[0].kind, "k0");
});

test("format: health states", () => {
  const format = createVm().load("./format");
  const state = (patch) => format.health(patch === null ? null : format.normalizeSnapshot(fixture(patch))).state;
  assert.equal(state(null), "idle");
  assert.equal(state({}), "protected");
  assert.equal(state({ enabled: false }), "disabled");
  assert.equal(state({ configValid: false }), "alert");
  assert.equal(state({ preflightState: "unknown" }), "caution");
  assert.equal(state({ secretsEnabled: false }), "caution");
  assert.equal(state({ intervention: { active: true, variant: "error" } }), "alert");
  for (const patch of [null, {}, { enabled: false }, { configValid: false }, { secretsEnabled: false }]) {
    const result = format.health(patch === null ? null : format.normalizeSnapshot(fixture(patch)));
    assert.equal(result.labelKey, "health." + result.state);
    assert.ok(builtinIcons.has(result.icon), result.icon);
  }
});

// --- init.js + views.js ------------------------------------------------------------------------

test("registers the panel, command and header slot", async () => {
  const app = await boot();
  const { panel, slot } = app.registered;
  assert.deepEqual(
    [panel.id, panel.width, panel.order, panel.mobile.kind, panel.mobile.order, panel.title],
    ["guardian", 420, 37, "drawer", 46, "Guardian"],
  );
  assert.ok(builtinIcons.has(panel.icon));
  assert.deepEqual([slot.id, slot.at, slot.order], ["guardian-header", "session.header", 21]);
  assert.equal(app.commands[0].spec.id, "toggle");
  assert.equal(app.commands[0].spec.requiresSession, true);
});

test("makes no RPC while closed or hidden", async () => {
  const app = await boot();
  const emit = () => {
    app.services.Sessions.RoutedChanged.Fire(app.session);
    app.services.Sessions.Changed.Fire(app.session);
    app.services.Server.events.get("session.").Fire({ type: "session.updated", data: { sessionID: "s1" }, serverId: "local" });
    app.services.Server.events.get("plugin.updated").Fire({ type: "plugin.updated", data: {} });
    app.services.Server.Connected.Fire(true);
  };
  app.render();
  app.header();
  emit();
  app.view.panel = "listed";
  emit();
  await app.advance(600);
  assert.equal(app.calls.length, 0);
});

test("header button toggles the panel, loads once and stops after hiding", async () => {
  const app = await boot();
  app.header().props.onPress({});
  await app.settle();
  assert.deepEqual(app.methods(), ["snapshot"]);
  assert.deepEqual(app.calls[0], {
    id: RPC,
    method: "snapshot",
    input: { sessionID: "s1", refresh: false, directory: "/repo" },
    options: { server: "local", directory: "/repo", timeout: 30 },
  });
  assert.equal(app.header().props.text, "Guardian · 3");
  app.header().props.onPress({});
  await app.advance(1000);
  assert.equal(app.calls.length, 1);
});

test("events are throttled, skip deltas and other sessions, and idle data is refreshed", async () => {
  const app = await boot();
  await app.open();
  const events = app.services.Server.events.get("session.");
  events.Fire({ type: "session.text.delta", data: { sessionID: "s1" } });
  events.Fire({ type: "session.updated", data: { sessionID: "other" } });
  await app.advance(2);
  assert.equal(app.calls.length, 1);
  for (let i = 0; i < 10; i++) events.Fire({ type: "session.updated", data: { sessionID: "s1" } });
  await app.advance(1);
  assert.equal(app.calls.length, 2);
  await app.advance(200);
  assert.equal(app.calls.length, 2);
  await app.advance(110);
  assert.equal(app.calls.length, 3);
});

test("render is pure and memoized", async () => {
  const app = await boot();
  app.view.panel = "visible";
  const before = app.render();
  assert.equal(app.render(), before);
  assert.equal(app.calls.length, 0);
  assert.match(textOf(before), /Not loaded yet/);
  await app.open();
  const loaded = app.render();
  assert.notEqual(loaded, before);
  assert.equal(app.render(), loaded);
  assert.equal(app.calls.length, 1);
});

test("renders protection, KPIs, all 13 rules and activity", async () => {
  const app = await boot();
  await app.open();
  const tree = app.render();
  const text = textOf(tree);
  for (const expected of [/Strict/, /Protected/, /hi-mesh v1/, /Peers: 2/, /2 secrets redacted/, /3 verified · 1 failed · 1 unverified/, /preflight-blocked/]) {
    assert.match(text, expected);
  }
  assert.equal(byKey(tree, "rules-body"), undefined);
  assert.equal(byKey(tree, "rules-chevron").value, "chevron-right");
  assert.equal(byKey(tree, "activity-chevron").value, "chevron-down");
  assert.equal(eventRows(byKey(tree, "activity-body")).length, 1);
});

test("disclosure headers toggle both sections and keep a chevron in every state", async () => {
  const app = await boot();
  await app.open();
  const state = (key) => {
    const tree = app.render();
    walk(tree, (n) => {
      const icon = n.type === "icon" ? n.value : n.props.icon;
      if (icon) assert.ok(builtinIcons.has(icon), icon);
    });
    assert.equal(find(tree, (n) => n.type === "collapsible"), undefined);
    return { chevron: byKey(tree, key + "-chevron").value, body: byKey(tree, key + "-body") };
  };

  const head = byKey(app.render(), "rules-head");
  assert.deepEqual(
    [head.type, head.props.role, head.props.focusable, head.props.cursor, head.props.w, head.props.label],
    ["row", "button", true, "pointer", undefined, "Rules (13)"],
  );
  assert.equal(byKey(head, "rules-count").props.text, "13");

  assert.equal(state("rules").body, undefined);
  await app.press("rules-head");
  const { chevron, body } = state("rules");
  assert.equal(chevron, "chevron-down");
  assert.deepEqual(plain(ruleRows(body).map((row) => row.props.key)), RULE_IDS);
  const rows = ruleRows(body);
  assert.ok(byKey(rows[1], "override"));
  assert.ok(byKey(rows[0], "hits"));
  assert.equal(byKey(rows[2], "hits"), undefined);
  assert.equal(byKey(rows[7], "severity").props.variant, "warning");
  await app.press("rules-head");
  assert.deepEqual(state("rules"), { chevron: "chevron-right", body: undefined });

  await app.press("activity-head");
  assert.deepEqual(state("activity"), { chevron: "chevron-right", body: undefined });
  await app.press("activity-head");
  assert.equal(state("activity").chevron, "chevron-down");
  assert.equal(eventRows(state("activity").body).length, 1);
});

test("panel and header callbacks are wrapped with view.Handler", async () => {
  const app = await boot();
  app.server.snapshot = fixture({
    pluginUpdate: npmUpdate(),
    intervention: { active: true, title: "Blocked", message: "Command refused", variant: "error", duration: 0 },
  });
  await app.open();
  const tree = app.render();
  for (const key of ["refresh", "reset", "update", "dismiss", "rules-head", "activity-head"]) {
    assert.ok(app.handlers.has(byKey(tree, key).props.onPress), key);
  }
  assert.ok(app.handlers.has(app.header().props.onPress), "header");
});

test("shows honest failure and empty states without fake zeros", async () => {
  const cases = [
    [{ ok: false, status: 400, text: "", json: { type: "rpc.unavailable", message: "gone" } }, /Guardian service is unavailable/],
    [{ ok: false, status: 500, text: "", error: "boom" }, /Could not read Guardian status.*boom|boom/],
    [{ ok: true, status: 200, text: "", json: { output: { ok: false } } }, /Guardian is not loaded/],
  ];
  for (const [response, expected] of cases) {
    const app = await boot({ respond: () => response });
    await app.open();
    const tree = app.render();
    assert.match(textOf(tree) + findAll(tree, (n) => n.value !== undefined).map((n) => n.value).join(), expected);
    assert.equal(byKey(tree, "kpis"), undefined);
    assert.equal(byKey(tree, "reset").props.disabled, true);
  }

  const app = await boot();
  app.server.snapshot = fixture({ recentActivity: [], stats: {}, configValid: false, preflightState: "unknown" });
  await app.open();
  const text = textOf(app.render());
  assert.match(text, /No retained Guardian events/);
  assert.match(text, /Configuration is invalid/);
  assert.match(text, /Preflight is not confirmed/);
  assert.match(text, /—/);
});

test("Refresh asks the server for a fresh snapshot", async () => {
  const app = await boot();
  await app.open();
  await app.press("refresh");
  assert.equal(app.calls.at(-1).input.refresh, true);
});

test("Dismiss clears the intervention and reloads", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ intervention: { active: true, title: "Blocked", message: "Command refused", variant: "error", duration: 5 } });
  await app.open();
  assert.equal(app.header().props.text, "Guardian · !");
  assert.equal(byKey(app.render(), "intervention").props.fill, "status-danger-bg");
  await app.press("dismiss");
  assert.deepEqual(app.methods(), ["snapshot", "clear", "snapshot"]);
  assert.deepEqual(app.calls[1].input, { sessionID: "s1", directory: "/repo" });
  assert.equal(byKey(app.render(), "intervention"), undefined);
});

test("Reset requires confirmation", async () => {
  const cancelled = await boot({ confirm: false });
  await cancelled.open();
  await cancelled.press("reset");
  assert.equal(cancelled.confirms.length, 1);
  assert.equal(cancelled.confirms[0].destructive, true);
  assert.deepEqual(cancelled.methods(), ["snapshot"]);

  const accepted = await boot();
  await accepted.open();
  await accepted.press("reset");
  assert.deepEqual(accepted.methods(), ["snapshot", "reset", "snapshot"]);
  assert.deepEqual(accepted.calls[1].input, { directory: "/repo" });
  assert.deepEqual(accepted.toasts, [{ kind: "Success", title: "Reset done", body: "Counters reset." }]);

  const noDialog = await boot({ dialog: false });
  await noDialog.open();
  await noDialog.press("reset");
  assert.deepEqual(noDialog.methods(), ["snapshot"]);
  assert.equal(noDialog.toasts[0].kind, "Error");
});

test("Update sits beside the title, confirms, then asks for a reload", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ pluginUpdate: npmUpdate() });
  await app.open();
  const lead = byKey(app.render(), "lead");
  assert.deepEqual([lead.props.wrap, lead.props.shrink], [true, true]);
  const button = lead.children.at(-1);
  assert.deepEqual([button.props.key, button.props.text, button.props.variant, button.props.icon], ["update", "Update v0.20.0", "primary", "download"]);

  app.server.confirm = false;
  await app.press("update");
  assert.deepEqual(app.methods(), ["snapshot"]);

  app.server.confirm = true;
  await app.press("update");
  assert.deepEqual(app.methods(), ["snapshot", "update"]);
  assert.deepEqual(app.calls[1].input, { confirm: true, directory: "/repo" });
  assert.equal(app.calls[1].options.timeout, 180);
  assert.equal(app.toasts.at(-1).kind, "Success");
  assert.equal(byKey(app.render(), "update"), undefined);
  assert.equal(byKey(app.render(), "update-restart").props.text, "Reload to apply");

  await app.press("refresh");
  assert.ok(byKey(app.render(), "update-restart"), "restart notice survives a refresh");
});

test("Update respects pins, server statuses and source installs", async () => {
  const pinned = await boot();
  pinned.server.snapshot = fixture({ pluginUpdate: npmUpdate({ pinnedSpec: "opencode-guardian@0.19.0" }) });
  await pinned.open();
  await pinned.press("update");
  assert.equal(pinned.confirms.length, 0);
  assert.equal(pinned.toasts[0].kind, "Info");
  assert.match(pinned.toasts[0].body, /opencode-guardian@0\.19\.0/);

  for (const [result, kind] of [
    [{ ok: false, status: "in_progress", message: "busy" }, "Info"],
    [{ ok: true, status: "up_to_date", message: "current" }, "Info"],
    [{ ok: false, status: "failed", message: "npm failed" }, "Error"],
  ]) {
    const app = await boot({
      respond: (method) => (method === "update" ? { ok: true, status: 200, text: "", json: { output: result } } : null),
    });
    app.server.snapshot = fixture({ pluginUpdate: npmUpdate() });
    await app.open();
    await app.press("update");
    assert.equal(app.toasts.at(-1).kind, kind, result.status);
    assert.equal(byKey(app.render(), "update-restart"), undefined);
  }

  for (const patch of [{}, { restartRequired: true }]) {
    const source = await boot();
    source.server.snapshot = fixture({ pluginUpdate: npmUpdate({ installKind: "source", ...patch }) });
    await source.open();
    assert.equal(byKey(source.render(), "update"), undefined);
    assert.equal(byKey(source.render(), "update-restart"), undefined);
  }
});

test("language changes re-register the command and redraw in Turkish", async () => {
  const app = await boot();
  await app.open();
  assert.match(textOf(app.render()), /Protection/);
  app.state.locale = "tr";
  app.services.I18n.Changed.Fire({ id: "tr" });
  assert.equal(app.commands[0].withdrawn, true);
  assert.equal(app.commands[1].spec.title, "Guardian panelini aç/kapat");
  assert.equal(app.registered.panel.tabTitle("s1"), "Guardian");
  assert.match(textOf(app.render()), /Koruma/);
});

test("layout and header adapt to width", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ stats: { blocked: 0 } });
  await app.open();
  const narrow = app.render(320);
  assert.equal(byKey(narrow, "refresh").type, "iconButton");
  assert.equal(byKey(narrow, "reset").type, "iconButton");
  assert.ok(byKey(narrow, "refresh").props.label);
  assert.equal(find(narrow, (n) => n.props.cols).props.cols, 2);
  const wide = app.render(640);
  assert.equal(byKey(wide, "refresh").type, "button");
  assert.equal(find(wide, (n) => n.props.cols).props.cols, 4);
  assert.equal(app.header(true).type, "iconButton");
  assert.equal(app.header(false).props.text, "Guardian");
});

const alerting = (duration) =>
  fixture({ intervention: { active: true, title: "Blocked", message: "Command refused", variant: "error", duration } });
const liveExpiry = (app, seconds) =>
  app.timers.filter((timer) => timer.seconds === seconds && !timer.cancelled && !timer.done);

test("intervention duration is bounded", () => {
  const format = createVm().load("./format");
  const duration = (value) => format.normalizeSnapshot({ intervention: { duration: value } }).intervention.duration;
  assert.deepEqual([duration(8000), duration(9e9), duration(-1), duration(Infinity), duration("5")], [8000, 300_000, 0, 0, 0]);
});

test("an intervention expires locally after its duration", async () => {
  const app = await boot();
  app.server.snapshot = alerting(8000);
  await app.open();
  assert.equal(app.header().props.text, "Guardian · !");
  await app.press("refresh");
  assert.equal(liveExpiry(app, 8).length, 1, "a new snapshot replaces the timer");
  await app.advance(7);
  assert.ok(byKey(app.render(), "intervention"));
  await app.advance(1);
  assert.equal(byKey(app.render(), "intervention"), undefined);
  assert.equal(app.header().props.text, "Guardian · 3");
  assert.equal(app.calls.length, 2, "expiry needs no RPC");
});

test("the expiry timer follows the routed session and is cancelled on dispose", async () => {
  const app = await boot();
  app.server.snapshot = alerting(8000);
  await app.open();
  app.view.panel = "closed";
  app.view.routed = { id: "s2", serverId: "local", directory: "/other", busy: false };
  app.services.Sessions.RoutedChanged.Fire(app.view.routed);
  assert.equal(liveExpiry(app, 8).length, 0);
  await app.advance(10);
  app.view.routed = app.session;
  app.services.Sessions.RoutedChanged.Fire(app.session);
  assert.equal(app.header().props.text, "Guardian · 3");

  const other = await boot();
  other.server.snapshot = alerting(8000);
  await other.open();
  other.disposing.Fire("reload");
  assert.equal(liveExpiry(other, 8).length, 0);
});

test("a missing RPC is recognised by the HTTP 400 RpcError body", async () => {
  const failing = async (status, body) => {
    const app = await boot({ respond: () => ({ ok: false, status, text: JSON.stringify(body), json: body }) });
    await app.open();
    return textOf(app.render());
  };
  for (const type of ["rpc.method_not_found", "rpc.unavailable"]) {
    assert.match(await failing(400, { _tag: "RpcError", type, message: "RPC method not found" }), /Guardian service is unavailable/);
  }
  assert.match(await failing(404, { message: "RPC method not found: snapshot" }), /Guardian service is unavailable/);
  for (const [status, body] of [
    [404, { _tag: "LocationNotFoundError", message: "Location not found" }],
    [400, { _tag: "RpcError", type: "guardian.invalid", message: "bad input" }],
  ]) {
    const app = await boot({ respond: () => ({ ok: false, status, text: "", json: body }) });
    await app.open();
    assert.match(textOf(app.render()), /Could not read Guardian status/);
  }
});

test("the restart notice clears once the running version changes", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ pluginUpdate: npmUpdate() });
  await app.open();
  await app.press("update");
  await app.press("refresh");
  assert.ok(byKey(app.render(), "update-restart"));

  app.server.snapshot = fixture({ pluginUpdate: { current: "0.21.0", updateAvailable: false, installKind: "npm" } });
  await app.press("refresh");
  assert.equal(byKey(app.render(), "update-restart"), undefined);
});

test("a dismiss the server does not confirm is reported", async () => {
  const app = await boot({
    respond: (method) => (method === "clear" ? { ok: true, status: 200, text: "", json: { output: { cleared: false } } } : null),
  });
  app.server.snapshot = alerting(8000);
  await app.open();
  await app.press("dismiss");
  assert.deepEqual(app.toasts, [{ kind: "Error", title: "Could not dismiss the intervention", body: undefined }]);
  assert.ok(byKey(app.render(), "intervention"));
});

test("unconfirmed preflight is not a mismatch with telemetry off", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ preflightState: "unknown", telemetryLevel: "off" });
  await app.open();
  const text = textOf(app.render());
  assert.doesNotMatch(text, /Preflight is not confirmed/);
  assert.match(text, /Protected/);

  const format = createVm().load("./format");
  assert.equal(format.preflightMismatch(format.normalizeSnapshot(fixture({ preflightState: "inactive", telemetryLevel: "off" }))), true);
});

test("a panel already visible at setup loads once", async () => {
  const app = await boot({ panel: "visible" });
  assert.deepEqual(app.methods(), ["snapshot"]);
});

test("disposing cancels timers and ignores late responses", async () => {
  let release;
  const app = await boot({ respond: () => new Promise((resolve) => { release = resolve; }) });
  await app.open();
  app.services.Sessions.Changed.Fire(app.session);
  app.disposing.Fire("reload");
  assert.ok(app.timers.length > 0);
  assert.ok(app.timers.every((timer) => timer.cancelled || timer.done));
  release({ ok: true, status: 200, text: "", json: { output: { ok: true, snapshot: fixture() } } });
  await app.advance(600);
  assert.equal(app.calls.length, 1);
  assert.equal(byKey(app.render(), "kpis"), undefined);
});

// --- Live controls -----------------------------------------------------------------------------

const hooked = (patch = {}) => fixture({ hooksRegistered: { preflight: true, secrets: true }, ...patch });

/** A server that applies `configure` to its snapshot, as the Guardian RPC does. */
async function bootConfigurable({ snapshot = hooked(), restartRequired = false, ...options } = {}) {
  const app = await boot({
    ...options,
    respond: (method, input, server) => {
      if (method !== "configure") return null;
      const { rules = {}, resetDefaults, sessionID: _sessionID, directory: _directory, ...settings } = input;
      server.snapshot = {
        ...server.snapshot,
        ...settings,
        hasCustomConfig: !resetDefaults,
        rules: server.snapshot.rules.map((rule) => (rules[rule.id] ? { ...rule, severity: rules[rule.id] } : rule)),
      };
      return { ok: true, status: 200, text: "", json: { output: { ok: true, restartRequired, message: "saved", snapshot: server.snapshot } } };
    },
  });
  app.server.snapshot = snapshot;
  await app.open();
  return app;
}
const configureInputs = (app) => app.calls.filter((call) => call.method === "configure").map((call) => call.input);
const scope = { sessionID: "s1", directory: "/repo" };
const variantsOf = (app, id) => ["error", "warn", "off"].map((level) => byKey(app.render(), `policy-${id}-${level}`).props.variant);

test("format: new snapshot fields fall back safely for older servers", () => {
  const format = createVm().load("./format");
  const old = format.normalizeSnapshot(fixture());
  assert.equal(old.hasCustomConfig, false);
  assert.deepEqual(plain(old.hooksRegistered), { preflight: false, secrets: true });
  assert.equal(old.rules[0].defaultSeverity, "error");
  assert.deepEqual(plain(old.mesh.peers), []);
  assert.equal(format.hooksMissing(old), false, "an unreported hook state is not a reload request");

  const peers = ["\u001b[31mopencode-trim\u001b[0m", "opencode-trim", 5, "", ...Array.from({ length: 30 }, (_, i) => "p" + i)];
  const next = format.normalizeSnapshot(fixture({ mesh: { peers } }));
  assert.equal(next.mesh.peers.length, 12);
  assert.deepEqual(plain(next.mesh.peers.slice(0, 2)), ["opencode-trim", "p0"]);
  assert.deepEqual(plain(format.BUILTIN_RULE_IDS), RULE_IDS);
});

test("policy badges are calm, red marks only real hits, and all 13 rules have tooltips", async () => {
  for (const [locale, catalog, block] of [["en", en, "Block"], ["tr", tr, "Engelle"]]) {
    const app = await boot({ locale });
    app.server.snapshot = fixture({ rules: fixture().rules.map((rule, i) => (i === 2 ? { ...rule, severity: "off" } : rule)) });
    await app.open();
    await app.press("rules-head");
    const rows = ruleRows(byKey(app.render(), "rules-body"));
    assert.equal(rows.length, 13);
    for (const row of rows) assert.equal(row.props.help, catalog["ruleDesc." + row.props.key]);
    const severity = (i) => byKey(rows[i], "severity").props;
    assert.deepEqual([severity(0).text, severity(0).variant], [block, "accent"]);
    assert.equal(severity(2).variant, "neutral");
    assert.equal(severity(7).variant, "warning");
    assert.equal(byKey(rows[0], "hits").props.variant, "danger");
    assert.equal(findAll(byKey(app.render(), "rules"), (n) => n.props.variant === "danger").length, 1);
  }
});

test("rules show a policy breakdown and can be filtered", async () => {
  const app = await boot();
  await app.open();
  await app.press("rules-head");
  const bar = byKey(app.render(), "rules-bar-shares");
  assert.deepEqual([bar.props.h, bar.props.radius, bar.props.label], [6, 3, "12 Block · 1 Warn · 0 Off"]);
  assert.deepEqual(plain(bar.children.map((n) => [n.props.grow, n.props.fill])), [[12, "accent"], [1, "status-warning"]]);

  const ids = () => plain(ruleRows(byKey(app.render(), "rules-body")).map((row) => row.props.key));
  await app.press("rules-filter-custom");
  assert.deepEqual(ids(), [RULE_IDS[1]]);
  await app.press("rules-filter-hits");
  assert.deepEqual(ids(), [RULE_IDS[0]]);
  await app.press("rules-filter-all");
  assert.equal(ids().length, 13);
});

test("the remediation KPI shows outcome shares only when there are remediations", async () => {
  const app = await boot();
  await app.open();
  const bar = byKey(app.render(), "outcome-bar");
  assert.equal(bar.props.h, 4);
  assert.deepEqual(plain(bar.children.map((n) => [n.props.key, n.props.grow, n.props.fill])),
    [["verified", 3, "status-success"], ["failed", 1, "status-danger"], ["unverified", 1, "surface-4"]]);
  app.server.snapshot = fixture({ stats: { remediations: 0 } });
  await app.press("refresh");
  assert.equal(byKey(app.render(), "outcome-bar"), undefined);
});

test("rule editing: pencil opens, Save sends only changes, Cancel discards, Defaults drafts", async () => {
  const app = await bootConfigurable();
  const edit = byKey(app.render(), "rules-edit");
  assert.deepEqual([edit.type, edit.props.icon], ["iconButton", "pencil-line"]);
  assert.equal(byKey(byKey(app.render(), "rules-head"), "rules-edit"), undefined, "no nested press targets");
  await app.press("rules-edit");
  assert.ok(byKey(app.render(), "rules-body"));
  assert.equal(byKey(app.render(), "rules-save").props.disabled, true);
  assert.deepEqual(variantsOf(app, RULE_IDS[0]), ["primary", "ghost", "ghost"]);

  await app.press(`policy-${RULE_IDS[0]}-off`);
  assert.deepEqual(variantsOf(app, RULE_IDS[0]), ["ghost", "ghost", "primary"]);
  assert.equal(byKey(app.render(), "rules-save").props.disabled, false);
  await app.press("rules-cancel");
  assert.equal(byKey(app.render(), "rules-save"), undefined);
  assert.deepEqual(configureInputs(app), []);

  await app.press("rules-edit");
  assert.deepEqual(variantsOf(app, RULE_IDS[0]), ["primary", "ghost", "ghost"]);
  await app.press(`policy-${RULE_IDS[0]}-warn`);
  await app.press(`policy-${RULE_IDS[3]}-off`);
  await app.press(`policy-${RULE_IDS[3]}-error`);
  await app.press("rules-save");
  assert.deepEqual(configureInputs(app), [{ ...scope, rules: { [RULE_IDS[0]]: "warn" } }]);
  assert.equal(byKey(app.render(), "rules-save"), undefined);
  assert.equal(byKey(ruleRows(byKey(app.render(), "rules-body"))[0], "severity").props.text, "Warn");
  assert.deepEqual(app.toasts.at(-1), { kind: "Success", title: "Guardian settings saved", body: undefined });

  await app.press("rules-edit");
  await app.press("rules-defaults");
  assert.deepEqual(variantsOf(app, RULE_IDS[7]), ["primary", "ghost", "ghost"]);
  await app.press("rules-save");
  assert.deepEqual(configureInputs(app)[1].rules, { [RULE_IDS[0]]: "error", [RULE_IDS[7]]: "error" });
});

test("a failed save keeps the draft and reports the reason", async () => {
  for (const [response, body] of [
    [{ ok: true, status: 200, text: "", json: { output: { ok: false, message: "Project is locked" } } }, "Project is locked"],
    [{ ok: false, status: 400, text: "", json: { type: "rpc.method_not_found" } }, en["configure.unsupported"]],
  ]) {
    const app = await boot({ respond: (method) => (method === "configure" ? response : null) });
    await app.open();
    await app.press("rules-edit");
    await app.press(`policy-${RULE_IDS[0]}-off`);
    await app.press("rules-save");
    assert.deepEqual(app.toasts, [{ kind: "Error", title: "Settings were not saved", body }]);
    assert.equal(byKey(app.render(), "rules-save").props.disabled, false);
    assert.deepEqual(variantsOf(app, RULE_IDS[0]), ["ghost", "ghost", "primary"]);
  }
});

test("secret redaction confirms before turning off and applies instantly when turning on", async () => {
  const app = await bootConfigurable({ confirm: false });
  const toggle = () => byKey(app.render(), "secrets-switch");
  const flip = async (checked) => {
    toggle().props.onChange({ kind: "change", checked });
    await app.settle();
  };
  await flip(false);
  assert.equal(app.confirms.length, 1);
  assert.deepEqual(configureInputs(app), []);
  assert.deepEqual([toggle().props.checked, toggle().props.disabled], [true, false]);

  app.server.confirm = true;
  await flip(false);
  assert.deepEqual(configureInputs(app), [{ ...scope, secretsEnabled: false }]);
  assert.equal(toggle().props.checked, false);

  await flip(true);
  assert.equal(app.confirms.length, 2, "turning on needs no confirmation");
  assert.deepEqual(configureInputs(app)[1], { ...scope, secretsEnabled: true });
});

test("preflight, budget and telemetry presets apply one setting and ignore the active one", async () => {
  const app = await bootConfigurable();
  assert.equal(app.render().children.at(-1).props.key, "controls");
  await app.press("preflight-preset-strict");
  await app.press("budget-preset-1");
  await app.press("telemetry-preset-violations");
  assert.deepEqual(configureInputs(app), []);
  await app.press("preflight-preset-critical");
  await app.press("budget-preset-0");
  await app.press("telemetry-preset-off");
  assert.deepEqual(configureInputs(app), [
    { ...scope, preflightMode: "critical" }, { ...scope, remediationBudget: 0 }, { ...scope, telemetryLevel: "off" },
  ]);
  assert.equal(byKey(app.render(), "budget-preset-0").props.variant, "primary");
});

test("restoring defaults needs custom settings and a confirmation", async () => {
  const pristine = await bootConfigurable();
  assert.equal(byKey(pristine.render(), "controls-defaults").props.disabled, true);

  const app = await bootConfigurable({ snapshot: hooked({ hasCustomConfig: true }), confirm: false });
  await app.press("controls-defaults");
  assert.deepEqual(configureInputs(app), []);
  app.server.confirm = true;
  await app.press("controls-defaults");
  assert.deepEqual(configureInputs(app), [{ ...scope, resetDefaults: true }]);
  assert.equal(byKey(app.render(), "controls-defaults").props.disabled, true);
});

test("a reload notice follows restartRequired and missing hooks", async () => {
  const notice = (app) => byKey(app.render(), "hooks-restart");
  const app = await bootConfigurable({ restartRequired: true });
  assert.equal(notice(app), undefined);
  await app.press("budget-preset-2");
  assert.equal(notice(app).children.at(-1).value, "Reload OpenCode to activate hooks");

  for (const hooksRegistered of [{ preflight: false, secrets: true }, { preflight: true, secrets: false }]) {
    assert.ok(notice(await bootConfigurable({ snapshot: fixture({ hooksRegistered }) })));
  }
  const idle = await bootConfigurable({ snapshot: fixture({ preflightMode: "disabled", hooksRegistered: { preflight: false, secrets: true } }) });
  assert.equal(notice(idle), undefined);
});

test("a snapshot read before a save cannot overwrite the saved result", async () => {
  let release;
  let hold = false;
  const app = await boot({
    respond: (method) => {
      if (method === "configure") {
        return { ok: true, status: 200, text: "", json: { output: { ok: true, snapshot: fixture({ remediationBudget: 2 }) } } };
      }
      return hold ? new Promise((resolve) => { release = resolve; }) : null;
    },
  });
  await app.open();
  hold = true;
  await app.press("refresh");
  await app.press("budget-preset-2");
  release({ ok: true, status: 200, text: "", json: { output: { ok: true, snapshot: fixture() } } });
  await app.settle();
  assert.equal(byKey(app.render(), "budget-preset-2").props.variant, "primary");
});

test("activity groups repeated starts and can show violations only", async () => {
  const at = (seconds) => new Date(seconds * 1000).toISOString();
  const start = (seconds) => ({ at: at(seconds), kind: "runtime-started" });
  const recentActivity = [
    start(900), start(960), start(930),
    { at: at(800), kind: "preflight-blocked", tool: "bash", rules: ["security/no-secrets"] },
    { at: at(700), kind: "post-inspected" },
    start(600),
    { at: at(500), kind: "remediation-verified" },
  ];
  const format = createVm().load("./format");
  const events = format.normalizeSnapshot(fixture({ recentActivity })).recentActivity;
  const summary = (filter) => plain(format.groupRecentActivity(events, filter).map((e) => [e.kind, e.count]));
  assert.deepEqual(summary("all"), [["runtime-started", 3], ["preflight-blocked", 1], ["post-inspected", 1], ["runtime-started", 1], ["remediation-verified", 1]]);
  assert.deepEqual(summary("violations"), [["preflight-blocked", 1], ["remediation-verified", 1]]);
  assert.equal(format.groupRecentActivity(events)[0].at, at(960));

  const app = await boot();
  app.server.snapshot = fixture({ recentActivity });
  await app.open();
  const rows = () => eventRows(byKey(app.render(), "activity-body"));
  assert.equal(rows().length, 5);
  assert.equal(byKey(rows()[0], "times").props.text, "×3");
  assert.deepEqual([0, 1, 4].map((i) => byKey(rows()[i], "kind").props.variant), ["subtle", "danger", "success"]);
  await app.press("activity-filter-violations");
  assert.equal(rows().length, 2);

  app.server.snapshot = fixture({ recentActivity: [start(1)] });
  await app.press("refresh");
  assert.ok(byKey(app.render(), "activity-none"));
});

test("connected mesh peers are listed by name", async () => {
  const app = await boot();
  app.server.snapshot = fixture({ mesh: { protocol: "hi-mesh", wireMajor: 1, peerCount: 2, peers: ["opencode-guardian", "opencode-trim"] } });
  await app.open();
  const peers = byKey(app.render(), "peers");
  assert.equal(peers.props.wrap, true);
  assert.deepEqual(plain(peers.children.map((n) => [n.props.text, n.props.variant])), [["opencode-guardian", "subtle"], ["opencode-trim", "subtle"]]);
});

test("Controls and protective dialogs state the global scope", async () => {
  for (const [locale, catalog, phrase] of [["en", en, /globally across projects/i], ["tr", tr, /tüm projeler için/]]) {
    const app = await bootConfigurable({ locale, confirm: false, snapshot: hooked({ hasCustomConfig: true }) });
    assert.equal(byKey(app.render(), "controls-scope").value, catalog["controls.scope"]);
    assert.match(catalog["controls.scope"], phrase);
    byKey(app.render(), "secrets-switch").props.onChange({ kind: "change", checked: false });
    await app.settle();
    await app.press("preflight-preset-disabled");
    await app.press("controls-defaults");
    assert.equal(app.confirms.length, 3);
    for (const spec of app.confirms) assert.match(spec.body, phrase);
  }
});

test("disabling preflight needs confirmation, enabling it does not", async () => {
  const app = await bootConfigurable({ confirm: false });
  await app.press("preflight-preset-disabled");
  assert.equal(app.confirms[0].title, en["preflightOff.title"]);
  assert.equal(app.confirms[0].destructive, true);
  assert.deepEqual(configureInputs(app), []);

  app.server.confirm = true;
  await app.press("preflight-preset-disabled");
  assert.deepEqual(configureInputs(app), [{ ...scope, preflightMode: "disabled" }]);
  await app.press("preflight-preset-disabled");
  assert.equal(app.confirms.length, 2, "the active preset asks nothing");

  await app.press("preflight-preset-critical");
  await app.press("preflight-preset-strict");
  assert.equal(app.confirms.length, 2);
  assert.deepEqual(configureInputs(app).slice(1).map((input) => input.preflightMode), ["critical", "strict"]);

  const noDialog = await bootConfigurable({ dialog: false });
  await noDialog.press("preflight-preset-disabled");
  assert.deepEqual(configureInputs(noDialog), []);
  assert.equal(noDialog.toasts.at(-1).kind, "Error");
});

test("the Defaults dialog warns when preflight blocking is on", async () => {
  for (const [preflightMode, key] of [["strict", "defaults.bodyPreflight"], ["critical", "defaults.bodyPreflight"], ["disabled", "defaults.body"]]) {
    const app = await bootConfigurable({ confirm: false, snapshot: hooked({ hasCustomConfig: true, preflightMode }) });
    await app.press("controls-defaults");
    assert.equal(app.confirms[0].body, en[key], preflightMode);
  }
});

test("overridden settings are reported instead of a plain success", async () => {
  const overridden = ["preflightMode", "safety/no-truncation", "\u001b[31msecretsEnabled\u001b[0m", 7];
  const app = await boot({
    respond: (method) => (method === "configure"
      ? { ok: true, status: 200, text: "", json: { output: { ok: true, restartRequired: false, overridden, snapshot: fixture({ hasCustomConfig: true }) } } }
      : null),
  });
  app.server.snapshot = fixture({ hasCustomConfig: true });
  await app.open();
  const expected = {
    kind: "Info",
    title: "Saved, but overridden here",
    body: "Project or plugin settings override: Preflight, safety/no-truncation, Secret redaction",
  };
  await app.press("budget-preset-2");
  assert.deepEqual(app.toasts, [expected]);
  await app.press("controls-defaults");
  assert.deepEqual(app.toasts, [expected, expected]);
});

test("the reload notice follows snapshot.restartRequired across refreshes", async () => {
  const app = await bootConfigurable({ snapshot: hooked({ restartRequired: true }) });
  const notice = () => byKey(app.render(), "hooks-restart");
  assert.ok(notice(), "hooks can be registered while a restart is still required");
  await app.press("refresh");
  assert.ok(notice());
  app.server.snapshot = hooked({ restartRequired: false });
  await app.press("refresh");
  assert.equal(notice(), undefined);

  const older = await bootConfigurable({ restartRequired: true });
  await older.press("budget-preset-2");
  await older.press("refresh");
  assert.ok(byKey(older.render(), "hooks-restart"), "a configure result survives a snapshot without the field");

  const format = createVm().load("./format");
  assert.equal(format.normalizeSnapshot(fixture()).restartRequired, false);
  assert.equal(format.normalizeSnapshot(fixture({ hooksRegistered: { preflight: false } })).restartRequired, true);
});

test("new controls are Handler-wrapped in view and edit mode, in both languages and widths", async () => {
  for (const locale of ["en", "tr"]) {
    const app = await bootConfigurable({ locale });
    const check = () => {
      for (const width of [360, 960]) {
        for (const node of findAll(app.render(width), (n) => n.props.onPress || n.props.onChange)) {
          assert.ok(app.handlers.has(node.props.onPress ?? node.props.onChange), node.props.key);
        }
      }
    };
    await app.press("rules-head");
    check();
    await app.press("rules-edit");
    check();
  }
});
