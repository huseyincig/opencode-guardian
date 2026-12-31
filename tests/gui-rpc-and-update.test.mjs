import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGuardianUpdateManager } from "../dist/plugin-update.js";
import Guardian, { BUILTIN_RULES, recordGuardianEvent, registerMeshPeer } from "../dist/index.js";
import { applyGuardianConfigUpdate } from "../dist/config-writer.js";
import {
  GUARDIAN_INTERVENTION_RPC_DEFINITION,
  GUARDIAN_INTERVENTION_RPC_ID,
} from "../dist/intervention-rpc.js";

function temporaryDirectory(t, prefix) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const registryResponse = (version) => async () =>
  new Response(JSON.stringify({ name: "opencode-guardian", version }));

function updateFixture(t, { npm = true, current = "0.19.0", latest = "0.20.0", ...deps } = {}) {
  const root = temporaryDirectory(t, "guardian-update-");
  const packageRoot = npm
    ? path.join(root, "cache", "node_modules", "opencode-guardian")
    : path.join(root, "checkout");
  write(path.join(packageRoot, "package.json"), JSON.stringify({ version: current }));
  const directory = path.join(root, "workspace");
  fs.mkdirSync(path.join(directory, ".git"), { recursive: true });
  const cli = path.join(root, "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
  write(cli, "fixture");
  fs.chmodSync(cli, 0o755);
  const calls = [];
  const env = {
    HOME: path.join(root, "home"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    PATH: path.dirname(cli),
    NPM_TOKEN: "fixture-token",
    OPENAI_API_KEY: "fixture-key",
    DATABASE_URL: "postgres://user:fixture@localhost/db",
    OPENCODE_PASSWORD: "fixture-password",
    OPENCODE_SERVER_PASSWORD: "fixture-server-password",
  };
  const runCli = async (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: args[0] === "--version" ? "2.7.0\n" : "", stderr: "" };
  };
  const manager = createGuardianUpdateManager({
    packageRoot,
    directory,
    env,
    runCli,
    fetcher: registryResponse(latest),
    ...deps,
  });
  return { manager, root, directory, packageRoot, cli, calls, env };
}

describe("Guardian plugin update manager", () => {
  test("source install never claims an available update", async (t) => {
    const { manager, calls } = updateFixture(t, { npm: false });
    const status = await manager.getStatus();
    assert.equal(status.installKind, "source");
    assert.equal(status.updateAvailable, false);
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "unsupported");
    assert.equal(calls.length, 0);
  });

  test("npm install reports a newer stable release", async (t) => {
    const { manager } = updateFixture(t);
    const status = await manager.getStatus();
    assert.equal(status.installKind, "npm");
    assert.equal(status.current, "0.19.0");
    assert.equal(status.latest, "0.20.0");
    assert.equal(status.updateAvailable, true);
    assert.equal("pinnedSpec" in status, false);
    assert.ok(status.checkedAt);
  });

  test("a newer prerelease install is not downgraded", async (t) => {
    const { manager } = updateFixture(t, { current: "0.21.0-beta.1" });
    assert.equal((await manager.getStatus()).updateAvailable, false);
  });

  test("pinned spec in workspace JSONC is respected", async (t) => {
    const { manager, directory, calls } = updateFixture(t);
    write(path.join(directory, "opencode.jsonc"),
      '{\n // pinned\n "plugins": [{ "package": "opencode-guardian@0.19.0" }],\n}');
    assert.equal((await manager.getStatus()).pinnedSpec, "opencode-guardian@0.19.0");
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "pinned");
    assert.equal(calls.length, 0);
  });

  test("pinned spec from the host plugin list is respected", async (t) => {
    const { manager } = updateFixture(t, {
      listPlugins: async () => ({
        data: [{ id: "opencode-guardian", source: { type: "package", target: "opencode-guardian@0.19.0" } }],
      }),
    });
    assert.equal((await manager.getStatus()).pinnedSpec, "opencode-guardian@0.19.0");
  });

  test("confirmation must be exactly true", async (t) => {
    const { manager, calls } = updateFixture(t);
    for (const confirm of [false, undefined, "true", 1]) {
      const result = await manager.applyUpdate({ confirm });
      assert.equal(result.ok, false);
      assert.equal(result.status, "failed");
    }
    assert.equal(calls.length, 0);
  });

  test("concurrent updates are locked process-wide", async (t) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const first = updateFixture(t, {
      runCli: async (_command, args) => {
        if (args[0] !== "--version") await gate;
        return { code: 0, stdout: "2.7.0", stderr: "" };
      },
    });
    const second = updateFixture(t);
    const running = first.manager.applyUpdate({ confirm: true });
    const blocked = await second.manager.applyUpdate({ confirm: true });
    assert.equal(blocked.status, "in_progress");
    assert.equal(blocked.ok, false);
    release();
    assert.equal((await running).status, "updated");
    assert.equal((await second.manager.applyUpdate({ confirm: true })).status, "updated");
  });

  test("successful update requires restart and strips secret environment variables", async (t) => {
    const { manager, calls, cli } = updateFixture(t);
    const result = await manager.applyUpdate({ confirm: true });
    assert.equal(result.status, "updated");
    assert.equal(result.restartRequired, true);
    const update = calls.at(-1);
    assert.equal(update.command, cli);
    assert.deepEqual(update.args, ["plugin", "update", "opencode-guardian"]);
    assert.equal(update.options.timeoutMs, 120_000);
    for (const name of ["NPM_TOKEN", "OPENAI_API_KEY", "DATABASE_URL"]) {
      assert.equal(name in update.options.env, false, name);
    }
    assert.equal(update.options.env.OPENCODE_PASSWORD, "fixture-password");
    assert.equal(update.options.env.OPENCODE_SERVER_PASSWORD, "fixture-server-password");
    const status = await manager.getStatus();
    assert.equal(status.restartRequired, true);
    assert.equal(status.updateAvailable, false);
  });

  test("child environment is an explicit allowlist", async (t) => {
    const { manager, calls, env } = updateFixture(t);
    Object.assign(env, {
      DB_PASS: "fixture", GH_PAT: "fixture", SENTRY_DSN: "fixture",
      LC_ALL: "C", https_proxy: "http://proxy.invalid", OPENCODE_SERVER_URL: "http://localhost:1",
    });
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "updated");
    assert.equal(calls.length, 2);
    for (const call of calls) {
      for (const name of ["DB_PASS", "GH_PAT", "SENTRY_DSN"]) {
        assert.equal(name in call.options.env, false, name);
      }
      for (const name of ["PATH", "HOME", "LC_ALL", "https_proxy", "OPENCODE_SERVER_URL"]) {
        assert.equal(call.options.env[name], env[name], name);
      }
    }
    assert.equal(calls[0].options.cwd, os.tmpdir());
  });

  test("binaries elsewhere in the enclosing git repository are never executed", async (t) => {
    const { manager, root, env, calls } = updateFixture(t);
    const repository = path.join(root, "repository");
    const workspace = path.join(repository, "packages", "app");
    fs.mkdirSync(path.join(repository, ".git"), { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    const local = path.join(repository, "tools", process.platform === "win32" ? "opencode.exe" : "opencode");
    write(local, "fixture");
    fs.chmodSync(local, 0o755);
    env.PATH = path.dirname(local);
    assert.equal((await manager.applyUpdate({ confirm: true, directory: workspace })).status, "failed");
    assert.equal(calls.length, 0);
  });

  test("install detection is cached for 30 seconds unless refreshed", async (t) => {
    let time = 1_000_000;
    let listed = 0;
    const { manager } = updateFixture(t, {
      now: () => time,
      listPlugins: async () => { listed++; return { data: [] }; },
    });
    await manager.getStatus();
    time += 29_000;
    await manager.getStatus();
    assert.equal(listed, 1);
    await manager.getStatus({ refresh: true });
    assert.equal(listed, 2);
    time += 30_000;
    await manager.getStatus();
    assert.equal(listed, 3);
  });

  test("the host-reported version verifies the update", async (t) => {
    for (const [after, expected] of [["0.19.0", "failed"], ["0.20.0", "updated"]]) {
      let version = "0.19.0";
      const { manager } = updateFixture(t, {
        listPlugins: async () => ({
          data: [{ id: "opencode-guardian", source: { type: "package", target: "opencode-guardian", version } }],
        }),
        runCli: async (_command, args) => {
          if (args[0] !== "--version") version = after;
          return { code: 0, stdout: "2.7.0", stderr: "" };
        },
      });
      const result = await manager.applyUpdate({ confirm: true });
      assert.equal(result.status, expected);
      assert.equal(result.restartRequired === true, expected === "updated");
    }
  });

  test("workspace-local binaries are never executed", async (t) => {
    const { manager, directory, env, calls } = updateFixture(t);
    const local = path.join(directory, "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
    write(local, "fixture");
    fs.chmodSync(local, 0o755);
    env.PATH = path.dirname(local);
    const result = await manager.applyUpdate({ confirm: true });
    assert.equal(result.status, "failed");
    assert.equal(calls.length, 0);
  });

  test("CLI failures never leak raw output", async (t) => {
    const { manager } = updateFixture(t, {
      runCli: async (_command, args) => args[0] === "--version"
        ? { code: 0, stdout: "2.7.0", stderr: "" }
        : { code: 1, stdout: "stdout-marker", stderr: "EACCES /private/stderr-marker" },
    });
    const result = await manager.applyUpdate({ confirm: true });
    assert.equal(result.status, "failed");
    assert.doesNotMatch(JSON.stringify(result), /marker/);
    assert.equal(result.command, "opencode plugin update opencode-guardian");
  });

  test("v1 CLI is rejected", async (t) => {
    const { manager } = updateFixture(t, {
      runCli: async () => ({ code: 0, stdout: "1.4.0", stderr: "" }),
    });
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "failed");
  });

  test("registry failure is safe and cached for five minutes", async (t) => {
    let time = 1_000_000;
    let requests = 0;
    const { manager, calls } = updateFixture(t, {
      now: () => time,
      fetcher: async () => { requests++; throw new Error("offline"); },
    });
    const status = await manager.getStatus();
    assert.equal(status.updateAvailable, false);
    assert.equal("latest" in status, false);
    time += 4 * 60_000;
    await manager.getStatus();
    assert.equal(requests, 1);
    time += 2 * 60_000;
    await manager.getStatus();
    assert.equal(requests, 2);
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "failed");
    assert.equal(calls.length, 0);
  });

  test("success cache lasts six hours and manual refresh is debounced", async (t) => {
    let time = 1_000_000;
    let requests = 0;
    const { manager } = updateFixture(t, {
      now: () => time,
      fetcher: async () => { requests++; return registryResponse("0.20.0")(); },
    });
    await manager.getStatus();
    time += 10_000;
    await manager.getStatus({ refresh: true });
    assert.equal(requests, 1);
    time += 30_000;
    await manager.getStatus();
    assert.equal(requests, 1);
    await manager.getStatus({ refresh: true });
    assert.equal(requests, 2);
    time += 6 * 60 * 60_000;
    await manager.getStatus();
    assert.equal(requests, 3);
  });

  test("oversized and prerelease registry answers are ignored", async (t) => {
    for (const fetcher of [
      async () => new Response("x".repeat(256 * 1024 + 1)),
      registryResponse("0.20.0-rc.1"),
    ]) {
      const { manager } = updateFixture(t, { fetcher });
      const status = await manager.getStatus();
      assert.equal(status.updateAvailable, false);
      assert.equal("latest" in status, false);
    }
  });

  test("an aborted signal prevents network access and updates", async (t) => {
    const { manager, calls } = updateFixture(t, {
      signal: AbortSignal.abort(),
      fetcher: async () => assert.fail("must not fetch"),
    });
    assert.equal((await manager.getStatus()).updateAvailable, false);
    assert.equal((await manager.applyUpdate({ confirm: true })).status, "failed");
    assert.equal(calls.length, 0);
  });
});

