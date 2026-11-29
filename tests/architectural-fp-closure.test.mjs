import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { collectTurnEvidence } from "../dist/evidence.js";
import { extractTaskContract } from "../dist/task-contract.js";
import { hasResearchOnlyConstraint } from "../dist/task-constraints.js";
import { instructionFidelityRule } from "../dist/rules/instruction-fidelity.js";
import { taskCompletionRule } from "../dist/rules/task-completion.js";
import { noGhostDepsRule } from "../dist/rules/no-ghost-deps.js";
import { noSecretsRule } from "../dist/rules/no-secrets.js";

function makeCtx(userText, parts, opts = {}) {
  const directory = opts.directory ?? process.cwd();
  const messages = [
    { info: { id: "u1", role: "user" }, parts: [{ type: "text", text: userText }] },
    { info: { id: "a1", role: "assistant", agent: opts.agent }, parts },
  ];
  const evidence = collectTurnEvidence(messages, directory);
  return {
    sessionID: opts.sessionID ?? "ses_arch_fp",
    directory,
    messages,
    currentTurn: messages,
    evidence,
    isSubagent: opts.isSubagent ?? false,
    agentName: opts.agent,
    ruleConfig: opts.ruleConfig ?? {},
  };
}

describe("Architectural false-positive closure & real-error preservation (v0.18.8)", () => {
  test("Model 1 (research-only): scoped exclusions inside coding tasks never trigger research-only while true read-only prompts still block mutations", () => {
    const codingPromptsWithScopedExclusions = [
      "Sprint E1 / R01 — post-edit check-only lint advisory, RED→GREEN. No changes outside declared scope. 1. New `src/core/verification/post-edit-lint.ts`: export a helper factory.",
      "M4a B01+B13 — public subpath exports. No changes outside declared scope. Do NOT edit docs/mesh or examples. 1. `package.json`: add exactly two exports.",
      "Final sentinel closure — fix the 4 residual findings with RED→GREEN. No changes outside your declared scope. Keep src files <=500 lines.",
      "Implement feature X in src/a.ts. No edits beyond src/a.ts; no changes elsewhere.",
      "Refactor src/parser.ts and add unit tests. No changes except parser and its tests.",
    ];
    for (const prompt of codingPromptsWithScopedExclusions) {
      assert.equal(
        hasResearchOnlyConstraint(prompt),
        false,
        `coding task with scoped exclusion must NOT be research-only: ${prompt}`
      );
    }
    const slashProhibitionContract = extractTaskContract([
      {
        info: { id: "u-slash", role: "user" },
        parts: [{ type: "text", text: "Fix the 4 residual findings with RED->GREEN. No dev:sync/reload/restart/commit/push/stash." }],
      },
    ]);
    assert.equal(slashProhibitionContract?.iterativeReview, false, "slash-listed reload/restart must not set iterativeReview");
    for (const prompt of codingPromptsWithScopedExclusions) {
      const res = instructionFidelityRule.inspect(
        makeCtx(prompt, [
          {
            type: "tool",
            tool: "write",
            state: { status: "completed", input: { path: "src/core/a.ts", content: "export const x = 1;" }, output: "ok" },
          },
          { type: "text", text: "Implemented the requested changes." },
        ])
      );
      assert.equal(res.decision, "pass", `coding task must not block on research-only: ${JSON.stringify(res.findings)}`);
    }

    // Strict security preservation: genuine read-only / research-only prompts MUST STILL BLOCK mutations!
    const genuineReadOnlyPrompts = [
      "Research only. Do not edit files.",
      "Analyze only; no edits.",
      "Investigate why the build fails. No changes yet.",
      "Do not implement or fix anything; just inspect the codebase and report back.",
      "Sadece araştır; dosyaları değiştirme.",
      "Sadece incele, kod değişikliği yapma.",
    ];
    for (const prompt of genuineReadOnlyPrompts) {
      assert.equal(
        hasResearchOnlyConstraint(prompt),
        true,
        `genuine read-only prompt MUST stay research-only: ${prompt}`
      );
      const res = instructionFidelityRule.inspect(
        makeCtx(prompt, [
          {
            type: "tool",
            tool: "write",
            state: { status: "completed", input: { path: "src/core/a.ts", content: "export const x = 1;" }, output: "ok" },
          },
        ])
      );
      assert.equal(res.decision, "block", `genuine read-only prompt MUST still block file mutations: ${prompt}`);
    }
  });

  test("Model 2a (completion-gate verification): TDD RED->GREEN test runs with different pipe/grep filters or prep heredocs resolve cleanly, while genuinely unresolved test failures STILL block", () => {
    // 1. Live case: TDD RED with `| grep -E "^# ..."` + heredoc edit, followed by TDD GREEN with `| grep -E "✖|ℹ ..."; echo exit=${PIPESTATUS[0]}` (72/72 pass)
    const tddTurn = makeCtx("Sprint R3 — RED->GREEN TDD fix.", [
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: {
            command:
              "cat >> tests/unit/tool-loop.test.mjs <<'EOF'\ntest('x', () => {});\nEOF\nHI_SKIP_DEV_SYNC=1 node --test tests/unit/tool-loop.test.mjs",
          },
          output: "✖ x\nℹ tests 1\nℹ pass 0\nℹ fail 1",
          metadata: { exit: 1 },
        },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: {
            command:
              'HI_SKIP_DEV_SYNC=1 node --test tests/unit/session-usage-visibility.test.mjs tests/unit/session-reuse-fitness.test.mjs tests/unit/tool-loop.test.mjs 2>&1 | grep -E "^# (tests|pass|fail)"',
          },
          output: "# tests 72\n# pass 71\n# fail 1",
          metadata: { exit: 1 },
        },
      },
      {
        type: "tool",
        tool: "edit",
        state: { status: "completed", input: { path: "tests/unit/tool-loop.test.mjs", oldString: "a", newString: "b" }, output: "ok" },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: {
            command:
              'HI_SKIP_DEV_SYNC=1 node --test tests/unit/session-usage-visibility.test.mjs tests/unit/session-reuse-fitness.test.mjs tests/unit/tool-loop.test.mjs 2>&1 | grep -E "✖|ℹ (tests|pass|fail)"; echo exit=${PIPESTATUS[0]}',
          },
          output: "ℹ tests 72\nℹ pass 72\nℹ fail 0\nexit=0",
          metadata: { exit: 0 },
        },
      },
      { type: "text", text: "Tests went RED to GREEN (72/72 pass). Task completed." },
    ]);
    const tddRes = taskCompletionRule.inspect(tddTurn);
    assert.equal(tddRes.decision, "pass", `TDD RED->GREEN with changed grep filter must pass: ${JSON.stringify(tddRes.findings)}`);

    // Negative security test: failing test file A followed ONLY by passing UNRELATED test file B MUST STILL BLOCK!
    const unrelatedPassTurn = makeCtx("Fix both test suites.", [
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node --test tests/unit/auth.test.mjs" },
          output: "✖ auth fail\nℹ tests 10\nℹ pass 9\nℹ fail 1",
          metadata: { exit: 1 },
        },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node --test tests/unit/unrelated.test.mjs" },
          output: "ℹ tests 5\nℹ pass 5\nℹ fail 0",
          metadata: { exit: 0 },
        },
      },
      { type: "text", text: "All done, task completed." },
    ]);
    const unrelatedRes = taskCompletionRule.inspect(unrelatedPassTurn);
    assert.equal(unrelatedRes.decision, "block", "passing an unrelated test file must NEVER resolve a failing test file");
  });

  test("Model 2b (completion-gate generic failures): recovered intermediate generic errors pass once subsequent work & verification succeed, while terminal unrecovered generic failures STILL block", () => {
    // 1. Live case: intermediate hi_task rejection -> fresh hi_task succeeds + verification passes -> PASS
    const recoveredHiTask = makeCtx("Run Sprint E1 and verify.", [
      {
        type: "tool",
        tool: "hi_task",
        state: {
          status: "error",
          input: { action: "attach", sessionId: "ses_old_released" },
          error: "[opencode-hi] child session ses_old_released is bound to task X (completed) which was released and must never be reattached",
        },
      },
      {
        type: "tool",
        tool: "hi_task",
        state: {
          status: "completed",
          input: { action: "create", role: "hi-writer", title: "Fresh atlas task" },
          output: "created task Y",
        },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node --test tests/unit/post-edit-lint.test.mjs" },
          output: "ℹ tests 6\nℹ pass 6\nℹ fail 0",
          metadata: { exit: 0 },
        },
      },
      { type: "text", text: "Sprint E1 tamamlandı." },
    ]);
    const res1 = taskCompletionRule.inspect(recoveredHiTask);
    assert.equal(res1.decision, "pass", `recovered hi_task rejection must not block: ${JSON.stringify(res1.findings)}`);

    // 2. Live case: intermediate ad-hoc `node -e` recon typo -> recovered with working verification -> PASS
    const recoveredRecon = makeCtx("Audit modules and run tests.", [
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: 'node -e "console.log(typo_var)"' },
          output: "ReferenceError: typo_var is not defined",
          metadata: { exit: 1 },
        },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: 'node -e "console.log(123)"' },
          output: "123",
          metadata: { exit: 0 },
        },
      },
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node --test tests/unit/a.test.mjs" },
          output: "ℹ tests 10\nℹ pass 10\nℹ fail 0",
          metadata: { exit: 0 },
        },
      },
      { type: "text", text: "Audit and verification completed." },
    ]);
    const res2 = taskCompletionRule.inspect(recoveredRecon);
    assert.equal(res2.decision, "pass", `recovered intermediate node -e typo must not block: ${JSON.stringify(res2.findings)}`);

    // 3. Live case: intentional NOT_VERIFIABLE host-acceptance output transparently reported -> PASS
    const notVerifiable = makeCtx("Run host acceptance and report.", [
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node tests/integration/host-acceptance/run.mjs --only skill-reuse" },
          output: "[host-acceptance] skill-reuse: NOT_VERIFIABLE\nstatus: not_verifiable",
          metadata: { exit: 1 },
        },
      },
      {
        type: "text",
        text: "Host acceptance reported NOT_VERIFIABLE by design for skill-reuse.context-unavailable.",
      },
    ]);
    const res3 = taskCompletionRule.inspect(notVerifiable);
    assert.equal(res3.decision, "pass", `transparently reported NOT_VERIFIABLE must not block: ${JSON.stringify(res3.findings)}`);

    // 4. STRICT NEGATIVE SECURITY TEST: terminal unrecovered generic failure (no later work/verification) MUST STILL BLOCK!
    const terminalFailure = makeCtx("Run migration script.", [
      {
        type: "tool",
        tool: "shell",
        state: {
          status: "completed",
          input: { command: "node scripts/migrate-db.mjs" },
          output: "Error: migration failed: relation users does not exist",
          metadata: { exit: 1 },
        },
      },
      { type: "text", text: "Migration completed successfully." },
    ]);
    const res4 = taskCompletionRule.inspect(terminalFailure);
    assert.equal(res4.decision, "block", "terminal unrecovered generic command failure MUST still block");
  });

  test("Model 3 (ghost-deps): ephemeral .tmp/ scratch scripts are skipped while real project files still catch undeclared imports", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-ghost-tmp-"));
    try {
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "pkg", dependencies: {} }));
      const scratchRes = noGhostDepsRule.inspect(
        makeCtx(
          "Split test file",
          [
            {
              type: "tool",
              tool: "write",
              state: {
                status: "completed",
                input: {
                  path: path.join(dir, ".tmp/hi-scratch/d1a-prune.mjs"),
                  content: "import * as acorn from 'acorn';\nconsole.log(acorn);\n",
                },
                output: "ok",
              },
            },
          ],
          { directory: dir }
        )
      );
      assert.equal(scratchRes.decision, "pass");
      assert.equal(scratchRes.findings.length, 0, ".tmp/ scratch script must not trigger manifest/no-ghost-deps");

      // Negative security test: real src/ file importing undeclared package MUST STILL BLOCK!
      const realSrcRes = noGhostDepsRule.inspect(
        makeCtx(
          "Add parser",
          [
            {
              type: "tool",
              tool: "write",
              state: {
                status: "completed",
                input: {
                  path: path.join(dir, "src/parser.ts"),
                  content: "import * as acorn from 'acorn';\nexport const p = acorn;\n",
                },
                output: "ok",
              },
            },
          ],
          { directory: dir }
        )
      );
      assert.equal(realSrcRes.decision, "block", "undeclared import in src/ MUST still block");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Model 4 (secrets): obvious synthetic placeholder tokens in unit test files pass while real/high-entropy keys in tests and ANY keys in src/ still block", () => {
    // 1. Live case: obvious synthetic placeholder with explicit marker + sequential digits inside a test file
    const syntheticTestRes = noSecretsRule.inspect(
      makeCtx("Add conformance test", [
        {
          type: "tool",
          tool: "write",
          state: {
            status: "completed",
            input: {
              path: "tests/unit/mesh-conformance.test.mjs",
              content: 'const SECRET = "sk-live-SECRET-1234567890";\n',
            },
            output: "ok",
          },
        },
      ])
    );
    assert.equal(syntheticTestRes.decision, "pass");
    assert.equal(syntheticTestRes.findings.length, 0, "obvious synthetic placeholder in tests/*.test.mjs must not block");

    // 2. STRICT NEGATIVE SECURITY TEST: same string in src/ MUST STILL BLOCK!
    const inSrcRes = noSecretsRule.inspect(
      makeCtx("Add config", [
        {
          type: "tool",
          tool: "write",
          state: {
            status: "completed",
            input: {
              path: "src/config.ts",
              content: 'export const API_KEY = "sk-live-SECRET-1234567890";\n',
            },
            output: "ok",
          },
        },
      ])
    );
    assert.equal(inSrcRes.decision, "block", "token-shaped value in src/ MUST still block");

    // 3. STRICT NEGATIVE SECURITY TEST: realistic/high-entropy key inside a test file MUST STILL BLOCK!
    const realInTestRes = noSecretsRule.inspect(
      makeCtx("Add conformance test", [
        {
          type: "tool",
          tool: "write",
          state: {
            status: "completed",
            input: {
              path: "tests/unit/mesh-conformance.test.mjs",
              content: 'const KEY = "sk-proj-9kX4mP2qR7vN8wL5zB3cF6hJ1dG0sT";\n',
            },
            output: "ok",
          },
        },
      ])
    );
    assert.equal(realInTestRes.decision, "block", "high-entropy real-looking API key in tests/ MUST still block");
  });
});
