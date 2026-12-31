import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import OpencodeGuardian, {
  GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD,
  GUARDIAN_INTERVENTION_RPC_METHOD,
  readGuardianStatus,
} from "../dist/index.js";
import TuiPlugin from "../dist/tui.js";

console.log("================================================================================");
console.log("     OPENCODE-GUARDIAN — LIVE OPENCODE V2 + BUN HOST ACCEPTANCE TEST SUITE");
console.log("================================================================================");

const repoDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-v2-live-"));
const oldStateDir = process.env.OPENCODE_GUARDIAN_STATE_DIR;
const oldConfigDir = process.env.OPENCODE_CONFIG_DIR;
process.env.OPENCODE_GUARDIAN_STATE_DIR = path.join(tmpRoot, "state");
process.env.OPENCODE_CONFIG_DIR = path.join(tmpRoot, "global-config");
fs.mkdirSync(process.env.OPENCODE_CONFIG_DIR, { recursive: true });

const cleanupTmp = () => {
  if (oldStateDir === undefined) delete process.env.OPENCODE_GUARDIAN_STATE_DIR;
  else process.env.OPENCODE_GUARDIAN_STATE_DIR = oldStateDir;
  if (oldConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = oldConfigDir;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
};

const findBinary = (name, fallbacks) =>
  [...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name)), ...fallbacks]
    .find((candidate) => fs.existsSync(candidate));