describe("Guardian configuration writer", () => {
  const ruleIds = new Set(Object.keys(BUILTIN_RULES));

  function writerFixture(t, initial) {
    const directory = temporaryDirectory(t, "guardian-config-");
    const file = path.join(directory, "opencode-guardian.json");
    if (initial) write(file, JSON.stringify(initial));
    const apply = (patch) => applyGuardianConfigUpdate(file, patch, ruleIds);
    const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
    return { directory, file, apply, read };
  }

  const existing = {
    allowProjectOverrides: false,
    updateNotice: { enabled: false },
    custom: 1,
    secrets: { extraPatterns: ["x"] },
    preflight: { extraPatterns: ["y"] },
    telemetry: { maxBytes: 1024 },
    rules: { "discipline/no-evasion": "warn", "discipline/no-apology": { severity: "off", exceptions: ["a"] } },
  };

  test("partial updates merge and preserve unrelated keys", (t) => {
    const { directory, apply, read } = writerFixture(t, existing);
    assert.equal(apply({ rules: { "discipline/no-evasion": "error", "discipline/no-apology": "warn" } }).changed, true);
    assert.deepEqual(read().rules, { "discipline/no-apology": { severity: "warn", exceptions: ["a"] } });
    apply({ secretsEnabled: false, preflightMode: "strict", remediationBudget: 0, telemetryLevel: "off" });
    let config = read();
    assert.deepEqual(config.secrets, { extraPatterns: ["x"], enabled: false });
    assert.deepEqual(config.preflight, { extraPatterns: ["y"], enabled: true, mode: "strict" });
    assert.deepEqual(config.telemetry, { maxBytes: 1024, enabled: false });
    assert.equal(config.remediationBudget, 0);
    apply({ preflightMode: "disabled", telemetryLevel: "all" });
    config = read();
    assert.deepEqual(config.preflight, { extraPatterns: ["y"], enabled: false });
    assert.deepEqual(config.telemetry, { maxBytes: 1024, enabled: true, level: "all" });

    assert.equal(apply({ resetDefaults: true }).ok, true);
    config = read();
    assert.equal("rules" in config, false);
    assert.equal(config.allowProjectOverrides, false);
    assert.deepEqual(config.updateNotice, { enabled: false });
    assert.equal(config.custom, 1);
    assert.deepEqual(config.secrets, { extraPatterns: ["x"], enabled: true });
    assert.deepEqual(config.preflight, { extraPatterns: ["y"], enabled: false });
    assert.equal(config.remediationBudget, 1);
    assert.deepEqual(config.telemetry, { maxBytes: 1024, enabled: true, level: "violations" });
    assert.deepEqual(fs.readdirSync(directory), ["opencode-guardian.json"]);
  });

  test("invalid patches are rejected without writing", (t) => {
    const { file, apply } = writerFixture(t);
    for (const patch of [
      { rules: { "unknown/rule": "off" } },
      { rules: JSON.parse('{"__proto__":"off"}') },
      { rules: { constructor: "off" } },
      { rules: { prototype: "off" } },
      { secretsEnabled: "no" },
      { preflightMode: "loose" },
      { remediationBudget: 1.5 },
      { telemetryLevel: "debug" },
    ]) {
      assert.equal(apply(patch).ok, false, JSON.stringify(patch));
    }
    assert.equal(fs.existsSync(file), false);
  });

  test("symlinked and malformed targets are refused", (t) => {
    const { directory, file, apply } = writerFixture(t);
    const target = path.join(directory, "elsewhere.json");
    write(target, "{}");
    fs.symlinkSync(target, file);
    assert.equal(apply({ remediationBudget: 2 }).ok, false);
    assert.equal(fs.readFileSync(target, "utf8"), "{}");
    fs.rmSync(file);
    write(file, "{ broken");
    assert.equal(apply({ remediationBudget: 2 }).ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), "{ broken");
    assert.deepEqual(fs.readdirSync(directory).sort(), ["elsewhere.json", "opencode-guardian.json"]);
  });

  test("legacy settings carry over and .opencode directories are never written", (t) => {
    const { directory, apply, read } = writerFixture(t);
    write(path.join(directory, "opencode-guard.json"), JSON.stringify({ custom: 2 }));
    assert.equal(apply({ remediationBudget: 2 }).ok, true);
    assert.deepEqual(read(), { custom: 2, remediationBudget: 2 });
    const local = path.join(directory, ".opencode", "opencode-guardian.json");
    assert.equal(applyGuardianConfigUpdate(local, { remediationBudget: 2 }, ruleIds).ok, false);
    assert.equal(fs.existsSync(local), false);
    assert.equal(fs.existsSync(path.dirname(local)), false);
  });
});

