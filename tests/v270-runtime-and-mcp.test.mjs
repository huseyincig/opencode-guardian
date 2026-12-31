import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Guardian, {
  collectTurnEvidence,
  evaluatePreflight,
  extractToolAction,
  hasUnfinishedBackgroundTool,
  normalizeV2Messages,
} from "../dist/index.js";

const disposer = () => ({ dispose() {} });

async function createHost(t, { options = {}, shellHook, sessionGet } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-v270-"));
  const originalStateDir = process.env.OPENCODE_GUARDIAN_STATE_DIR;
  process.env.OPENCODE_GUARDIAN_STATE_DIR = path.join(directory, "state");

  const hooks = {};
  const synthetics = [];
  let cleanup;
  t.after(async () => {
    await cleanup?.();
    if (originalStateDir === undefined) delete process.env.OPENCODE_GUARDIAN_STATE_DIR;
    else process.env.OPENCODE_GUARDIAN_STATE_DIR = originalStateDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const context = {
    location: { directory },
    options: { enabled: true, secrets: { enabled: false }, ...options },
    event: {
      subscribe: ({ signal }) => (async function* () {
        await new Promise((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", resolve, { once: true });
        });
      })(),
    },
    session: {
      get: sessionGet ?? (async ({ sessionID }) => ({ id: sessionID, location: { directory } })),
      context: async () => [
        { id: "u1", type: "user", text: "Fix the failing unit test." },
        {
          id: "a1",
          type: "assistant",
          content: [{ type: "text", text: "The test failure is unrelated to my changes and pre-existing." }],
        },
      ],
      synthetic: async (request) => { synthetics.push(request); },
      wait: async () => {},
      hook: async (name, callback) => { hooks[name] = callback; return disposer(); },
    },
    tool: { hook: async (name, callback) => { hooks[name] = callback; return disposer(); } },
    shell: { hook: shellHook ?? (async () => disposer()) },
  };
  const setup = async () => { cleanup = await Guardian.setup(context); };
  return { directory, hooks, synthetics, setup };
}

const evasionRules = { rules: { "discipline/no-evasion": "error" } };

describe("v2.7.0 persistent shells", () => {
  test("a non-persistent background shell defers experimental.idle until it completes", async (t) => {
    const host = await createHost(t, { options: evasionRules });
    await host.setup();
    const sessionID = "ses_v270_bg";

    await host.hooks["experimental.idle"]({
      sessionID,
      background: [{ kind: "shell", sessionID, shellID: "sh_test" }],
    });
    assert.equal(host.synthetics.length, 0);

    await host.hooks["experimental.idle"]({ sessionID, background: [] });
    assert.equal(host.synthetics.length, 1);
  });

  test("a persistent shell never suppresses post-turn inspection", async (t) => {
    const host = await createHost(t, { options: evasionRules });
    await host.setup();
    const sessionID = "ses_v270_persistent";
    const call = {
      sessionID,
      id: "call_dev",
      tool: "shell",
      input: { command: "npm run dev", persistent: true },
    };
    await host.hooks["execute.before"](call);
    await host.hooks["execute.after"]({
      ...call,
      status: "completed",
      result: { output: "started", content: "started", metadata: { shellID: "sh_dev" } },
    });

    await host.hooks["experimental.idle"]({
      sessionID,
      background: [{ kind: "shell", sessionID, shellID: "sh_dev" }],
    });
    assert.equal(host.synthetics.length, 1);
  });

  test("message parts marked persistent are not treated as unfinished work", () => {
    const turn = (input) => [
      { info: { id: "u1", role: "user" }, parts: [{ type: "text", text: "Start the server." }] },
      {
        info: { id: "a1", role: "assistant" },
        parts: [{
          type: "tool",
          tool: "shell",
          callID: "c1",
          state: { status: "completed", input, metadata: { jobID: "job_1" } },
        }],
      },
    ];
    assert.equal(hasUnfinishedBackgroundTool(turn({ command: "npm run dev" })), true);
    assert.equal(hasUnfinishedBackgroundTool(turn({ command: "npm run dev", persistent: true })), false);
  });
});

describe("Code Mode exit codes", () => {
  test("a nested shell row without an exit code is not passed verification", () => {
    const messages = normalizeV2Messages([
      { id: "u1", type: "user", text: "Run tests." },
      {
        id: "a1",
        type: "assistant",
        content: [{
          type: "tool",
          id: "exec1",
          name: "execute",
          state: {
            status: "completed",
            input: { code: "await tools.shell({ command: 'npm test' })" },
            metadata: { toolCalls: [{ tool: "shell", status: "completed", input: { command: "npm test" } }] },
          },
        }],
      },
    ], "ses_v270_codemode");

    const nested = messages[1].parts.find((part) => part.tool === "shell");
    assert.equal(nested.state.exitCode, undefined);
    assert.equal(collectTurnEvidence(messages).successfulVerifications.length, 0);
  });
});

describe("execute.after error containment", () => {
  test("a sanitizer failure redacts the output instead of rejecting", async (t) => {
    const host = await createHost(t, { options: { secrets: { enabled: true } } });
    await host.setup();
    let replaced;
    const event = {
      sessionID: "ses_v270_redact",
      id: "c1",
      tool: "shell",
      status: "completed",
      input: { command: "ls" },
      get result() {
        if (replaced) return replaced;
        throw new Error("unreadable result");
      },
      set result(value) { replaced = value; },
    };

    await assert.doesNotReject(host.hooks["execute.after"](event));
    assert.equal(replaced.output, "[OUTPUT REDACTED: sanitization failure]");
  });

  test("a failed subagent handoff withholds the child result instead of rejecting", async (t) => {
    const host = await createHost(t, {
      sessionGet: async ({ sessionID }) => ({
        id: sessionID,
        ...(sessionID === "child" ? { parentID: "someone_else" } : {}),
      }),
    });
    await host.setup();
    const call = { sessionID: "ses_v270_parent", id: "sub1", tool: "subagent", input: {} };
    await host.hooks["execute.before"](call);
    const event = {
      ...call,
      status: "completed",
      result: { output: { sessionID: "child" }, content: "unreviewed child text", metadata: { sessionID: "child" } },
    };

    await assert.doesNotReject(host.hooks["execute.after"](event));
    assert.match(event.result.content, /ownership mismatch/);
    assert.doesNotMatch(JSON.stringify(event.result), /unreviewed child text/);
  });
});

describe("MCP <server>_<tool> names", () => {
  test("shell and file-write actions are inspected", () => {
    assert.equal(evaluatePreflight("srv_shell_exec", { command: "rm -rf /" }), "destructive-command");
    assert.equal(evaluatePreflight("docker_run_command", { command: "rm -rf /" }), "destructive-command");
    assert.equal(evaluatePreflight("srv_exec_command", { command: "rm -rf /" }), "destructive-command");
    assert.equal(
      evaluatePreflight("fs_write_file", {
        path: "src/a.ts",
        content: "const k = 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890';",
      }),
      "hardcoded-secret-in-file-write"
    );
    for (const [name, action] of [
      ["repo_edit_file", "edit_file"],
      ["git_apply_patch", "apply_patch"],
      ["srv_privileged_shell_exec", "privileged_shell_exec"],
    ]) {
      assert.equal(extractToolAction(name), action);
    }
  });

  test("process, suffix-shaped and argv shell calls are inspected", () => {
    for (const [name, input] of [
      ["srv_process_start", { executable: "rm", args: ["-rf", "/"] }],
      ["win_powershell", { command: "Remove-Item -Recurse -Force C:\\" }],
      ["ssh_exec", { command: "rm -rf /" }],
      ["search_tools_bash", { command: "rm -rf /" }],
      ["srv_run_command", { command: "rm", args: ["-rf", "/"] }],
      ["srv_run_command", { command: "bash", args: ["-c", "rm -rf /"] }],
    ]) {
      assert.equal(evaluatePreflight(name, input), "destructive-command", `${name} ${JSON.stringify(input)}`);
    }
    assert.equal(
      evaluatePreflight("srv_run_command", { command: "rm", args: "-rf /" }),
      "uninspectable-shell-input"
    );
    assert.equal(
      evaluatePreflight("fs_write_to_file", {
        path: "src/a.ts",
        content: "const k = 'sk-" + "proj-abcdefghijklmnopqrstuvwxyz1234567890';",
      }),
      "hardcoded-secret-in-file-write"
    );
    assert.equal(evaluatePreflight("srv_get_run_command", { id: "123" }), undefined);
    assert.equal(evaluatePreflight("srv_todo_write", { todos: [] }), undefined);
  });

  test("benign and read-only tools are not reclassified", () => {
    for (const name of [
      "read_file", "list_files", "search_code", "web_search", "get_status",
      "srv_read_file", "srv_search", "kill_shell", "read_bash",
    ]) {
      assert.equal(extractToolAction(name), name);
      assert.equal(evaluatePreflight(name, { path: "src/a.ts" }), undefined);
    }
  });
});

describe("shell.hook registration", () => {
  test("failure fails closed when preflight is enabled", async (t) => {
    const host = await createHost(t, {
      options: { preflight: { enabled: true } },
      shellHook: async () => { throw new Error("shell hook unavailable"); },
    });
    await assert.rejects(host.setup(), /V2 shell hook registration failed/);
  });
});