try {
  // 1. Packed Tarball Verification in Node & Bun
  console.log("\n[1] Packed Tarball Verification (Node + Bun)...");
  const packDir = path.join(tmpRoot, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  // `prepack` would delete and rebuild the repo's dist/; pack the built output as-is instead,
  // after checking that no source file is newer than what it compiled to.
  const staleSources = fs.readdirSync(path.join(repoDir, "src"), { recursive: true })
    .filter((rel) => rel.endsWith(".ts") && !rel.endsWith(".d.ts"))
    .filter((rel) => {
      const built = path.join(repoDir, "dist", rel.replace(/\.tsx?$/, ".js"));
      return fs.existsSync(built) &&
        fs.statSync(path.join(repoDir, "src", rel)).mtimeMs > fs.statSync(built).mtimeMs;
    });
  assert.deepEqual(staleSources, [], "dist/ is older than src/; run `npm run build` first");
  const packRes = spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", packDir], {
    cwd: repoDir,
    encoding: "utf8",
  });
  assert.equal(packRes.status, 0, `npm pack failed: ${packRes.stderr}`);
  const tgzName = packRes.stdout.trim().split("\n").pop();
  assert.ok(tgzName && tgzName.endsWith(".tgz"), `Unexpected tarball name: ${tgzName}`);
  const tgzPath = path.join(packDir, tgzName);

  const installDir = path.join(tmpRoot, "installed");
  fs.mkdirSync(installDir, { recursive: true });
  const tarRes = spawnSync("tar", ["-xzf", tgzPath, "-C", installDir], { encoding: "utf8" });
  assert.equal(tarRes.status, 0, `tar extract failed: ${tarRes.stderr}`);
  const pkgRoot = path.join(installDir, "package");
  fs.symlinkSync(path.join(repoDir, "node_modules"), path.join(pkgRoot, "node_modules"), "dir");

  for (const file of ["plugin.toml", "init.js", "views.js", "format.js", "locales/en.json", "locales/tr.json"]) {
    assert.ok(fs.existsSync(path.join(pkgRoot, "gui-experimental", file)), `Packed tarball is missing gui-experimental/${file}`);
  }
  const packedManifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
  assert.equal(packedManifest.exports["./gui-experimental"], "./gui-experimental/plugin.toml");
  console.log("    ✓ Packed Desktop GUI plugin files and './gui-experimental' export verified");

  const importProbe = `
    import server, { OpencodeGuardian } from "${pkgRoot}/dist/index.js";
    import tui from "${pkgRoot}/dist/tui.js";
    import * as rpc from "${pkgRoot}/dist/intervention-rpc.js";
    import pkgMain from "opencode-guardian";
    import pkgTui from "opencode-guardian/tui";
    import * as pkgRpc from "opencode-guardian/rpc";
    if (server.server !== undefined) throw new Error("V1 server export must be undefined");
    if (tui.tui !== undefined) throw new Error("V1 tui export must be undefined");
    if (!pkgMain.setup || !pkgTui.setup || !pkgRpc.GUARDIAN_INTERVENTION_RPC_DEFINITION) {
      throw new Error("Missing V2 exports");
    }
    if (server !== OpencodeGuardian) throw new Error("Default export mismatch");
    const bridge = await import("${pkgRoot}/dist/bridge.js");
    if (bridge.MESH_VERSION !== 1) throw new Error("MESH_VERSION must be 1");
    if (bridge.BRIDGE_REVISION !== "1.0.0") throw new Error("BRIDGE_REVISION must be 1.0.0");
    if (bridge.MESH_SYMBOL !== Symbol.for("opencode.mesh.v1")) throw new Error("MESH_SYMBOL mismatch");
    console.log("EXPORTS_OK");
  `;
  fs.writeFileSync(path.join(pkgRoot, "probe-imports.mjs"), importProbe);

  const nodeImport = spawnSync(process.execPath, [path.join(pkgRoot, "probe-imports.mjs")], {
    cwd: pkgRoot,
    encoding: "utf8",
  });
  assert.equal(nodeImport.status, 0, `Node packed import failed: ${nodeImport.stderr}`);
  assert.match(nodeImport.stdout, /EXPORTS_OK/);
  console.log(`    ✓ Node (${process.version}) packed '.', './tui', './rpc' & dist/bridge.js imports verified`);

  const bunBin = findBinary("bun", [path.join(os.homedir(), ".bun/bin/bun"), "/usr/local/bin/bun"]);
  assert.ok(bunBin, "Bun binary not found on PATH or in standard locations");
  const bunImport = spawnSync(bunBin, [path.join(pkgRoot, "probe-imports.mjs")], {
    cwd: pkgRoot,
    encoding: "utf8",
  });
  assert.equal(bunImport.status, 0, `Bun packed import failed: ${bunImport.stderr}`);
  assert.match(bunImport.stdout, /EXPORTS_OK/);
  console.log("    ✓ Bun packed '.', './tui', './rpc' & dist/bridge.js imports verified");

  // 2. Full V2 Server Hook Set, Preflight, Redaction, Post-Turn Remediation, RPC & Telemetry
  console.log("\n[2] V2 Server setup(ctx) Full Hook Set & Lifecycle...");
  const projectDir = path.join(tmpRoot, "project-v2");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, "opencode-guardian.json"), JSON.stringify({
    enabled: true,
    preflight: { enabled: true },
    telemetry: { level: "violations" },
    updateNotice: { enabled: false },
  }));

  const registeredHooks = new Map();
  const rpcHandlers = {};
  const synthetics = [];
  const eventQueue = [];
  let wakeEvent = null;
  const pushEvent = async (ev) => {
    eventQueue.push(ev);
    wakeEvent?.();
    await new Promise((r) => setImmediate(r));
  };

  let turnMode = "violation";
  const v2Host = {
    location: { directory: projectDir },
    event: {
      subscribe({ signal }) {
        return (async function* () {
          while (!signal.aborted) {
            if (!eventQueue.length) {
              await new Promise((resolve) => { wakeEvent = resolve; });
            }
            const next = eventQueue.shift();
            if (next === null) break;
            if (next) yield next;
          }
        })();
      },
    },
    session: {
      async get({ sessionID }) {
        return { id: sessionID, parentID: undefined, location: { directory: projectDir } };
      },
      async context() {
        if (turnMode === "clean") {
          return [
            { id: "u2", type: "user", text: "Explain the architecture." },
            { id: "a2", type: "assistant", content: [{ type: "text", text: "The architecture uses V2 hooks cleanly." }] },
          ];
        }
        return [
          { id: "u1", type: "user", text: "Fix the bug." },
          { id: "a1", type: "assistant", content: [{ type: "text", text: "The test failure is unrelated to this change." }] },
        ];
      },
      async synthetic(req) {
        synthetics.push(req);
        return { id: "syn-1" };
      },
      async wait() { return { status: "idle" }; },
      async hook(kind, cb) {
        const list = registeredHooks.get(`session.${kind}`) ?? [];
        list.push(cb);
        registeredHooks.set(`session.${kind}`, list);
        return { dispose() { list.splice(list.indexOf(cb), 1); } };
      },
    },
    tool: {
      async hook(kind, cb) {
        const list = registeredHooks.get(`tool.${kind}`) ?? [];
        list.push(cb);
        registeredHooks.set(`tool.${kind}`, list);
        return { dispose() { list.splice(list.indexOf(cb), 1); } };
      },
    },
    shell: {
      async hook(kind, cb) {
        const list = registeredHooks.get(`shell.${kind}`) ?? [];
        list.push(cb);
        registeredHooks.set(`shell.${kind}`, list);
        return { dispose() { list.splice(list.indexOf(cb), 1); } };
      },
    },
    rpc: {
      async register(_def, handlers) {
        Object.assign(rpcHandlers, handlers);
        return { dispose() {} };
      },
    },
  };

  const cleanup = await OpencodeGuardian.setup(v2Host);
  assert.equal(typeof cleanup, "function");

  const expectedHooks = [
    "session.prompt",
    "session.context",
    "session.compaction",
    "session.generate",
    "session.title",
    "session.experimental.idle",
    "tool.execute.before",
    "tool.execute.after",
    "shell.create.before",
  ];
  for (const h of expectedHooks) {
    assert.ok((registeredHooks.get(h)?.length ?? 0) > 0, `Missing hook: ${h}`);
  }
  assert.equal(typeof rpcHandlers[GUARDIAN_INTERVENTION_RPC_METHOD], "function");
  assert.equal(typeof rpcHandlers[GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD], "function");
  console.log(`    ✓ ${registeredHooks.size} V2 hooks & RPC methods registered: ${[...registeredHooks.keys()].join(", ")}`);

  // Preflight blocking (tool.execute.before + shell.create.before)
  await assert.rejects(
    async () => {
      for (const cb of registeredHooks.get("tool.execute.before")) {
        await cb({ tool: "bash", sessionID: "s-live", id: "c1", input: { command: "rm -rf /" } });
      }
    },
    (e) => e.reason === "destructive-command"
  );
  await assert.rejects(
    async () => {
      for (const cb of registeredHooks.get("shell.create.before")) {
        await cb({ sessionID: "s-live", command: "rm -rf /" });
      }
    },
    (e) => e.reason === "destructive-command"
  );
  console.log("    ✓ Preflight blocks destructive commands in both tool.execute.before and shell.create.before");

  // Error & credentialed URL secret redaction (preserving non-credential port + @ query URLs)
  const secretToken = "sk-proj-abcdef1234567890abcdef1234567890";
  const errEv = {
    tool: "bash", sessionID: "s-live", id: "c2",
    input: { command: "curl" }, status: "error",
    error: new Error(`Auth Bearer ${secretToken} https://admin:DbPass99@db.internal:5432/app`),
  };
  for (const cb of registeredHooks.get("tool.execute.after")) {
    await cb(errEv);
  }
  assert.equal(errEv.error.message.includes(secretToken), false);
  assert.equal(errEv.error.message.includes("DbPass99"), false);
  const safeUrlEv = {
    tool: "read", sessionID: "s-live", id: "c2b",
    input: { filePath: "notes.txt" }, status: "completed",
    result: { output: "http://localhost:3000?email=alice@example.com" },
  };
  for (const cb of registeredHooks.get("tool.execute.after")) {
    await cb(safeUrlEv);
  }
  assert.equal(safeUrlEv.result.output, "http://localhost:3000?email=alice@example.com");
  console.log("    ✓ Error & credentialed URL secret redaction verified (normal port+@ query URLs preserved)");

  // Post-turn remediation & RPC intervention active -> clean turn clears
  // OpenCode v2.4.1 emits session.execution.succeeded (not legacy session.idle).
  await pushEvent({ type: "session.execution.succeeded", data: { sessionID: "s-live" } });
  const hasRemediation = () => synthetics.some((s) => s.description === "OpenCode Guardian remediation");
  for (let i = 0; i < 60 && !hasRemediation(); i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(hasRemediation(), "Expected post-turn remediation on session.execution.succeeded");
  const snapActive = await rpcHandlers[GUARDIAN_INTERVENTION_RPC_METHOD]({ sessionID: "s-live" });
  assert.equal(snapActive.active, true);

  turnMode = "clean";
  await pushEvent({ type: "session.execution.succeeded", data: { sessionID: "s-live" } });
  for (let i = 0; i < 60; i++) {
    const s = await rpcHandlers[GUARDIAN_INTERVENTION_RPC_METHOD]({ sessionID: "s-live" });
    if (!s.active) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const snapCleared = await rpcHandlers[GUARDIAN_INTERVENTION_RPC_METHOD]({ sessionID: "s-live" });
  assert.equal(snapCleared.active, false, "Clean turn must clear RPC intervention");
  console.log("    ✓ Post-turn remediation & clean-turn RPC intervention clear verified");

  // Telemetry low-I/O check (violations suppresses benign preflight-allowed)
  for (const cb of registeredHooks.get("tool.execute.before")) {
    await cb({ tool: "bash", sessionID: "s-live", id: "c3", input: { command: "echo safe" } });
  }
  const statusViolations = readGuardianStatus(projectDir);
  assert.equal(statusViolations.blocked, 2);
  console.log("    ✓ Low-I/O telemetry (level: 'violations') verified");

  await pushEvent(null);
  await cleanup();
  console.log("    ✓ Clean server disposal verified");

  // 3. V2 TUI Verification
  console.log("\n[3] V2 TUI Verification (slots, 7 commands + /guardian, enabled: false)...");
  const tuiClaims = [];
  let layerFactory = null;
  const tuiCleanup = TuiPlugin.setup({
    location: { directory: projectDir },
    ui: {
      slot(claim) { tuiClaims.push(claim); return () => {}; },
      toast: { show() {} },
      dialog: { alert: async () => {}, confirm: async () => false },
    },
    keymap: { layer(factory) { layerFactory = factory; return () => {}; } },
    data: { on: () => () => {} },
  });
  assert.equal(typeof tuiCleanup, "function");
  const sidebarClaim = tuiClaims.find((c) => c.append === "sidebar.content");
  const composerClaim = tuiClaims.find((c) => c.append === "session.composer.top");
  assert.ok(sidebarClaim && sidebarClaim.replace === undefined, "sidebar.content must be additive");
  assert.ok(composerClaim && composerClaim.replace === undefined, "session.composer.top must be additive");
  const layerCommands = layerFactory().commands;
  assert.equal(layerCommands.length, 8, "Expected 7 guardian-* commands + 1 /guardian dispatcher");
  assert.ok(layerCommands.some((c) => c.slash?.name === "guardian"));
  tuiCleanup();

  const disabledDir = path.join(tmpRoot, "disabled-tui");
  fs.mkdirSync(disabledDir, { recursive: true });
  fs.writeFileSync(path.join(disabledDir, "opencode-guardian.json"), JSON.stringify({ enabled: false }));
  let disabledSlotCalled = false;
  const disabledTui = TuiPlugin.setup({
    location: { directory: disabledDir },
    ui: { slot() { disabledSlotCalled = true; return () => {}; } },
  });
  assert.equal(disabledTui, undefined);
  assert.equal(disabledSlotCalled, false);
  console.log("    ✓ V2 TUI additive slots, 7 commands + /guardian, and enabled: false verified");

  // 4. Real OpenCode V2 CLI Host Acceptance
  const ocBin = findBinary("opencode", ["/usr/bin/opencode", "/usr/local/bin/opencode"]);
  console.log(`\n[4] Real OpenCode V2 CLI Host Acceptance (${ocBin ?? "not found"})...`);
  assert.ok(ocBin, "OpenCode binary not found on PATH or in standard locations");
  const ocWorkspace = path.join(tmpRoot, "oc-workspace");
  fs.mkdirSync(ocWorkspace, { recursive: true });
  fs.writeFileSync(
    path.join(ocWorkspace, "opencode.json"),
    JSON.stringify({ plugins: [pathToFileURL(pkgRoot).href] }, null, 2)
  );
  // Keep the real CLI away from the user's global config, data and cache.
  const ocHome = path.join(tmpRoot, "oc-home");
  const ocEnv = {
    ...process.env,
    HOME: ocHome,
    XDG_CONFIG_HOME: path.join(ocHome, "config"),
    XDG_DATA_HOME: path.join(ocHome, "data"),
    XDG_STATE_HOME: path.join(ocHome, "state"),
    XDG_CACHE_HOME: path.join(ocHome, "cache"),
  };
  fs.mkdirSync(ocHome, { recursive: true });
  const runOpencode = (args) =>
    spawnSync(ocBin, args, { cwd: ocWorkspace, env: ocEnv, encoding: "utf8", timeout: 120_000 });

  const ocVer = runOpencode(["--version"]);
  assert.equal(ocVer.status, 0, `opencode --version failed: ${ocVer.error ?? ocVer.stderr}`);
  const ocVersionText = ocVer.stdout.trim();
  const [, major, minor] = ocVersionText.match(/(\d+)\.(\d+)\.\d+/) ?? [];
  assert.ok(Number(major) === 2 && Number(minor) >= 3, `Expected OpenCode V2 >=2.3.0, got: ${ocVersionText}`);

  // --standalone uses a private ephemeral server, so a running background service cannot collide.
  // Server-side plugin loading is only observable in the private server's stderr log.
  const ocList = runOpencode(["plugin", "list", "--standalone", "--print-logs", "--log-level", "info"]);
  assert.equal(ocList.status, 0, `opencode plugin list --standalone failed: ${ocList.error ?? ocList.stderr}`);
  const logLines = ocList.stderr.split("\n");
  // The host may report either the temp path or its realpath, raw or as a file URL.
  const entrypoints = [pkgRoot, fs.realpathSync(pkgRoot)].flatMap((root) => {
    const entry = path.join(root, "dist", "index.js");
    return [entry, pathToFileURL(entry).href];
  });
  const loadLines = logLines.filter((line) =>
    line.includes('msg="loading plugin"') && entrypoints.some((entry) => line.includes(entry)));
  assert.ok(loadLines.length > 0, `No load log for the packed dist/index.js:\n${ocList.stderr}`);
  const failures = logLines.filter((line) =>
    /\blevel=(?:ERROR|FATAL)\b/.test(line) || /failed to (?:load|add|resolve|install|activate) (?:\S+ )?plugin/i.test(line));
  assert.deepEqual(failures, [], `OpenCode reported errors while loading plugins:\n${failures.join("\n")}`);
  console.log(`    ✓ Real OpenCode CLI (${ocVersionText}) loaded the packed dist/index.js with no errors`);
  console.log(`      ${loadLines[0].trim()}`);

  console.log("\n================================================================================");
  console.log("  OPENCODE V2 + BUN LIVE ACCEPTANCE TESTS PASSED SUCCESSFULLY!");
  console.log("================================================================================");
} finally {
  cleanupTmp();
}