describe("Guardian GUI RPC", () => {
  async function server(t, config, fetcher = registryResponse("99.0.0")) {
    const directory = temporaryDirectory(t, "guardian-gui-rpc-");
    write(path.join(directory, "opencode-guardian.json"), JSON.stringify(config));
    const previous = process.env.OPENCODE_GUARDIAN_STATE_DIR;
    process.env.OPENCODE_GUARDIAN_STATE_DIR = path.join(directory, "state");
    const fetchMock = t.mock.method(globalThis, "fetch", fetcher);
    let handlers;
    let beforeTool;
    let afterTool;
    const dispose = await Guardian.setup({
      location: { directory },
      options: {},
      event: {
        subscribe: ({ signal }) => (async function* () {
          await new Promise((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", resolve, { once: true });
          });
        })(),
      },
      plugin: { list: async () => ({ data: [] }) },
      rpc: {
        register: async (definition, registered) => {
          if (definition.id === GUARDIAN_INTERVENTION_RPC_ID) handlers = registered;
          return { dispose() {} };
        },
      },
      session: {
        get: async () => ({ location: { directory } }),
        context: async () => [],
        synthetic: async () => {},
        hook: async () => ({ dispose() {} }),
      },
      tool: {
        hook: async (name, callback) => {
          if (name === "execute.before") beforeTool = callback;
          if (name === "execute.after") afterTool = callback;
          return { dispose() {} };
        },
      },
    });
    t.after(async () => {
      await dispose?.();
      if (previous === undefined) delete process.env.OPENCODE_GUARDIAN_STATE_DIR;
      else process.env.OPENCODE_GUARDIAN_STATE_DIR = previous;
    });
    return { directory, handlers, beforeTool, afterTool, fetchMock };
  }

  function isolatedGlobalConfig(t) {
    const root = temporaryDirectory(t, "guardian-global-");
    const previous = {
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
    };
    process.env.XDG_CONFIG_HOME = root;
    delete process.env.OPENCODE_CONFIG_DIR;
    t.after(() => {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    return path.join(root, "opencode", "opencode-guardian.json");
  }

  const config = {
    preflight: { enabled: true, mode: "critical" },
    secrets: { enabled: false },
    rules: { "discipline/no-apology": "warn" },
  };

  test("definition keeps existing methods and adds snapshot, update and configure", () => {
    assert.deepEqual(Object.keys(GUARDIAN_INTERVENTION_RPC_DEFINITION.methods),
      ["latest", "clear", "status", "reset", "snapshot", "update", "configure"]);
  });

  test("snapshot reports default severities, mesh peers, hooks and custom configuration", async (t) => {
    isolatedGlobalConfig(t);
    const { directory, handlers } = await server(t, {});
    for (const id of ["zeta-peer", "alpha-peer", "alpha-peer"]) {
      t.after(registerMeshPeer({ id, directory }));
    }
    const { snapshot } = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal(snapshot.hasCustomConfig, false);
    assert.deepEqual(snapshot.hooksRegistered, { preflight: true, secrets: true });
    assert.equal(snapshot.rules.find((rule) => rule.id === "safety/destructive-operations").defaultSeverity, "warn");
    assert.deepEqual(snapshot.mesh.peers.filter((id) => id.endsWith("-peer")), ["alpha-peer", "zeta-peer"]);
  });

  test("configure applies rule, budget and secret changes to the running session", async (t) => {
    const globalPath = isolatedGlobalConfig(t);
    const { directory, handlers, afterTool } = await server(t, {});
    const token = ["ghp", "AbCd1234EfGh5678IjKl9012MnOp3456QrSt"].join("_");
    const runTool = async (id) => {
      const event = {
        sessionID: "gui-session", id, tool: "read", status: "completed", input: {},
        result: { output: `value ${token}`, content: `value ${token}`, metadata: {} },
      };
      await afterTool(event);
      return JSON.stringify(event.result);
    };
    assert.equal((await runTool("call-1")).includes(token), false);

    const off = await handlers.configure({
      directory, secretsEnabled: false, remediationBudget: 3, rules: { "discipline/no-apology": "off" },
    });
    assert.equal(off.ok, true);
    assert.equal(off.restartRequired, false);
    assert.equal(off.snapshot.sessionID, "guardian-gui");
    assert.equal(off.snapshot.secretsEnabled, false);
    assert.equal(off.snapshot.remediationBudget, 3);
    assert.equal(off.snapshot.hasCustomConfig, true);
    assert.equal(off.snapshot.rules.find((rule) => rule.id === "discipline/no-apology").severity, "off");
    assert.equal((await runTool("call-2")).includes(token), true);

    const on = await handlers.configure({ directory, secretsEnabled: true });
    assert.equal(on.restartRequired, false);
    assert.equal((await runTool("call-3")).includes(token), false);
    assert.equal(JSON.parse(fs.readFileSync(globalPath, "utf8")).remediationBudget, 3);
    assert.equal(fs.existsSync(path.join(directory, ".opencode")), false);
  });

  test("configure enforces preflight live without asking for a restart", async (t) => {
    isolatedGlobalConfig(t);
    const { directory, handlers, beforeTool } = await server(t, {});
    const call = { sessionID: "gui-session", id: "call-1", tool: "bash", input: { command: "rm -rf ./fixture" } };
    await beforeTool(call);
    const result = await handlers.configure({ directory, preflightMode: "critical" });
    assert.equal(result.ok, true);
    assert.equal(result.restartRequired, false);
    assert.equal(result.snapshot.restartRequired, false);
    assert.deepEqual(result.overridden, []);
    await assert.rejects(beforeTool({ ...call, id: "call-2" }));
  });

  test("configure reports settings that still differ from defaults after a reset", async (t) => {
    isolatedGlobalConfig(t);
    const { directory, handlers } = await server(t, { remediationBudget: 4, rules: { "discipline/no-apology": "warn" } });
    const result = await handlers.configure({ directory, resetDefaults: true });
    assert.equal(result.ok, true);
    assert.deepEqual(result.overridden, ["discipline/no-apology", "remediationBudget"]);
  });

  test("project-local installs cannot modify global settings", async (t) => {
    const globalPath = isolatedGlobalConfig(t);
    const { directory, handlers } = await server(t, {});
    fs.mkdirSync(path.join(directory, ".opencode", "plugins", "opencode-guardian"), { recursive: true });
    const result = await handlers.configure({ directory, secretsEnabled: false });
    assert.deepEqual(result, {
      ok: false,
      restartRequired: false,
      message: "Project-local Guardian installs cannot modify global user settings.",
    });
    assert.equal(fs.existsSync(globalPath), false);
  });

  test("saving global settings does not widen a project-only install's scope", async (t) => {
    const globalPath = isolatedGlobalConfig(t);
    const { directory, handlers } = await server(t, {});
    write(path.join(directory, "opencode.json"), JSON.stringify({ plugin: ["opencode-guardian"] }));
    const unrelated = temporaryDirectory(t, "guardian-unrelated-");
    assert.equal((await handlers.configure({ directory: unrelated, remediationBudget: 2 })).ok, false);
    assert.equal((await handlers.configure({ directory, remediationBudget: 2 })).ok, true);
    assert.equal(fs.existsSync(globalPath), true);
    assert.equal((await handlers.configure({ directory: unrelated, remediationBudget: 3 })).ok, false);
  });

  test("snapshot brings live hooks up to date with configuration edited on disk", async (t) => {
    const globalPath = isolatedGlobalConfig(t);
    const { directory, handlers, afterTool } = await server(t, {});
    const token = ["ghp", "AbCd1234EfGh5678IjKl9012MnOp3456QrSt"].join("_");
    for (const [id, enabled] of [["call-1", false], ["call-2", true]]) {
      fs.mkdirSync(path.dirname(globalPath), { recursive: true });
      write(globalPath, JSON.stringify({ secrets: { enabled } }));
      const { snapshot } = await handlers.snapshot({ sessionID: "gui-session", directory });
      assert.equal(snapshot.secretsEnabled, enabled);
      const event = {
        sessionID: "gui-session", id, tool: "read", status: "completed", input: {},
        result: { output: `value ${token}`, content: `value ${token}`, metadata: {} },
      };
      await afterTool(event);
      assert.equal(JSON.stringify(event.result).includes(token), !enabled);
    }
  });

  test("configure rejects invalid input and out-of-scope directories without writing", async (t) => {
    const globalPath = isolatedGlobalConfig(t);
    const { directory, handlers } = await server(t, {});
    const outside = temporaryDirectory(t, "guardian-outside-");
    for (const input of [
      { directory: outside, remediationBudget: 2 },
      { directory, remediationBudget: 6 },
      { directory, rules: { "unknown/rule": "off" } },
      { directory, unexpected: true },
    ]) {
      const result = await handlers.configure(input);
      assert.equal(result.ok, false);
      assert.equal(result.restartRequired, false);
    }
    assert.equal(fs.existsSync(globalPath), false);
  });

  test("snapshot reports configuration, statistics, rules, intervention, mesh and update state", async (t) => {
    const { directory, handlers, beforeTool } = await server(t, config);
    await assert.rejects(beforeTool({
      sessionID: "gui-session", id: "call-1", tool: "bash", input: { command: "rm -rf ./fixture" },
    }));
    recordGuardianEvent({ kind: "post-warning", rules: ["discipline/no-apology"] }, directory);

    const result = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal(result.ok, true);
    const { snapshot } = result;
    assert.equal(snapshot.sessionID, "gui-session");
    assert.equal(snapshot.configValid, true);
    assert.equal(snapshot.enabled, true);
    assert.equal(snapshot.protectionMode, "critical");
    assert.equal(snapshot.preflightMode, "critical");
    assert.equal(snapshot.preflightState, "active");
    assert.equal(snapshot.secretsEnabled, false);
    assert.equal(snapshot.telemetryLevel, "violations");
    assert.equal(snapshot.intervention.active, true);
    assert.equal(snapshot.stats.blocked, 1);
    assert.equal(snapshot.stats.warnings, 1);
    assert.equal(snapshot.stats.lastKind, "post-warning");
    assert.ok(snapshot.stats.lastAt);
    assert.equal(snapshot.rules.length, 13);
    assert.deepEqual(snapshot.rules.map((rule) => rule.id), Object.keys(BUILTIN_RULES));
    assert.deepEqual(snapshot.rules.find((rule) => rule.id === "discipline/no-apology"),
      { id: "discipline/no-apology", severity: "warn", defaultSeverity: "error", isOverride: true, recentHits: 1 });
    assert.equal(snapshot.recentActivity[0].kind, "post-warning");
    assert.equal(snapshot.mesh.protocol, "hi-mesh");
    assert.equal(snapshot.mesh.wireMajor, 1);
    assert.equal(snapshot.mesh.revision, "1.0.0");
    assert.equal(typeof snapshot.mesh.peerCount, "number");
    assert.equal(snapshot.pluginUpdate.installKind, "source");
    assert.equal(snapshot.pluginUpdate.updateAvailable, false);
    assert.equal(snapshot.version, snapshot.pluginUpdate.current);
  });

  test("disabled update notice skips the registry unless refreshed", async (t) => {
    const { directory, handlers, fetchMock } = await server(t, { ...config, updateNotice: { enabled: false } });
    const quiet = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal("latest" in quiet.snapshot.pluginUpdate, false);
    const refreshed = await handlers.snapshot({ sessionID: "gui-session", directory, refresh: true });
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(refreshed.snapshot.pluginUpdate.latest, "99.0.0");
  });

  test("snapshot does not wait for the registry and serves the result once cached", async (t) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { directory, handlers, fetchMock } = await server(t, config, async () => {
      await gate;
      return registryResponse("99.0.0")();
    });
    const first = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal("latest" in first.snapshot.pluginUpdate, false);
    assert.equal(fetchMock.mock.callCount(), 1);
    release();
    let latest;
    for (let attempt = 0; attempt < 100 && !latest; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      latest = (await handlers.snapshot({ sessionID: "gui-session", directory })).snapshot.pluginUpdate.latest;
    }
    assert.equal(latest, "99.0.0");
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  test("live preflight hooks report active while telemetry is off", async (t) => {
    const { directory, handlers } = await server(t, { ...config, telemetry: { level: "off" } });
    const { snapshot } = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal(snapshot.telemetryLevel, "off");
    assert.equal(snapshot.preflightState, "active");
  });

  test("malformed configuration is reported without throwing", async (t) => {
    const { directory, handlers } = await server(t, config);
    write(path.join(directory, "opencode-guardian.json"), "{ broken");
    const result = await handlers.snapshot({ sessionID: "gui-session", directory });
    assert.equal(result.ok, true);
    assert.equal(result.snapshot.configValid, false);
  });

  test("update requires confirmation and refuses a source checkout", async (t) => {
    const { directory, handlers } = await server(t, config);
    assert.equal((await handlers.update({ confirm: false, directory })).status, "failed");
    const result = await handlers.update({ confirm: true, directory });
    assert.equal(result.ok, false);
    assert.equal(result.status, "unsupported");
  });

  test("existing latest, clear, status and reset behavior is unchanged", async (t) => {
    const { directory, handlers, beforeTool } = await server(t, config);
    const sessionID = "gui-session";
    assert.equal((await handlers.latest({ sessionID })).active, false);
    await assert.rejects(beforeTool({
      sessionID, id: "call-1", tool: "bash", input: { command: "rm -rf ./fixture" },
    }));
    assert.equal((await handlers.latest({ sessionID })).active, true);
    assert.deepEqual(await handlers.clear({ sessionID }), { cleared: true });
    assert.equal((await handlers.latest({ sessionID })).active, false);
    const status = await handlers.status({ directory });
    assert.equal(status.ok, true);
    assert.equal(status.status.blocked, 1);
    const reset = await handlers.reset({ directory });
    assert.equal(reset.ok, true);
    assert.equal((await handlers.status({ directory })).status.blocked, 0);
  });
});
