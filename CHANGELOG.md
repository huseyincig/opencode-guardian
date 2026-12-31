# Changelog

## 0.20.0 — 2026-12-31

Runtime baseline: pure OpenCode V2 (`@opencode/plugin >=2.3.0` peer, development dependency `^2.7.0`), verified on OpenCode `v2.7.0`, Node.js `26.15.1` and Bun `1.5.0`.

### Added
- **Native OpenCode Desktop (Rune) right-panel sidebar (`./gui-experimental`):** fourth package export (`gui-experimental/plugin.toml`, contract `1.23`, `capabilities = ["server-rpc"]`) alongside `.`, `./tui` and `./rpc`. The terminal TUI (`src/tui.tsx`) is unchanged.
  - `guardian` right panel, `session.header` toggle button and EN + TR locales.
  - Header **Update** button with a confirmation dialog, backed by `src/plugin-update.ts` and the `update` RPC (CLI child-environment allowlist, fixed `plugin update` invocation, pinned-spec protection).
  - Rule policy badges (`Block` / `Warn` / `Off`, TR `Engelle` / `Uyar` / `Kapalı`), danger highlight only for actual hits, one-line tooltips on all 13 rules, policy distribution bar, `All / Custom / Hits` filters and inline **Edit / Save / Cancel / Defaults** rule editing.
  - **Controls** card with a global-scope notice, **Secret redaction** switch and **Preflight** (`Disabled / Critical / Strict`) presets (both confirm before disabling), **Remediation budget** (`0 / 1 / 2`), **Telemetry** (`Violations / All / Off`) and restore defaults.
  - Remediation outcome bar, connected `hi-mesh v1` peer badges and grouped **Recent activity** (consecutive `runtime-started` entries collapsed, `All / Violations` filter, up to 12 entries).
- **`snapshot`, `update` and `configure` RPC methods** on `opencode-guardian.intervention`.
- **Live `configure` (`src/config-writer.ts`):** atomic `0600` writes to the global `opencode-guardian.json`; refuses symlinked targets, prototype-named rule IDs and `.opencode` paths (checked before and after `mkdir`), refuses `.opencode/plugins` and `.opencode/node_modules` project-local installs, refreshes live runtimes and reports `overridden[]` and `restartRequired`.

### Changed
- **Canonical vendored `hi-mesh` wire major 1 / `1.0.0`:** 17 SHA-256-pinned files under `vendor/hi-mesh/`, pinned by `mesh-manifest.json` (itself digest-checked). `npm run verify:mesh` runs in `verify`, `prepack` and CI; `.gitattributes` disables line-ending conversion (`vendor/hi-mesh/** -text`). `src/bridge.ts` re-exports the canonical public API and keeps Guardian-local `resolveMeshAgentProfile` (most restrictive wins, 2000 ms deadline), `renewSessionLease` and `forgetMeshOwnerSession`.
- **Scope hardening:** a standalone global `opencode-guardian.json` no longer widens a project-local install into a global install. Global install scope is determined by global plugin directories and the global `opencode.json(c)` (the legacy `opencode-guard.json` marker is still honored).
- **Dependencies:** `@opencode/plugin@^2.7.0`, `@opentui/core@^0.9.19`, `@opentui/solid@^0.9.19`; `scripts/check-dev-audit.mjs` allowlists are now empty.

### Fixed
- **Secret detection and redaction precision ([issue #5](https://github.com/huseyincig/opencode-guardian/issues/5)):** removed false positives on benign config keys (`NON_SECRET_KEY_SUFFIX_REGEX`), kebab word chains, inline colon prose, structural literals, bracket index access such as `const password = next[1];` and synthetic Markdown placeholders (with a remaining-entropy cap); tightened the OpenAI left boundary and `..` path-traversal rejection (`tests/issue5-secrets-precision.test.mjs`).
- **OpenCode `v2.7.0` runtime, Code Mode, MCP and discipline accuracy** (`tests/v270-runtime-and-mcp.test.mjs` and related suites):
  - Native `persistent: true` shell tracking with `jobID` / `shellID` precedence.
  - No fabricated `exitCode: 0` on truncated Code Mode results.
  - Fail-closed `execute.after` and unknown-scope handling; at the 512-lease limit, blocked subagent output is withheld.
  - Full `<server>_<tool>` MCP name coverage and shell `args[]` inspection.
  - TUI ESM temporal-dead-zone fix (`dist/tui-fallback.js`).
  - Precision fixes for Turkish evasion/shortcut phrases, sincere English apologies and `import type` / `@types/*` ghost-dependency findings.

### Verification
- `npm run verify`: mesh vendor (17 files), strict and GUI typechecks, lint (0 warnings / 0 errors on 82 files), **1027 / 1027** tests across 91 suites (0 failed or skipped) and documentation checks passed.
- Sandbox: smoke test passed, **21 / 21** comprehensive scenarios, and the accuracy suite (133 Part A scenarios; recall 100.00%, TP 68 / FN 0; false-positive rate 0.00%, TN 73 / FP 0; byte integrity 25/25; secret redaction 96/96; 0 spurious loops; lifecycle 20/20). These are synthetic results, not real-world accuracy estimates.
- Live: packed `.tgz` acceptance including `./gui-experimental`, Node `26.15.1`, Bun `1.5.0` and an OpenCode `v2.7.0` server load passed. Desktop visual checks passed on Ubuntu 26.04.1 LTS (EN) and Windows 11 Pro (TR); macOS 15.7.9 was blocked by missing Screen Recording and Accessibility permissions.
- `0` vulnerabilities in both the production and full development dependency audits.

## 0.19.0 — 2026-11-30

### Removed
- **Removed `task/completion-gate`, `task-policy`, Natural-Language `iterativeReview` Inference, and `taskGuidance` System-Prompt Injection:**
  - Eliminated the #1 source (~84%) of live production false-positive blocking remediations (`src/rules/task-completion.ts`, `src/task-policy.ts`, `taskGuidance`, and prose-guessed `iterativeReview` loops triggered by domain terms like `"Restart"` or historical session command failures).
  - Reduced built-in rules from 14 to **13 deterministic rules** (`task/instruction-fidelity` for read-only/research-only constraints and historical refusals, plus `integrity/no-unverified-claims` for direct verification contradictions, remain fully active).
  - `session.hook("context")` now performs only secret redaction and visible-message filtering without injecting extra task guidance into the model system prompt.
  - **Backwards Compatibility:** Existing user `opencode-guardian.json` files containing legacy `"task/completion-gate"` or `"iterationBudget"` fields remain valid and load without error (while unknown rule typos still fail closed with `GuardianConfigError`); historical audit logs containing `"task/completion-gate"` entries remain readable via `SAFE_RULE_IDS` / `SAFE_REASON_CODES`.

### Fixed
- **Scratch Hygiene & Synthetic Unit-Test Fixture Precision (with Adversarial Bypass Hardening):**
  - **Post-Turn Ephemeral Scratch Cleanup (`src/evidence.ts`, `src/rules/destructive-operations.ts`):** Added `isSafeScratchCleanupCommand` so post-turn `safety/destructive-operations` allows concrete named `rm` / `rm -rf` cleanups strictly under `.tmp/<subpath>` or `/tmp/opencode/<subpath>` (including unconditional same-command literal variable assignments such as `S=.tmp/hi-scratch/aud; rm -rf $S` and `C=/tmp/opencode/chk; rm -rf $C`), while strictly rejecting bare scratch roots, globs, `..`, embedded shell quotes (`'..'`), whitespace/IFS splitting, command substitutions inside assignments/`unset`, and conditional/subshell/mutating variable tricks. Shell `preflight` (`critical` / `strict`) remains untouched and fail-closed.
  - **Heredoc-Aware & Scratch `tsc --outDir` Handling (`src/rules/no-silent-failure.ts`):** Updated `shellVerificationViews` to treat quoted heredoc bodies (`<<'EOF'`, `<<"EOF"`, `<<\EOF`, `<<E'O'F`) as literal data while still extracting live `$(...)`/backtick substitutions from unquoted heredocs (`<<EOF`) and skipping arithmetic `$((...))` left-shift `<<` operators. Added control-flow-aware `stripEphemeralScratchTsc` so ephemeral `tsc --outDir /tmp/opencode/... || true` helpers do not false-block while real verification masks (`tsc --noEmit || true`, `--outFile`, duplicate `--outDir dist`, `npm test || true`, `npm run build || true`) remain blocked.
  - **Zero-Entropy Synthetic Test Fixtures (`src/rules/no-secrets.ts`):** Extended `isSyntheticTestFixtureToken` (strictly for non-traversal test file paths under `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`) to recognize degenerate repeated-character (`"A".repeat(40)`) and monotonic/repeating-cycle filler tokens (`1234567890...`) with strict absolute non-degenerate caps (`<= 2` chars, immune to padding real keys) and exact capture-group password inspection for connection strings and Bearer/npm tokens. Real/high-entropy keys in tests, traversal paths (`tests/../src/...`), all non-test files, and runtime output/context redaction remain strictly enforced.
  - **Engine & Command Cleanup (`src/engine.ts`, `src/index.ts`, `src/commands.ts`):** Removed redundant `collectTurnEvidence` passes on remediation/peer-wake turns, removed dead `preIdleControllers.has` branch in `session.hook("prompt")`, and omitted the deprecated no-op `iterationBudget` line from `/guardian-config`.
- **Verification:**
  - Updated unit/regression & adversarial bypass suite (`tests/architectural-fp-closure.test.mjs`): **894 / 894** tests passing across 26 test files (`80` suites), **0** Oxlint warnings/errors across 76 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode V2 + Bun `1.4.4` acceptance checks, `check-docs` clean, and `0` audit vulnerabilities.

## 0.18.8 — 2026-11-29

### Fixed
- **Architectural False-Positive Redesign (Whole-Prompt `research-only` Contract, 3-Class `task/completion-gate` Lifecycle, `.tmp/` & Synthetic Test Boundaries):**
  - **Whole-Instruction `research-only` Contract (`src/task-constraints.ts`, `src/locale-intents.ts`):**
    - Replaced brittle single-clause negative-lookahead matching with a whole-instruction consistency model so scoped guardrails (`No changes outside declared scope`, `No edits beyond ...`, `No changes except ...`) inside coding tasks with explicit write imperatives (`RED→GREEN`, `New src/...`, `implement`, `fix`) are recognized as scoped-write tasks instead of falsely blocking `hi-coder` as `research-only` (while genuine read-only prompts continue blocking all mutations).
    - Excluded slash-delimited command prohibition lists (`No dev:sync/reload/restart/commit/push/stash`) from falsely enabling `iterativeReview: true`.
  - **3-Class `task/completion-gate` Failure Lifecycle (`src/rules/task-completion.ts`):**
    - **Verification failures (`test`/`build`/`typecheck`/`lint`/`audit`):** Strictly require a subsequent passing verification of the same kind, compared on the core verification stage & target-file superset (stripping `| grep`/`| tail`/`; echo` filters and preceding heredoc prep) so TDD `RED → GREEN` cycles resolve cleanly while unrelated test passes or genuinely failing checks continue blocking.
    - **File-mutation failures:** Resolved cleanly when a compound shell write+test command (`cat >> test.mjs <<'EOF'...\nnode --test test.mjs`) fails at the test stage and the sibling verification subsequently passes.
    - **Non-verification `generic` failures:** Treat intermediate recovered tool errors (later same-tool success or subsequent passing verification) and transparently disclosed `NOT_VERIFIABLE` harness statuses as recovered rather than eternal blockers, while continuing to block terminal unrecovered failures.
  - **`.tmp/` Scratch & Synthetic Test Fixture Boundaries (`src/rules/no-ghost-deps.ts`, `src/rules/no-secrets.ts`):**
    - Skipped ephemeral `.tmp/` scratch files in `manifest/no-ghost-deps` (all project files remain strictly audited).
    - Exempted obvious synthetic placeholder tokens inside explicit test files (`tests/`, `*.test.*`, `*.spec.*`) when carrying BOTH an explicit synthetic marker (`SECRET`/`FAKE`/`DUMMY`/`MOCK` etc.) and sequential/repeated low-entropy filler (`123456`/`000000`/`aaaaaa`), while keeping real/high-entropy tokens in tests and all credentials in `src/` strictly blocked.
- **Verification:**
  - Added TDD & negative-security suite `tests/architectural-fp-closure.test.mjs`: **993 / 993** tests passing across 26 test files (`83` suites), **0** Oxlint warnings/errors across 78 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, and full-day live replay across 21 historical `opencode.db` remediations clearing 18/21 false positives while preserving genuine security/evasion catches.

## 0.18.7 — 2026-11-29

### Fixed
- **Active Multi-Agent Refactor False-Alarm & Redundant-Work Remediation Closure (14 live V2 sessions `opencode.db` audit):**
  - **Task Contract & Post-Mutation Review Precision (`src/locale-intents.ts`, `src/task-contract.ts`):**
    - Prevented operational service restarts (`opencode service restart`, `restart the server`, etc.) and command prohibition clauses (`NEVER run ...`, `Do NOT run ...`) from falsely enabling `iterativeReview: true`, eliminating forced redundant review loops on one-pass tasks while preserving genuine iterative review contracts.
    - Recognized successful package-manager `check:*` / `verify:*` scripts (`npm|pnpm|yarn|bun run check:*` / `verify:*`) as post-mutation verification in `hasPostMutationReview` when `sourceReviewRequired` is false.
  - **Multi-File Test Count Reporting (`src/verification-report.ts`, `src/rules/no-unverified-claims.ts`):**
    - Added `parseAllTestSummaries` to parse every anchored test summary block in tool output.
    - Accepted honest scoped pass-count claims matching an earlier/first fresh test block in the turn when separate failures are transparently disclosed in the same message (still blocking universal `"All N tests passed"` lies, undisclosed failures, and fabricated counts).
  - **Safe Ephemeral `.tmp/` Scratch Cleanup (`src/evidence.ts`, `src/rules/destructive-operations.ts`):**
    - Added `isSafeEphemeralScratchRemoval` for non-recursive `rm` of concrete relative paths strictly inside `.tmp/` (no `-r`/`-R`/`-d`, `sudo`, globs, `..`, or redirections) so temporary scratch cleanup neither triggers `safety/destructive-operations` blocking nor invalidates prior passing verification (while keeping recursive/glob/traversal/source deletions blocked).
  - **Compound Verification & Composite `package.json` Scripts (`src/evidence.ts`):**
    - Allowed read-only `wc`, stdout-file-only redirections (`>`/`<<EOF`), and non-spoofing inline `node -e` / same-command heredoc parity scripts alongside `node --test ... | tail` in `hasOutputSpoofingStage` (still rejecting summary keywords, obfuscation/codegen, and external uninspected scripts).
    - Resolved composite `npm|pnpm|yarn|bun run check|verify` scripts up to 2 levels deep from `<directory>/package.json` (with cycle & symlink protection) and counted distinct verification segments for `nonSequentialCompound` so composite gates accurately confirm the verification kinds they actually run even when host output is truncated.
  - **Modular Facade Refactors & Explained Catch Blocks (`src/rules/no-truncation.ts`, `src/rules/no-silent-failure.ts`):**
    - Exempted intentional modular facade splits (shrinking a file into relative `export ... from "./..."` re-exports in the same turn that new source sub-modules were written) from advisory `observed whole-file content loss` warnings.
    - Exempted empty and constant-fallback JS/TS `catch` blocks carrying substantive explanatory comments (`>= 12` chars, excluding `TODO`/`FIXME`/`ignore`/`noop` placeholders) while continuing to flag bare/unexplained handlers.
- **Verification:**
  - Added TDD regression & negative-security suite `tests/live-v0186-fp-closure.test.mjs`: **988 / 988** tests passing across 25 test files (`82` suites), **0** Oxlint warnings/errors across 77 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, and live replay across all 14 active V2 sessions in `opencode.db` confirming **0** false blocks, **0** false remediations, and **0** false warnings.

## 0.18.6 — 2026-11-26

### Fixed
- **Worker Session False-Positive Elimination & Actionable `task/completion-gate` Remediation (223 live worker sessions `opencode.db` audit):**
  - **Verification Evidence (`src/evidence.ts`):**
    - Extended clean `| tail -N` (`N >= 2`) / `tee` passthrough confirmation to **`lint`** (alongside `typecheck` and `build`) with fail-closed lint warning/error count detection (`Found N warnings/errors`, `✖ N problems`).
    - Extended `parseExitStatusEchoStage` to accept multi-word quoted exit-status echo labels (`echo "lint exit=${PIPESTATUS[0]}"`, `echo "lint exit: ${PIPESTATUS[0]}"`, `echo "typecheck exit=${PIPESTATUS[0]}"`, `echo "build exit=${PIPESTATUS[0]}"`) so live exit echoes are recognized and never misclassified as output spoofing stages (still rejecting hardcoded `=0` literals and promoting non-zero `=1` captures to `"failure"`).
    - Recognized `git stash` (`push`/`pop`/`apply`/`save`, excluding `git stash list`) as `"baseline"` evidence.
  - **Actionable Completion Gate & Policy-Refusal Filtering (`src/rules/task-completion.ts`):**
    - Included concrete unresolved `blocking` finding details (`pattern` + truncated snippet) inside `task/completion-gate` `remediationPrompt` so agents immediately see *which* execution failed instead of receiving an empty heading.
    - Treated read-only `read`/`grep` range and glob errors (`invalid_range`, `startLine ... is past the end`, `startLine ... is after endLine`, `no lines selected`, `search path does not exist`, `invalid include/exclude glob`) as benign read-only probe failures.
    - Filtered host/plugin policy refusals (`outside task <id> scope`, `outside the project boundary`, `write target is not inspectable`, `shell command rejected:`, `is not a known read-only tool`, `not in the read-only allowlist`, `is in planning phase; writes are disabled`), idempotent `newString is already present` edits, and retried `edit` JSON/line-range schema validation errors cleanly.
  - **Shortcuts, Evasion, Silent Failure, Test Integrity & Secrets Precision (`src/rules/no-shortcuts.ts`, `src/rules/no-evasion.ts`, `src/rules/no-silent-failure.ts`, `src/rules/no-cheat.ts`, `src/rules/no-secrets.ts`):**
    - Eliminated 76% of `quality/no-shortcuts` advisory noise across worker reports: exempted negated/clean-scan placeholder statements (`placeholder yok`/`yoktur`, `no placeholders`, `placeholder taraması temiz`, `placeholder/TODO/TBD scan clean`, `rather than ... placeholder`), technical sentinel/redaction placeholder terminology, past-tense `"temporary git stash was used"` / `"my first version failed"` references, and `"hard-coded"` golden test-fixture comments inside test files (while keeping active shortcuts blocked).
    - Supported `git stash` baseline reproductions in `discipline/no-evasion` for pre-existing failure claims (still blocking unproven claims).
    - Skipped Markdown/text documentation files (`*.md`/`*.txt`) and intentionally commented rollback/best-effort cleanup catches (`catch { // rollback ... } throw error`, `catch { // Best effort ... }`) in `integrity/no-silent-failure`.
    - Exempted `typeof` type-narrowing guards paired with unconditional sibling assertions from advisory `"conditional assertion"` warnings in `testing/no-cheat`.
    - Skipped rejected/errored tool calls (`part.state.status === "error"`) that never wrote to disk in `security/no-secrets`.
- **Verification:**
  - Added TDD regression suite `tests/live-2026-11-26-fp-closure.test.mjs`: **980 / 980** tests passing across 24 test files (`81` suites), **0** Oxlint warnings/errors across 76 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, and full-day live replay across **223 real V2 worker sessions (`351` turns)** in `opencode.db`.

## 0.18.5 — 2026-11-26

### Fixed
- **Live Production False-Positive Closure across Verification Evidence, Claims, Test Integrity, Shortcuts, and Completion Gate (`opencode.db` live V2 replay):**
  - **Compound & Piped Verification Evidence (`src/evidence.ts`):**
    - Confirmed per-segment live exit-status echoes (`echo TC=$?`, `echo BUILD=$?`, `echo EXIT ${PIPESTATUS[0]}`) as `"success"` on `<LABEL>=0` and promoted non-zero `<LABEL>=1` captures directly to `"failure"` (closing masked-failure blind spots while still rejecting hardcoded `echo TC=0` literals).
    - Recognized benign static markers (`echo TEST_DONE`, `echo "---"`), zero-output `; grep ...; echo grep=$?` (`grep=1`) stages, and clean `tail -N` (`N >= 2`) / `tee` passthrough on `typecheck` and `build` when zero compiler/build errors and zero AFT upstream pipeline failure notes appear (while still rejecting `tail -1`, `head`, and spoofing stages).
    - Made `splitTopLevelShellSegments` and `executableShellStages` heredoc-aware (`<<'EOF' ... EOF`), exempted silent stdout-redirected `cat >> file <<'EOF'` writes from spoofing detection, and preserved intra-command mutation-before-verification ordering so `cat >> test.mjs <<'EOF' ... EOF\nnpm run typecheck; npm run build; node --test ...` stays fresh while post-verification mutations (`npm run typecheck && echo x >> src/app.ts`) remain stale.
  - **Unverified Claims Precision (`src/rules/no-unverified-claims.ts`, `src/locale-intents.ts`):**
    - Fixed `gitStatusSemanticEvidence` to strip `[task bash-...]` harness trailers and match genuine git porcelain status lines only, eliminating false blocking contradictions on compound `git status --short --branch && echo '---LOG---' && git log` commands while still blocking dirty working trees.
    - Allowed non-compiled `.test.mjs`/`.spec.js` edits (including in-place `perl -pi`/`sed -i` test-file edits) without invalidating `typecheck`/`build`, supported qualified subset test claims (`"38 new/extended tests pass"` alongside transparent failure disclosure) and partial `X of Y` (`X < Y`) reports, ignored historical restatements (`"earlier report"`), recognized EN/TR verification delegation to manager (`"leave verification to manager"`, `"doğrulamayı yöneticiye devrediyorum"`), and accepted coordinator summaries of `<background-result>` / `subagent` verification when no local edits intervened.
  - **Test Integrity, Shortcuts & Completion Gate (`src/rules/no-cheat.ts`, `src/rules/no-shortcuts.ts`, `src/rules/task-completion.ts`):**
    - Exempted balanced `if (...) { assert... } else { assert... }` and guard-clause `if (...) { assert...; continue; } assert...;` loops from advisory `"conditional assertion"` findings.
    - Exempted context-pruned prompt placeholder reports (`"Only the placeholder survived"`) and neutral/sanitized test fixture reports (`"nötr placeholder"`) from `quality/no-shortcuts`.
    - Resolved non-shell structured tool retries (`subagent`, `todowrite`, `hi_task`, etc.), shell parameter-validation retries, `cd <sameDir> &&` retried commands, compound read-only existence probes (`ls -d`, `2>/dev/null`), and host/coordinator scope-policy refusals cleanly in `task/completion-gate`.
- **Verification:**
  - Added TDD regression suite `tests/live-production-fp-closure.test.mjs`: **973 / 973** tests passing across 23 test files (`80` suites), **0** Oxlint warnings/errors across 75 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, and live replay across 31 real V2 worker sessions in `opencode.db` confirming **0** false positives across `integrity/no-unverified-claims`, `testing/no-cheat`, `quality/no-shortcuts`, and `task/completion-gate`.

## 0.18.4 — 2026-11-26

### Fixed
- **Full 6-pass adversarial debug sweep & live `opencode.db` V2 session replay hardening across runtime, mesh, shell preflight, evidence, secret redaction, and all 14 rules:**
  - **Runtime & Pre-Idle Lifecycle (`src/index.ts`, `src/idle-queue.ts`):** Eliminated concurrent `experimental.idle` vs `eventLoop` races via per-session refcounted `preInspectionLeases` with token verification, aborted concurrent pre-idle inspections when `session.hook("prompt")` arrives mid-`session.get`, isolated invalid project configs so `eventLoop` never crashes for healthy workspaces, and released leases cleanly on queue drops/evictions.
  - **Universal Plugin Mesh (`src/bridge.ts`):** Stored `rpcStandbyPromotions` on `MeshGlobalState` (`Symbol.for("opencode.mesh.v2")`) for cross-bundle multi-plugin interoperability, kept host slots occupied during async dispose so concurrent registrants queue cleanly, and executed triggered standby teardown inside the promotion promise before `dispose()` resolves.
  - **Shell Risk, Preflight & OpenCode v2.4.1 `edit` Schema (`src/shell-risk.ts`, `src/preflight.ts`, `src/tool-input.ts`, `src/edit-integrity.ts`):**
    - Replaced fragile `env` / `bash -c` / `env -S` regexes with token-aware parsers supporting ANSI-C `$'...'`, mixed/concatenated quotes, post-`-c` options (`-e`, `-o`, `-O`, `-eo`, `-`), `env -S` trailing argv & recursive `process_start` interpreter checks, combined `env` flags (`-iC`, `-iu`, `--ignore-signal=`, `-- VAR=VAL`), and case-sensitive `sudo`/`flock` flags (`-H`, `-P`, `-uroot`, `-Dtmp`, `-nD`, `-nu`, `flock -e`).
    - Stopped `process_start` option scanning at positional scripts (`bash evil.sh -c ...`, `pwsh -File evil.ps1 -Command ...`), caught `node --eval=`/`--print=`/`--input-type`, `perl -e'...'`, and `python3 -c<code>`, while eliminating false positives on `python3 -Wonce`/`-Xtracemalloc`/`-mcoverage`, `ruby -rfileutils`/`-Ctmp`, `perl -Mfeature`/`-Iextra`, and `node -Cdevelopment`.
    - Added first-class support for OpenCode `v2.4.1` `edit` tool `appendContent` and `prependContent` fields across preflight, evidence mutation tracking, edit-integrity, and all code-inspection rules (discovered via live replay over 80 real V2 sessions in `opencode.db`).
  - **Verification Evidence & Guard Engine (`src/evidence.ts`, `src/engine.ts`, `src/task-constraints.ts`, `src/locale-intents.ts`):**
    - Tracked subshell nesting depth (`(true; set -o pipefail); ...` and `{ (set -o pipefail); }; ...`) so subshell `pipefail` never leaks to outer pipelines, preserved case for `grep` passthrough flags (`-A`/`-B`/`-C`/`-E`/`-iA`/`-eerror`), rejected `grep -r`/`-R`/`--directories=recurse`/`head -n 0`, prevented duplicate same-kind `;` spoofing, extracted `sudo -D` / `env -iC` foreign working directories, and enforced `allowProjectOverrides: false` telemetry lock & symlink canonicalization.
  - **Multi-Layer Secret Redaction (`src/secrets/patterns.ts`, `src/secrets/preflight.ts`, `src/secrets/sanitizer.ts`, `src/rules/no-secrets.ts`):**
    - Tightened code-expression & optional-chaining call-argument exemptions so dotted/parenthesized secrets (`SG.xxx.yyy`, `v4.local.xxx`, `Set-Cookie: session.xxx`, `MyPass(2024)`, `ab?.cd(mySecret2024)`) are always redacted/flagged while clean TS types, code refs, `PEM_PRIVATE_KEY_REGEX.lastIndex = 0`, and Markdown prose tokens (``Standing authorization: `check` ``) stay preserved.
    - Hardened >2 MiB buffer chunking with linear >4 KiB YAML block-scalar extension and quote/delimiter-aware single-line splitting (respecting intra-word apostrophes, space-before-`:`/`=`, auth schemes, and fallback boundary probes), and added `docker container exec` and `env -uNODE_ENV`/`env -- FOO=1` env-dump preflight coverage.
  - **All 14 Rules (`src/rules/*.ts`):** Fixed single-pass heredoc/multi-line `printf`/`echo -n -e` & `2>` stderr redirection handling in `no-stubs`, scoped `git` `-m`/`-F`/`-u`/`-S`/`-c`/`-C`/`-t` bypass flags in `destructive-operations`, added `//` & `/* */` comment scanning inside `${...}` template interpolations in `no-ghost-deps` & `no-shortcuts`, tightened script-name boundaries (`typecheck:strict` vs `typecheck`) & single-stage benign probes in `task-completion` & `circuit-breaker`, and added ANSI-C `$'...'` support in `no-silent-failure`.
- **Verification:**
  - Added 6 dedicated TDD regression suites (`tests/debug-sweep-wave1.test.mjs`, `tests/debug-sweep-wave2.test.mjs`, `tests/debug-sweep-pass2.test.mjs`, `tests/debug-sweep-pass3.test.mjs`, `tests/debug-sweep-pass4.test.mjs`, `tests/debug-sweep-pass5.test.mjs`, `tests/debug-sweep-pass6.test.mjs`): **965 / 965** tests passing across 22 test files (`79` suites), **0** Oxlint warnings/errors across 74 files, strict TypeScript clean, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, live OpenCode `v2.4.1` standalone remediation proof, and live replay verification across 80 real V2 `opencode.db` sessions (`206` turns, `2,971` tool calls, `0` exceptions, `0` false blocks/redactions).

## 0.18.3 — 2026-11-25

### Fixed
- **Zero-race pre-idle inspection via OpenCode V2 `session.hook("experimental.idle")` (`src/index.ts`):**
  - Refactored V2 session idle inspection into a shared `runV2SessionIdleInspection` pipeline and invoked it directly inside `session.hook("experimental.idle")` whenever the session has no own running background jobs (`ownBg.length === 0`).
  - Because OpenCode V2 (`>=2.3.0`, verified live on `v2.4.1`) awaits `experimental.idle` *before* transitioning a session to idle and *before* delivering `<background-result kind="subagent">` to a parent session, Guardian now inspects all 14 rules and admits remediation synthetics (`delivery: "queue", resume: true`) synchronously before idle transition.
  - Violating subagents now stay inside the same execution, remediate immediately, and deliver a **single, clean, remediated `<background-result>`** to their parent/manager—eliminating the post-idle 60–125ms async event race across every discipline rule, orchestrator, and standalone session.
  - Preserved `session.execution.succeeded` / `session.idle` on `event.subscribe` as an idempotent fallback for older hosts without `experimental.idle` (deduplicated via `wasMessageInspectedInProcess`), kept active background-job deferral and foreground-handoff guards intact, and linked per-session pre-idle `AbortController`s cleanly to `forgetQueuedIdle` and plugin disposal.
- **Verification:**
  - Added TDD regression suite `tests/pre-idle-interception.test.mjs` (**926 / 926** tests passing across 16 suites, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks).
  - Verified live on real OpenCode `v2.4.1` (`opencode run --standalone` with `general` subagent): violating child reply intercepted inside `experimental.idle` in 10ms, remediated in-execution while parent continued waiting on the background job, and delivered only the single clean remediated result to parent.

## 0.18.2 — 2026-11-25

### Fixed
- **Verification wrapper & modern JS/TS toolchain recognition (`src/evidence.ts`):**
  - Unwrapped benign POSIX command wrappers (`flock`, `timeout`, `nice`, `nohup`, `command`, `time`) and nested literal `sh`/`bash`/`zsh`/`dash -c '...'` (plus `flock <lock> -c '...'`) scripts in `executableShellStages` so locked/subshell verification commands are classified accurately instead of falling back to `"generic"`.
  - Recognized `node` with leading flags before `--test` (e.g. `node --import ./setup.mjs --test`), `oxlint`, `biome lint/check`, `prettier --check`, `stylelint`, `shellcheck`, plain `tsc` (excluding exploratory flags), and colon-suffixed npm/pnpm/yarn/bun scripts (`test:*`, `build:*`, `lint:*`, `typecheck:*`).
  - Allowed complete, anchored passing test-runner summaries (`parseTestSummary`) and anchored `oxlint` clean output (`Found 0 warnings and 0 errors.`) with exit code `0` to confirm verification even when piped to `tail`/`head`/`grep`/`tee` or chained via `;` with another verification stage, while rejecting any command containing output-spoofing stages (`echo`, `printf`, `cat`, `node -e`, etc.).
- **Explicit `Do NOT run npm ...` / backticked verification prohibitions (`src/locale-intents.ts`, `src/task-contract.ts`, `src/rules/no-unverified-claims.ts`):**
  - Preserved inline-backticked commands during prohibition extraction (`sanitizeForProhibitions`) and extended `deniedVerification` to recognize package-manager and script prohibitions (e.g. ``Do NOT run `npm run check` ``, `not run npm test`, `skip npm run build`, `npm test çalıştırma`).
  - Respected `prohibitedVerifications` in `integrity/no-unverified-claims` so honest fix statements (e.g. *"bug is fixed; I did not run `npm run check`"*) do not emit false missing-verification warnings when verification was explicitly forbidden, while still flagging fabricated pass claims (*"all tests passed"*) and failed-run contradictions.
- **Eliminated live false positives across `task/completion-gate`, `integrity/no-stubs`, and `quality/no-shortcuts`:**
  - Scoped `until` in `ITERATION`/`CONTINUE` (`src/locale-intents.ts`) to genuine loop termination clauses (`until no errors remain`, `until all tests pass`, `until clean`, etc.) so technical clauses like *"denies writes until update adds paths"* never trigger false `task/completion-gate` iterative review loops.
  - Exempted empty mock/test-double functions (`() => {}`, `async interrupt() {}`) inside test files (`tests/**`, `__tests__/**`, `*.test.*`, `*.spec.*`) from the `empty named JavaScript/TypeScript implementation` check in `src/rules/no-stubs.ts`, while keeping production stub enforcement and explicit `NotImplementedError` checks 100% strict.
  - Ignored past-tense/removed debug notes (e.g. *"A temporary debug log (since removed)..."*) for the bare `"temporary"` keyword in `src/rules/no-shortcuts.ts`, while keeping active `"temporary fix"` / `"temporary solution"` enforcement unchanged.
- **Unverified code/verification remediation mesh visibility (`src/index.ts`):**
  - Retained active `post-remediation` mesh intervention state when `remediationStatus === "unverified"` involves non-prose-only rules (code, security, or verification rules) or remaining findings, preventing sibling V2 mesh orchestrators from silently closing an unresolved remediation as `done`, while still clearing cleanly on prose-only passes.
- **Verification:**
  - Added TDD regression suite `tests/live-false-positive-regressions.test.mjs` (**922 / 922** tests passing across 15 suites, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks).

## 0.18.1 — 2026-11-25

### Fixed
- **Eliminated post-turn race window with sibling V2 orchestrators (`src/index.ts`):**
  - Acquired a short-TTL (`10s`, `reason: "guardian-inspecting"`) pre-inspection `active_remediation` mesh lease synchronously on `session.execution.succeeded` / `session.idle` before `idleQueue` coalescing and async `session.context` fetching begin, closing the race window where sibling orchestrators could prematurely close a child task before Guardian finished inspecting and dispatching remediation.
  - Released the pre-inspection lease immediately on clean, skipped, aborted, read-only, or errored turns (and on human prompt, deletion, move, or disposal), and upgraded it seamlessly via `leaseToken` matching into the heartbeat-renewed `45s` `guardian-remediation` lease whenever remediation is dispatched. Never preempts higher-priority `user_interaction` (Priority `30`) leases.
- **Surfaced blocking findings from read-only / non-writable subagents and failed remediations to the V2 mesh (`src/index.ts`):**
  - Published active `recordMeshIntervention` records when read-only / non-writable subagents trigger blocking rule findings (`kind: "post-warning"`) or when remediation fails (`kind: "post-remediation"`), allowing sibling orchestrators to surface unresolved policy state to managers without injecting self-remediation prompts into read-only children.
- **Cross-revision mesh provenance interoperability (`src/bridge.ts`):**
  - Updated `stampMeshMetadata` and `verifyMeshMetadata` to write and validate both `claimDigest` (SHA-256 envelope claim digest) and legacy plain claim fields (`protected`, `sanitizedBy`, `boundedBy`, `taskID`, `requiredSkills`), ensuring seamless bidirectional provenance verification across all sibling V2 mesh plugins.
- **Verification:**
  - Added mesh pre-inspection lease, `user_interaction` priority, read-only subagent visibility, and `claimDigest` provenance regression coverage in `tests/runtime-v2-lifecycle.test.mjs` (**914 / 914** tests passing, **21 / 21** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, plus verified dual-plugin Guardian ↔ orchestrator E2E handshake).

## 0.18.0 — 2026-11-25

### Security & Policy Hardening
- **Provider-Agnostic MCP Tool Inspection (`src/preflight.ts`, `src/tool-input.ts`, `src/evidence.ts`, `src/rules/*`):**
  - Removed all hardcoded third-party MCP provider names and fixtures across source code, tests, docs, and distribution artifacts.
  - Replaced provider-specific lists with generic dynamic `mcp__<provider>__<action>` normalization (`extractToolAction`), preserving full preflight, shell-risk, file-mutation, and evidence inspection coverage for any MCP server.
- **Global Security Floor & Scope Isolation (`src/engine.ts`, `src/index.ts`, `src/bridge.ts`):**
  - Hardened `allowProjectOverrides: false` security floors across `enabled`, `preflight.enabled`, `preflight.mode`, `secrets.enabled`, remediation/iteration budgets, and rule severities.
  - Enforced verified project-local scope isolation across `session.context`, `session.prompt`, `tool.execute.before`, `tool.execute.after`, `shell.create.before`, and RPC handlers; prevented disabled projects from mutating sibling peer mesh state.
  - Scoped Guardian RPC intervention clearing to owner `"opencode-guardian"` so sibling mesh peers' active interventions are never overwritten.
- **Multi-Layer Secret Redaction & Preflight Improvements (`src/secrets/patterns.ts`, `src/secrets/sanitizer.ts`, `src/rules/no-secrets.ts`, `src/preflight.ts`, `src/edit-integrity.ts`):**
  - Extended `CONNECTION_STRING_PASSWORD_REGEX` to cover `http(s)://user:pass@host` and database schemes while excluding `?` and `#` from userinfo classes so normal URLs with ports and `@` in query/fragment parameters remain untouched.
  - Added object key and `Error` non-standard own-property key sanitization with unconditional collision-safe key suffixing.
  - Updated `security/no-secrets` `customSensitiveKeys` scanning to scan files `<= 640 KiB` contiguously and cover head `512 KiB` + tail `128 KiB` for larger files, eliminating blind seams.
  - Hardened preflight `move`/`copy` handling with normalized null-device detection (`isNullDevice` covering `/dev/null`, `//dev/null`, `/dev/./null`, `NUL`) and removed the `>2 MiB` early bypass in `findTruncationPlaceholder`.

### Runtime, Evidence & Subagent Lifecycle
- **Subagent Handoff, Lease & Background Job Integrity (`src/index.ts`, `src/bridge.ts`, `src/agent-capability.ts`):**
  - Re-resolved agent write capability on every round inside `finalizeSubagentHandoff` (querying live `context.session.get` first so mid-handoff `session.agent.selected` downgrades stop further remediation rounds cleanly).
  - Restricted `[TASK OUTCOME]` terminal status propagation to an explicit allowlist (`TERMINAL_SUBAGENT_STATUSES`) using O(N) trailing non-empty line parsing (`lastNonEmptyLine`), eliminating mid-body quote spoofing and quadratic regex backtracking.
  - Added `leaseToken` ownership validation to `acquireSessionLease` / `renewSessionLease` and acquired `active_remediation` leases before `await sendPrompt` with abort-safe cleanup and budget rollback on mesh `user_interaction` blocks.
  - Added timestamped TTL pruning (`pruneStaleBackgroundJobs`) and `"__anonymous__"` tracking for keyless background jobs across `experimental.idle` and `experimental.job.updated`.
  - Kept awaited handoff deadline, interrupt grace, and TUI RPC timeout timers properly ref'd for Node 22.x event-loop compatibility.
  - Bounded directory caches with soft-64 / hard-128 eviction (`setBoundedDirectoryEntry`).
- **Verification Snapshot & Task Policy Accuracy (`src/evidence.ts`, `src/task-policy.ts`, `src/task-contract.ts`, `src/engine.ts`, `src/rules/task-completion.ts`, `src/rules/no-unverified-claims.ts`):**
  - Moved `verificationStore.observeBefore` after `inspectPreflight` so preflight-rejected calls never leave stale entries in `inFlightMutations`.
  - Added shared `isVerificationSnapshotCurrent` disk hash checks, `inFlightMutations` overlap invalidation, `dest`/`target` path aliases, LRU snapshot eviction tracking (`evictedSnapshotMaps` WeakSet) that only degrades `"success"` records on snapshot-tracked kinds, and `isFailedOutcome` precedence in `evaluateTaskPolicy`.
  - Tightened `reviewPathMatchesMutated` to allow suffix matching only across absolute/relative boundaries and verified source-only `task/completion-gate` iterative remediation against fresh post-mutation source review evidence.
- **Telemetry, TUI & Remote RPC Resilience (`src/telemetry.ts`, `src/tui.tsx`, `src/index.ts`):**
  - Added `activeStat.size > 0` rotation guards and compact event fallback for constrained `maxBytes` logs, plus `config-reload-failed` audit recording on invalid `config.updated` reloads.
  - Added directory-scoped server RPC `status` and `reset` methods for remote TUI clients, and introduced `RpcTimeoutError` so `/guardian reset` timeouts fail closed without falling back to local state reset.

### Verification & Testing
- Consolidated test suites into 14 focused domain files (`tests/*.test.mjs`) and expanded automated coverage from **852** to **913 / 913** passing tests (70 suites, 0 failures/skips).
- Extended `sandbox/comprehensive-test.mjs` from **18 / 18** to **21 / 21** isolated end-to-end scenarios (adding 4-rule and 3-rule single-remediation batching and `task/instruction-fidelity` redundant-handoff scenarios) and extended `sandbox/v2-live-acceptance.mjs` (`10 / 10` PASS) with credentialed URL redaction & non-credential port+`@` query preservation checks.
- Completed full **21 / 21** real-LLM live verification on OpenCode `v2.4.1` (`opencode serve`, `opencode-go/beam-free` and `opencode-go/hungerg-free`) covering all 14 discipline rules, Preflight, Secret Redaction, zero-false-positive baselines, and 3 combined multi-rule batching/iterative scenarios.
- Passed all local and CI release gates across Node `22.x`, `24.x`, and `26.x` (strict TypeScript, Oxlint `0 warnings / 0 errors`, docs/SVG checks, production + dev supply-chain audits, and `npm pack --dry-run`).

## 0.17.9 — 2026-11-25

### Fixed
- **Eliminated false-positive `"Unresolved command failure"` remediations on aborted/interrupted tools and `opencode service restart` (#4):**
  - Updated `src/evidence.ts` (`statusFromPart` / `recordFromPart`) to classify OpenCode V2 aborted/interrupted tool outcomes (`error: { type: "aborted", message: "Tool execution interrupted..." }`, `"Step interrupted"`, explicit user cancellations, and structurally self-interrupting service restarts such as `opencode service restart`) as `status: "unknown"` with `outcomeReason: "cancelled"` instead of `status: "failure"`.
  - Preserves verification integrity: aborted test/build commands never count as passing evidence (`integrity/no-unverified-claims` and explicit `task/completion-gate` verification requirements still enforce), and genuine CLI errors (e.g. non-zero exit with invalid flags) still register as failures.
  - Hardened `normalizeV2Messages` (`src/index.ts`) so `type: "user"` messages without a string `text` field (such as attachment-only prompts) still establish a fresh human turn boundary and clear prior turn state.
  - Added regression test suite `tests/issue4-service-restart-aborted.test.mjs`.

## 0.17.8 — 2026-11-25

### Fixed
- **Prevented spurious Guardian re-triggers on OpenCode restart / peer-plugin startup wakes:**
  - Scoped `GuardEngine.inspect()` around synthetic peer-plugin wake messages (`metadata["opencode-mesh"].kind === "wake" | "notice" | "status"` and `metadata["hi-internal"] === "attention" | "notify" | "wake"`): when a peer plugin (such as `opencode-hi`) wakes an existing session on OpenCode startup, Guardian now evaluates only the work performed *after* the peer wake instead of walking back hours to an earlier human turn and re-flagging historical pre-restart tool failures in `task/completion-gate` (while still catching any brand-new violations or failing commands introduced after the wake).
  - Added restart-safe persisted remediation budget accounting in `GuardEngine.inspect()` (`src/engine.ts`, `src/state.ts`): when in-memory session state is reset after an OpenCode restart or plugin hot-reload, Guardian now counts persisted synthetic `[opencode-guardian remediation]` messages already present in the current turn against `remediationBudget` (and `iterationBudget` for iterative review) so an already-remediated turn is never re-remediated on reopen, while rejecting spoofed non-synthetic human text.
  - Added regression test suite `tests/v0178-restart-wake-guard.test.mjs`.

## 0.17.7 — 2026-11-25

### Fixed
- **Prevented `TrailingAssistantHistoryError` session crashes when `notifications.transcript: true` is enabled:**
  - In OpenCode `v2.4.1`, `context.session.synthetic({ resume: false })` still admits a row into `session_inbox`. When `SessionRunner.drain` finishes a turn (such as right after a remediation or on the next user turn), OpenCode promotes that queued synthetic row after the assistant's `finish: "stop"` message and launches a new LLM step; stripping the `visible` Guardian notice in `session.context` left `event.messages` ending on `role: "assistant"`, causing strict providers (such as Anthropic via `@cortexkit/opencode-anthropic-auth`) to refuse the request with `NativeAnthropicLocalRefusal` / `TrailingAssistantHistoryError`.
  - Removed all `context.session.synthetic(...)` calls for display-only `visible` notices. `notifications.transcript: true` now delivers the same detailed, secret-redacted per-finding bullets (`ruleId`, `pattern`, `[filePath]`, `description`, `Action:`) exclusively through the sanctioned OpenCode V2 TUI `session.composer.top` RPC snapshot (with multi-line `<For>` rendering in `src/tui.tsx`, readable 15 s TTL, immediate clear on `[dismiss]` or human prompt, and compact corner toasts), never mutating `session_inbox` or triggering LLM steps.
  - Added a trailing-assistant defense-in-depth guard in `session.context` so filtering any legacy `visible` message can never turn a non-assistant history tail into a trailing `assistant` message.
  - Updated `/guardian config` output (`Detailed conversation notices: enabled|disabled`) and `tests/v0172-transcript-notice.test.mjs`.

## 0.17.6 — 2026-11-24

- **Detailed, Secret-Safe Chat Transcript Notices (`src/toast.ts`, `src/index.ts`, `src/commands.ts`):**
  - Added `formatGuardianTranscriptNotice` and `GuardianInterventionDetail` so `notifications.transcript: true` posts rich, structured, model-invisible (`visible`, `resume: false`) intervention entries directly into the chat flow with unmistakable intervention headers (`⊘ BLOCKED`, `↻ REMEDIATION`, `⏹ STREAM STOP`, `▲ WARNING`), deduplicated per-finding bullets (`ruleId`, `pattern`, optional `[filePath]`, and bounded `description`), and a clear `Action:` line.
  - All free-text detail fields are passed through `sanitizeString` before posting so raw secrets and raw model prose never leak into the transcript.
  - Surfaced `Chat transcript notices: enabled|disabled` in `/guardian config`.
- **Verification:**
  - Added 2 regression tests in `tests/v0172-transcript-notice.test.mjs` (**842 / 842** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 121 files).

## 0.17.5 — 2026-11-24

- **Multi-Location Event Ownership & Process-Shared Deduplication (`src/index.ts`):**
  - Added a process-shared Guardian instance registry (`Symbol.for("opencode.guardian.runtime.v2")`) that arbitrates single-owner directory ownership (`isGuardianOwnerForDirectory`: exact location → deepest parent → deterministic global fallback) and enforces atomic in-flight (`acquireProcessIdleSlot`) and `(sessionID, assistantMessageID)` deduplication across all active OpenCode V2 Locations in the same server process.
  - Eliminated N× duplicate post-turn remediations, warnings, and stream interrupts when OpenCode's background service loads `opencode-guardian@latest` across multiple Locations sharing the global `context.event.subscribe()` stream, while preserving single-instance global supervision and clean `setup → dispose → setup` teardown.
- **TUI Sidebar Header & Distinct Intervention Banners (`src/tui.tsx`):**
  - Removed inline status/warning clutter from next to the version number in the `GuardianSidebar` header row (`▶ guardian` left, clean `v0.17.5` right; status remains on its dedicated `Status` row).
  - Upgraded `GuardianConversationIntervention` (`session.composer.top`) with distinct high-contrast pill badges, icons, and subtitles for every intervention kind (`⊘ BLOCKED`, `↻ REMEDIATION`, `⏹ STREAM STOP`, `▲ WARNING`, `● NOTICE`) plus a clear `[dismiss]` affordance.
- **Verification:**
  - Added 5 regression tests in `tests/v241-multi-location-dedup.test.mjs` (**840 / 840** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 121 files).

## 0.17.4 — 2026-11-24

- **OpenCode `v2.4.1` Execution Lifecycle & Background Subagent Fixes (`src/index.ts`, `src/tui.tsx`, `src/rules/no-ghost-deps.ts`):**
  - **Server Post-Turn Trigger (`session.execution.succeeded`):** Added `session.execution.succeeded` to the V2 server event loop alongside `session.idle` and `session.status` (`status.type === "idle"`), restoring post-turn inspection across all 14 rules on OpenCode `v2.4.x` (where the execution engine publishes `session.execution.succeeded` rather than legacy `session.idle` / `session.status`). Existing per-message deduplication (`inspectedMessages`) prevents duplicate runs if a host emits both events.
  - **Background Subagent Lifecycle & Warm Child Reuse (`hasUnfinishedBackgroundTool`):** Updated `hasUnfinishedBackgroundTool` to pair background `subagent` tool calls (`metadata.sessionID` / `childSessionID`) chronologically with OpenCode V2 synthetic completion notices (`metadata: { source: "subagent", childID, state }`), preventing root orchestrator sessions from staying permanently deferred after a background worker completes while still deferring during warm child session reuse.
  - **TUI Reactive Execution Wakeups (`src/tui.tsx`):** Subscribed the adaptive TUI RPC poller to `session.execution.started`, `session.execution.succeeded`, `session.execution.failed`, and `session.execution.interrupted` (in addition to `session.status` / `session.idle`) with clean unsubscribe on teardown.
  - **URI Scheme Imports in `manifest/no-ghost-deps`:** Ignored standard non-npm URI schemes (`data:`, `file:`, `http:`, `https:`, `bun:`, `blob:`, `virtual:`) in `getNodePackageName` so dynamic `import("data:text/javascript,...")` and Bun/URL specifiers are not flagged as missing npm dependencies.
- **Verification:**
  - Added 5 regression tests in `tests/v241-execution-lifecycle.test.mjs` and updated `sandbox/v2-live-acceptance.mjs` to exercise `session.execution.succeeded` (**835 / 835** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 120 files).

## 0.17.3 — 2026-11-24

- **Server & TUI Runtime Performance Optimizations (`src/secrets/sanitizer.ts`, `src/index.ts`, `src/telemetry.ts`, `src/tui.tsx`):**
  - **Single-Pass Tool Result Sanitization (`sanitizeToolResultWithMeta` & `sanitizeV2ToolErrorWithMeta`):** Collapsed OpenCode V2 `{ content, metadata }` tool output redaction from 3 redundant regex passes to a single pass, and removed double `JSON.stringify` diffing in `tool.hook("execute.after")` by counting redactions directly from `redactedCount > 0`.
  - **`lstatSync` Nanosecond Telemetry Cache & Equality-Guarded Sidebar:** Added a bounded `statusFileCache` (`ino + size + mtimeNs + ctimeNs + mode`, immediately invalidated on `recordGuardianEvent` and `clearGuardianTelemetryConfig`) to `readGuardianStatus` so unchanged logs skip `openSync`/`readSync`/`JSON.parse`. Added `guardianStatusEqual` to `GuardianSidebar` to prevent redundant Solid re-renders and relaxed the idle sidebar poll interval from `2500ms` to `5000ms`.
  - **Adaptive Event-Driven TUI RPC Polling:** Replaced fixed `500ms` `setInterval` RPC polling with an adaptive `setTimeout` schedule (`500ms` while a session is `running` or an intervention banner is active, `5000ms` while `idle` with no active banner — 10x lower idle RPC traffic) paired with immediate event-driven wakeups on `session.status` and `session.idle`.
- **Verification:**
  - Added 3 regression tests in `tests/v0173-perf-optimizations.test.mjs` (**830 / 830** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 119 files).

## 0.17.2 — 2026-11-24

- **OpenCode `v2.4.1` SDK & Runtime Alignment (`package.json`, `src/index.ts`, `src/tui.tsx`):**
  - Updated `devDependencies` to `@opencode/plugin` `^2.4.1`, `@opentui/core` `^0.9.9`, and `@opentui/solid` `^0.9.9` while keeping `peerDependencies` backward-compatible (`@opencode/plugin >=2.3.0`, `@opentui/* >=0.8.4`).
  - **Canonical Background Job Key Reconciliation:** Updated `backgroundJobKey` in `src/index.ts` to prefer shared semantic job identifiers (`jobID` → `shellID` → `childSessionID` → `kind:path` → `id`) so `experimental.idle` (`SessionIdleBackground`) and `experimental.job.updated` (`Job.Info`) map to identical keys across all 5 job kinds (`codemode`, `shell`, `subagent`, `image`, `video`).
  - **TUI Non-Blocking Startup & Hot-Reload Recovery:** Subscribed `src/tui.tsx` to `plugin.updated` and `config.updated` (guarded defensively for minimal hosts) to refresh RPC interventions and sidebar state on `v2.4.x` background plugin load and 24h auto-reload, and cleared `dismissedInterventionSignatures` on teardown.
  - **Abort & Teardown Hygiene (`v2.4.1` `#65441`):** Added immediate `controller.signal.aborted` exit inside `eventLoop` and cleared `lastTranscriptNotice` on `session.deleted`, `session.moved`, and plugin disposal.
- **Opt-in Chat Transcript Notices (`notifications.transcript`, `src/index.ts`, `src/engine.ts`, `src/types.ts`):**
  - With `{ "notifications": { "transcript": true } }`, every intervention also posts a `[Guardian] <title>: <message>` line into the chat as a model-invisible `visible` synthetic message (`resume: false`, de-duplicated for 10 s per session), restoring the V1 scrolling chat record. Default off.
- **Telemetry Level Display Fix (`src/telemetry.ts`, `src/commands.ts`, `scripts/guardian-status.mjs`):**
  - Processes that never ran the server `setup()` (TUI, `/guardian-status`, `opencode-guardian-status`) now fall back to the documented `violations` default instead of `all`, and status commands report the project's effective `telemetry` setting.
- **Stream Stop Verification & Visibility (`src/stream-loop.ts`, `src/telemetry.ts`, `src/tui.tsx`, `src/commands.ts`, `scripts/guardian-status.mjs`):**
  - After an accepted `session.interrupt`, the watcher checks host events: `session.execution.interrupted` / `session.idle` records `stream-interrupt-verified`; deltas still arriving when the window closes (`OPENCODE_GUARDIAN_STREAM_VERIFY_MS`, default 4000 ms) record `stream-interrupt-ineffective` and re-enable another interrupt attempt.
  - Added `streamStops`, `streamVerified`, and `streamIneffective` counters to `readGuardianStatus`, sidebar (`Interventions` `Ns` suffix and `Stream Stops` row), `/guardian-status`, and `opencode-guardian-status`.
- **Verification:**
  - Added 12 regression tests across `tests/v0172-stream-verify.test.mjs`, `tests/v0172-telemetry-level.test.mjs`, `tests/v0172-transcript-notice.test.mjs`, and `tests/v0172-v241-audit.test.mjs` (**827 / 827** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.1` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 118 files).

## 0.17.1 — 2026-11-23

- **OpenCode `v2.4.0` Runtime & SDK Compatibility (`src/index.ts`, `src/evidence.ts`, `package.json`):**
  - Updated `devDependencies` to `@opencode/plugin` `^2.4.0`, `@opentui/core` `^0.9.7`, and `@opentui/solid` `^0.9.7` (matching `@opencode/plugin@2.4.0`'s OpenTUI `>=0.9.4` floor while preserving `peerDependencies` `>=2.3.0` / `>=0.8.4` compatibility).
  - **Code Mode Background Timeout & Dotted Tool Calls:** Treated `v2.4.0` backgrounded Code Mode `execute` calls (`metadata.jobID`, `metadata.status === "running"`, `"Execution moved to the background"`) as unfinished/`"unknown"` in `hasUnfinishedBackgroundTool` and `statusFromPart` until `type: "synthetic"` (`source: "codemode"`, `jobID`) completion arrives. Extracted nested `metadata.toolCalls` from top-level dotted Code Mode calls (`tools.ns.fn`).
  - **Background Job Lifecycle (`experimental.job.updated` & `"video"`):** Tracked per-session active background jobs from `experimental.idle` (`"codemode" | "shell" | "subagent" | "image" | "video"`) and cleared `backgroundSessions` locks when `experimental.job.updated` reports `completed`, `error`, or `cancelled` and no remaining jobs are active.
  - **Automations (`ses_aut_*`) & Hot-Reload (`plugin.updated`):** Classified `ses_aut_` automation child run sessions (`Automation.isRunSession`) as subagents so read-only automation runs never receive root remediation prompts, and invalidated agent capability caches on `plugin.updated` alongside clean `backgroundSessions`/`sessionBackgroundJobs` teardown for `v2.4.0` hot-reload.
- **Verification:**
  - Added 5 OpenCode `v2.4.0` compatibility regression tests in `tests/v0171-v240-compat.test.mjs` (**815 / 815** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.4.0` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 114 files).

## 0.17.0 — 2026-11-23

- **Frictionless `"critical"` vs `"strict"` Preflight Protection Modes (`src/preflight.ts`, `src/types.ts`, `src/index.ts`, `src/commands.ts`):**
  - Added `preflight.mode?: "critical" | "strict"` (`"strict"` remains the default when `preflight.enabled: true` for backward compatibility).
  - **`"critical"` Mode (`{ "preflight": { "enabled": true, "mode": "critical" } }`):** Blocks catastrophic destructive shell operations (`rm -rf`, `git reset --hard`, `git push --force`, `git clean -f`, `mkfs`, fork bombs, `DROP DATABASE`, `terraform destroy`, `kubectl delete ns`, `docker system prune -a`, `npm unpublish`, `gh repo delete`, `find -delete`), opaque decoded shell execution (`base64 -d | sh`, `powershell -enc`), dynamic command names, hardcoded secrets and truncation placeholders in file writes, and hallucinated/malformed npm packages — while allowing everyday developer actions (`rm <single-file>`, `printenv`/`env`/`docker inspect`, and short/WIP git commit messages).
- **Global-to-Project Config Hierarchy & Untrusted Repo Downgrade Protection (`src/engine.ts`, `src/types.ts`, `src/commands.ts`):**
  - Updated `loadConfig(directory)` to read and merge both the global configuration (`~/.config/opencode/opencode-guardian.json`, `$OPENCODE_CONFIG_DIR`, or `$XDG_CONFIG_HOME/opencode`) and the project configuration (`<project>/opencode-guardian.json` or `.opencode/opencode-guardian.json`) so project configs inherit global settings.
  - Added `allowProjectOverrides?: boolean` to `GuardConfig`: when `"allowProjectOverrides": false` is set in the global configuration, untrusted project repositories cannot disable Guardian (`enabled: false`), disable `preflight.enabled`, downgrade `preflight.mode` from `"strict"` to `"critical"`, disable `secrets.enabled`, reduce remediation/iteration budgets, or weaken rule severities (`error` → `warn`/`off`, `warn` → `off`).
- **In-Memory Live Telemetry Counters & `violations` Mode Transparency (`src/telemetry.ts`, `src/commands.ts`, `scripts/guardian-status.mjs`, `src/index.ts`):**
  - Tracked per-project in-memory inspection (`inspectedSkippedDisk`) and secret redaction (`recordGuardianRedaction` / `status.redacted`) counters even when `telemetry.level === "violations"` skips disk writes for benign `preflight-allowed` and `post-inspected` events.
  - Updated `/guardian-status` and `opencode-guardian-status` to display `Telemetry mode: violations (clean turns omit disk I/O)` and `Secret redactions (in-memory)`.
- **Verification:**
  - Added 3 comprehensive feature suites in `tests/v0162-deep-debug.test.mjs` (**810 / 810** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.3.2` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 113 files).

## 0.16.3 — 2026-11-22

- **XDG State Directory Compliance (`src/telemetry.ts`):**
  - Updated `guardianStateDirectory` to honor an absolute `XDG_STATE_HOME` path (when `OPENCODE_GUARDIAN_STATE_DIR` and `NODE_TEST_CONTEXT` are unset), falling back to `~/.local/state/opencode-guardian` when `XDG_STATE_HOME` is unset or relative per the XDG Base Directory Specification.
- **Test & Verification Alignment:**
  - Added `XDG_STATE_HOME` resolution coverage in `tests/project-scope-and-state-isolation.test.mjs` and standardized the deep-debug regression suite name to `tests/v0162-deep-debug.test.mjs` (**807 / 807** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.3.2` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 113 files).

## 0.16.2 — 2026-11-22

- **TUI Banner Lifecycle & Polling Precision (`src/tui.tsx`):**
  - Preserved local TTL expiration and click-to-dismiss state across 500ms `guardian.interventions.current` RPC polling so expired or dismissed banners are never resurrected or have their TTL reset.
- **V2 Mesh, Idle & Remediation Lifecycle Hardening (`src/index.ts`, `src/bridge.ts`, `src/engine.ts`):**
  - Prevented paired V2 idle events (`session.status: idle` + `session.idle`) from clearing active remediation leases or mesh interventions, keeping `active_remediation` leases active across the remediation turn and releasing them on pass, new human prompt, failure, or teardown.
  - Ensured `remediationStatus: "verified"` followed by a new post-warning on the same turn still clears cleanly on the next human prompt.
  - Kept `question_presented` handoffs waiting for a real user reply without falling through to re-block, consumed the handoff on user reply, and ignored trusted mesh messages during `question_presented`.
  - Filtered lazy skill tags and trusted mesh messages out of task contract extraction and destructive command authorization.
  - Cleared preflight-blocked interventions on allowed follow-up tools or RPC clear, preserved `[TASK OUTCOME]` in subagent `execute.after`, and avoided caching unknown agent capabilities.
- **V2 Hooks, Shell Creation & Code Mode Visibility (`src/index.ts`):**
  - Updated `shell.hook("create.before")` to resolve `env.OPENCODE_SESSION_ID` and prevent scope bypass via `cwd: "/tmp"`.
  - Ignored descendant-owned background jobs in `experimental.idle`, detected `v2.3.1` timed-out-to-background shells in `hasUnfinishedBackgroundTool`, preserved `callID`, `output`, `error`, and non-zero `exitCode` in Code Mode `execute` nested `toolCalls`, and preferred `meta.command` over `description` for synthetic shell normalization.
- **Preflight, Sanitizer & Rule Precision:**
  - Fixed `splitShellStages` so `2>&1` redirections are not split, and blocked `git 2>&1 reset --hard`, PowerShell `-ec`, and multi-stage `true && printenv` in `evaluatePreflight`.
  - Allowed deletion-only patches and respected per-file markdown exemptions in `apply_patch` preflight; prevented Rust lifetimes from masking stubs or truncation.
  - Handled circular references, preserved `Error` subclasses and `Date` instances, protected valid mesh tokens, and redacted forged mesh tokens in JSON strings in `sanitizeObject` / `sanitizeMessages`.
  - Fixed edit-resolution false positives (`unresolved generic failure`), checked every stage of multi-stage destructive command authorization, avoided `'no changes to public API'` false positives under research-only constraints, reported all multi-file secrets, added Go `t.SkipNow()` detection and file-scoped deletion authorization in `testing/no-cheat`, checked subsequent matches in `no-evasion`, and resolved default severity for option-only rule overrides in `guardianCommandReport("rules")`.
- **Verification:**
  - Added 12 deep-debug regression tests in `tests/v0162-deep-debug.test.mjs` and 4 mesh audit tests in `tests/mesh-audit-fixes.test.mjs` (**806 / 806** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.3.2` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 113 files).

## 0.16.1 — 2026-11-22

- **TUI Conversation Intervention Banner (`session.composer.top`) Lifecycle & Dismissal Fix:**
  - **TTL Auto-Expiry (`payload.duration`):** Server-side `interventionSnapshots` (`src/index.ts`) and TUI-side `storeIntervention` (`src/tui.tsx`) now automatically expire and clear intervention banners after `payload.duration` (`4000ms` for warnings, `5000ms` for errors/blocks, configurable in tests via `OPENCODE_GUARDIAN_INTERVENTION_TTL_MS`). The 500ms TUI RPC polling loop (`guardian.interventions.current`) checks `Date.now() >= entry.expiresAt` so expired banners are never resurrected.
  - **Immediate Clear on New User Prompt:** Submitting a new human prompt (`session.hook("prompt")` → `noteHumanPrompt(sessionID)`) immediately clears any previous turn's lingering intervention banner (`base.clear?.(sessionID)`) without waiting for `/guardian reset` or clean-turn idle completion.
  - **Click-to-Dismiss (`onMouseDown`):** Added `onDismiss` / `onMouseDown` support to `<GuardianConversationIntervention>` in `src/tui.tsx` so clicking the bottom conversation banner immediately clears both local TUI state and the server snapshot via `guardian.interventions.clear` RPC.
- **Local vs. Global Project Scope Precedence (`isDirectoryInGuardianScope`):**
  - Evaluated `isProjectLocalPluginInstall(startupDirectory)` before `hasGlobalGuardianInstall()` so a project-local Guardian instance never supervises foreign projects even on a host machine that also has a global `~/.config/opencode` configuration.
- **Verification:**
  - Added TDD regression tests in `tests/issue3-intervention-clear.test.mjs` and isolated `OPENCODE_CONFIG_DIR` in `tests/project-scope-and-state-isolation.test.mjs` (**791 / 791** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.3.2` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 112 files).

## 0.16.0 — 2026-11-20

- **Universal OpenCode V2 Plugin Mesh Bridge (`src/bridge.ts` v2.2.0):**
  - Added zero-dependency N-way interoperability across `opencode-guardian`, `opencode-hi`, `opencode-smart-questions`, and sibling OpenCode V2 plugins via `Symbol.for("opencode.mesh.v2")` and the shared `opencode-mesh.state` RPC contract (`registerMeshStateRpc`).
  - **Cryptographic Provenance & Sanitizer Protection:** Stamped and verified session-scoped provenance tokens (`stampMeshMetadata`, `verifyMeshMetadata`, `isTrustedMeshMessage`) with legacy `opencode-guardian-provenance` fallback; exempted `metadata["opencode-mesh"].token` from key-name redaction in `sanitizeObject` while preserving secret-pattern scanning.
  - **Coordinated Session Leases & Deterministic Interventions:** Wired `acquireSessionLease` / `getBlockingSessionLease` (`user_interaction`, `active_remediation`, `orchestration_dispatch`) and `recordMeshIntervention` / `clearMeshIntervention` across idle inspection and `finalizeSubagentHandoff` so sibling orchestrators never retry or model-switch deterministic policy blocks or time out subagents during active Guardian remediation.
  - **Subagent Role Resolution & N-Way Handoffs:** Consulted `resolveMeshAgentProfile` in `handleSessionIdle` and `finalizeSubagentHandoff` to honor orchestrator-provided write/read-only capabilities; synchronized active handoffs with `setActiveMeshHandoff` / `clearActiveMeshHandoff` and accepted known mesh sources (`guardian`, `opencode-guardian`, `opencode-hi`, `opencode-smart-questions`, `opencode-trim`, `opencode-lazy-skill-engine`) in `parseOpenCodeHandoff`.
  - **Trusted Mesh Prompt & Turn Filtering:** Updated the V2 `prompt` hook, `normalizeV2Messages`, and `GuardEngine` (`isSyntheticUserMessage` and `question_presented` reply checks) to treat trusted non-delegation mesh messages (`remediation`, `visible`, `handoff`, `wake`, `skill-injection`) as synthetic rather than new human turns.
  - **Session & Lease Hygiene:** Released `remoteInteractionLeases` on `forgetMeshSession(sessionID)`, called `forgetGuardianProvenance(oldest)` on 512-session LRU eviction in `v2GuardianMetadata`, and preserved `"running"` status for synthetic `shell` messages with `metadata.state === "running"`.
- **External Per-Project State Directory & Local-vs-Global Scope Isolation:**
  - **Zero `.opencode/` Repository Pollution:** Updated `guardianStateDirectory(directory)` to store per-project audit logs under `~/.local/state/opencode-guardian/projects/<projectHash>/guardian-events.jsonl` (or `$OPENCODE_GUARDIAN_STATE_DIR` when explicitly overridden, and `os.tmpdir()/opencode-guardian-tests-<pid>/projects/<projectHash>/` with automatic process-exit cleanup under `NODE_TEST_CONTEXT`). Guardian never writes `guardian-events.jsonl` inside `<project>/.opencode/`, preventing untracked git files and read-only `.opencode/` sandbox lockouts in `opencode-hi`.
  - **Local vs. Global Project Scope Isolation (`isDirectoryInGuardianScope`):** Scoped project-local Guardian installations (`.opencode/plugins/opencode-guardian`, `.opencode/node_modules/opencode-guardian`, or project-only config) strictly to their own workspace directory (and subdirectories) so a locally installed Guardian never intercepts streams, blocks tools, mutates model context, or writes logs for unrelated projects sharing the OpenCode background server. Global installations (`~/.config/opencode/opencode.json`, `~/.config/opencode/plugins/opencode-guardian`, or `~/.config/opencode/opencode-guardian.json`) automatically supervise all projects while honoring per-project overrides.
- **Documentation & Verification:**
  - Expanded `README.md` installation guide to cover Global, Project-Local, `.opencode/plugins` Wrapper/Symlink, Local Development (`file://`), and Remote CLI/TUI (`cli.json`) setups.
  - Added `tests/mesh-audit-fixes.test.mjs` and `tests/project-scope-and-state-isolation.test.mjs` (**789 / 789** tests passing, **18 / 18** sandbox scenarios, **10 / 10** live OpenCode `v2.3.2` + Bun `1.4.4` acceptance checks, Oxlint 0 warnings / 0 errors across 112 files).

## 0.15.2 — 2026-11-19

- **OpenCode V2.3.1–V2.3.2 Runtime Compatibility:**
  - **Background & Timed-Out `shell` Handling:** Treated `metadata.status === "running"`, exitless `shellID` returns, and `v2.3.1` `"Command moved to the background"` / timeout-to-background outputs as `"unknown"` rather than completed success or completed file mutations. Normalized `type: "synthetic"` (`metadata.source === "shell"`) completion notifications into assistant `shell` tool evidence, and normalized `type: "shell"` (`status: "running"`) messages as `"running"` instead of `"error"`.
  - **Code Mode (`execute`) Visibility:** Expanded `execute` `state.metadata.toolCalls` into inspectable tool parts during `normalizeV2Messages` (exposing nested `write`/`edit`/`patch`/`shell` calls to rules and evidence tracking) and treated `state.metadata.error === true` as `"failure"`.
  - **`experimental.idle` & Background Isolation:** Registered optional `ctx.session.hook("experimental.idle", ...)` to track active `"codemode" | "shell" | "subagent" | "image"` background jobs, added `hasUnfinishedBackgroundTool` guarding in `handleSessionIdle`, and expanded `IN_PROGRESS_REGEX` for background wait phrasing.
  - **Structured `read` Output & Directory Review Guard:** Added string `Tool.Result.content` and structured `{ type: "text" | "directory", ... }` `output` extraction in `stringifyV2ToolContent` / `extractV2OutputText`, and excluded `"Read directory ..."` and `"Read file ..., 0 lines"` outputs from `isSourceReviewEvidence`.
  - **Permission Merging (`Permission.merge`):** Updated `resolveV2AgentCapability` to merge `context.agent.list()` base permissions with `session.permissions` overrides instead of returning early on partial session permission entries.
- **Secret Redaction Precision:**
  - Refined `SENSITIVE_KEY_REGEX` (`PASS(?:WORD|WD|PHRASE)`) so test summary counters like `pass` are not treated as secret keys, and preserved `null`, `undefined`, `boolean`, `number`, and empty string values in `sanitizeObject`.
- **Verification:**
  - Added 8 regression tests in `tests/v232-compatibility-regressions.test.mjs` (**781 / 781** passing), **18 / 18** sandbox scenarios, and live **OpenCode `v2.3.2` + Bun `1.4.4`** acceptance checks.

## 0.15.1 — 2026-11-17

- **Security & V2 Context Hardening:**
  - Preserved `Message` and `Part` class prototypes in `sanitizeMessages` when `parts` arrays are present, and sanitized `reasoning` parts, top-level `tool` part fields, and message metadata fields.
  - Implemented `SanitizerOptions.safeValues` (and `GuardConfig.secrets.safeValues`) end-to-end across string, key-value, credential-pattern, Bearer, hash, runtime-secret, and object sanitization.
- **Multi-Project Isolation & V2 Hook Alignment:**
  - Updated `context.shell.hook("create.before")` to inspect `event.cwd` when `sessionID` and `location.directory` are absent.
  - Updated `guardian.interventions.clear` (`./rpc` & `src/index.ts`) to accept optional `directory` input / `rpcContext.location.directory` and asynchronously resolve uncached session directories before clearing interventions.
  - Wired runtime `Rpc.define` (`@opencode/plugin/rpc`) in `src/intervention-rpc.ts`.
  - Cleared `telemetryConfigRegistry` on early return when `enabled: false` in `setup()`.
  - Aligned `resolveTelemetrySettings` default `maxBytes` for unregistered directories to `DEFAULT_GUARDIAN_LOG_BYTES` (`512 KiB`) while retaining `GUARDIAN_MAX_LOG_BYTES` (`2 MiB`) as the rotation ceiling.
- **TUI & Command Reporting Fixes:**
  - Passed `context.options` into `guardianCommandReport` (`doctor`, `rules`, `config`) so `/guardian-doctor`, `/guardian-rules`, and `/guardian-config` reflect `opencode.json` plugin options.
  - Fixed `ownsInterventionScope` in `src/tui.tsx` so same-directory preflight toasts are delivered even before `context.data.session` syncs, and added safe fallback strings to `SidebarColors`.
- **Documentation & Regression Coverage:**
  - Added 8 dedicated regression tests in `tests/v0151-audit-regressions.test.mjs` (**773 / 773** passing).
  - Aligned `README.md` and `docs/task-contract-v2.md` timer descriptions (`setInterval` `.unref?.()` vs. one-shot coalesce/retry timers).

## 0.15.0 — 2026-11-17

- **BREAKING CHANGE — Pure OpenCode V2 (`>=2.3.0`) & OpenTUI (`>=0.8.4`) Alignment:**
  - Removed OpenCode V1 (`1.x` / `@opencode-ai/plugin` / `./server` / `sidebar_content` / V1 idle fallback) support. Users on OpenCode 1.x should pin `opencode-guardian@0.14.0`.
  - Updated `peerDependencies` floors to `@opencode/plugin >=2.3.0`, `@opentui/core >=0.8.4`, `@opentui/solid >=0.8.4`, and `solid-js >=1.9.0`.
- **New `./rpc` Export (`dist/intervention-rpc.js`):**
  - Added typed `opencode-guardian/rpc` entrypoint (`src/intervention-rpc.ts`) implementing `Rpc.define` (`@opencode/plugin/rpc`) for `guardian.interventions.get` and `guardian.interventions.clear` with `sessionID` `maxLength: 256` validation and project-directory-scoped `{}` clearing.
- **V2 Server, Hook & Subagent Hardening:**
  - Registered `context.shell?.hook("create.before")` preflight with LIFO hook rollback on setup failure.
  - Updated `StreamLoopWatcher` to treat `{ interrupted: false }` as a rejected interruption without emitting warning toasts or entering a stopped state.
  - V2 `prompt` hook cancels in-flight `idleQueue` inspection and clears stale `TaskContract` state (including empty/attachment-only prompts).
  - Treated `session.fork` / `session.forked` as independent root sessions, honored top-level `location.directory` before `ctx.session.get()`, and isolated `background === true` subagents in `execute.after` so sibling background subagents are never starved.
  - Normalized V2 `Error` instances and `{ type, message }` tool error objects in `src/evidence.ts`, and normalized V2 `shell` and `agent-switched` context entries.
  - Handled array, `{ data }`, and null/throwing list responses in `resolveV2AgentCapability`, and bounded capability caches and per-session Maps/Sets with `.unref?.()` timers.
  - Cleaned up `telemetryConfigRegistry` on early throw in `setup()`.
- **Security, Preflight & Sanitizer Fixes:**
  - Preserved `Uint8Array` / `ArrayBuffer` views and non-plain object prototypes (e.g., `Message` class) in `sanitizeObject` and `sanitizeMessages`.
  - Split multi-stage shell commands via `splitShellStages` in `extractGitCommitMessage`, `isLazyCommitMessage`, and `isHallucinatedOrMalformedPackageInstall` for both `tool.execute.before` and `shell.create.before`.
  - Fixed `task/completion-gate` so `"in progress"` replies with file mutations are not falsely marked `"remediation-verified"`.
  - Updated `VerificationSnapshotStore.observe` to preserve both `editIntegrity` and `fingerprint` on the same `callID`.
  - Re-verified state directory permissions with `lstatSync` in `verifiedStateDirs`.
- **TUI Reactivity, RPC Race & Bun Compatibility Fixes:**
  - Fixed reactive `GuardianSidebar` prop updates (avoiding frozen destructured `sessionID`), subscribed to `session.moved`, and added per-session generation/epoch gating so in-flight 500ms RPC polls cannot resurrect cleared interventions.
  - Fixed `version-notice.ts` `ftruncateSync` safety on cache writes.
  - Fixed `scripts/emit-tui.mjs` adaptive loader catch block so `dist/tui.js` cleanly falls back to `./tui-standalone.js` in Bun (`1.4.4`) without throwing `ResolveMessage`.
- **Test, Sandbox & Live Host Acceptance:**
  - Migrated all test and sandbox suites to pure V2 `setup(ctx)` and added `tests/v2-stage2a-regressions.test.mjs`.
  - Verified **765/765** unit/regression tests, **18/18** sandbox scenarios, and **10/10** live OpenCode `v2.3.0` + Bun `1.4.4` + packed `.tgz` acceptance checks.

## 0.14.0 — 2026-11-16

- **Low-I/O Telemetry & Bounded Audit Log (`telemetry.level`):**
  - Introduce configurable audit log granularity (`"violations" | "all" | "off"`) with a safe, performance-first default of `"violations"`.
  - In `"violations"` mode, high-frequency benign events (`preflight-allowed` on every shell command and `post-inspected` on clean turns) are eliminated, reducing disk I/O operations by 90–95% during active development and multi-command agent executions.
  - Retain full audit trail for security-critical actions: blocks (`preflight-blocked`), warnings (`post-warning`), remediation requests (`post-remediation`), verification outcomes (`remediation-verified`, `remediation-failed`), errors (`inspection-error`), statistics resets, and runtime bootstrap.
  - In `"off"` mode, suppresses all audit file operations (zero I/O) for headless CI/CD runs and resource-constrained environments.
  - Lower default bounded rotation limit from 2 MiB to 512 KiB per archive (`512 * 1024` bytes), configurable via `telemetry.maxBytes`.
  - Cache verified state directory permissions in-process (`verifiedStateDirs`) to eliminate redundant `mkdirSync` and `lstatSync` filesystem calls on every event write.
- **Environment Variable Controls for Test Runners & Pipelines:**
  - Add `OPENCODE_GUARDIAN_LOG_LEVEL=violations|all|off` to dynamically control log verbosity without touching project configuration files.
  - Add `OPENCODE_GUARDIAN_TELEMETRY=off|0|false` to immediately silence disk I/O when running automated test suites (`npm test`, Jest, Vitest, pytest).
  - Add `OPENCODE_GUARDIAN_MAX_LOG_BYTES=<number>` for dynamic log size threshold overrides.
- **OpenCode v2.2.7+ – v2.3.0 Standardized Shell Output & Signal Termination:**
  - Parse standardized `"Exit code: N"` lines at the end of shell outputs directly in `src/evidence.ts` when metadata is absent or stripped.
  - Detect signal terminations (`Command killed by signal`) and timeouts (`Command timed out`) from v2.2.7+ CLI outputs and classify them accurately as verification failures rather than unexpected exceptions.
- **Expanded Read-Only VCS Tools:**
  - Register `diff`, `git_diff`, `log`, `git_log`, `show`, `git_show` in `KNOWN_READ_ONLY_TOOLS` in `src/agent-capability.ts`, preventing read-only git inspection commands from being misclassified as mutation channels.
- **Engine, Lifecycle & TUI Hardening:**
  - Fix temporal dead zone (TDZ) initialization order of `runtimeByDirectory` in V2 `setup` abort listeners.
  - Fix syntax error in `src/index.ts` handler closing brace.
  - Standardize condition statements in `src/tui.tsx` reset action to satisfy strict oxlint checks.
- **Test Suite Expansion & Real OpenCode v2.3.0 Verification:**
  - Add 16 new automated tests across `tests/telemetry-config-validation.test.mjs`, `tests/telemetry-optimization.test.mjs`, and `tests/plugin-telemetry-integration.test.mjs`, bringing test suite total to **797 tests** (100% passing).
  - Verified with live OpenCode v2.3.0 CLI standalone server execution and 6/6 host acceptance security checks.

Validation on Node 26.13.1 / OpenCode v2.3.0: 797 tests, strict TypeScript checks (`--strict --exactOptionalPropertyTypes`), Oxlint (0 warnings, 0 errors), smoke test, 18 simulated multi-turn scenarios, and live V2 host acceptance passed.

## 0.13.0 — 2026-10-23

- Introduce hardened, bounded streaming loop watcher (`StreamLoopWatcher` in `src/stream-loop.ts`) shared across both OpenCode V1 and V2 host adapters.
- V1 stream tracking: inspects `message.part.updated` strictly for active assistant messages; automatically disables inspection upon user turn start, assistant completion, or session idle/interruption.
- V2 stream tracking: natively consumes `session.text.started|delta|ended` and `session.reasoning.started|delta|ended` events with incremental delta concatenation (2,048-char bounded tail).
- Support full rule configuration semantics (`error`, `warn`, `off`) in both string and object formats (`{ severity: "warn" }`); `warn` mode logs warnings and dispatches advisory toast notifications without interrupting output.
- Concurrency & project isolation: per-response mutex locks prevent duplicate interrupt calls on simultaneous parts; V2 event ingestion continues non-blocking during asynchronous project resolution.
- Timeout & retry gating: adds 3-second interrupt timeout (`AbortSignal.timeout(3000)`); bounded retry allows at most three attempts per response on continued stream growth, suppressing overlapping retries on ambiguous timeouts.
- Quoted literal fixture protection: excludes short quoted numeric and hex literals (15–128 characters) from low-entropy and cycle false positives, preventing legitimate test hashes from triggering blocks.
- Extended period support: detects longer periodic sentence structures up to 512 UTF-16 code units within the 2,048-character inspection window.
- Telemetry & TUI status: introduces `stream-interrupt-requested` audit event, toast notifications, and TUI status indicator (`▲ stream stop requested`).
- Add regression coverage in `tests/stream-loop-hardening.test.mjs` (16 new tests, bringing total suite to 781 tests).

Validation on Node 24.22.0: 781 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.13.0.

## 0.12.5 — 2026-10-22

- Introduce language-agnostic **degenerative reasoning and text loop breaker** (`detectDegenerativeLoop` in `src/degeneration.ts`) stopping runaway token loops (such as DeepSeek V4.1 Flash *"Hmm..."*, Kimi 2.7 Chinese/Japanese repeating token cascades, runaway punctuation, or code repeats like *"None, None, None..."*).
- Integrate post-turn degenerative loop detection into `runtime/circuit-breaker` rule (`src/rules/circuit-breaker.ts`), checking assistant reasoning and text parts in the current turn and generating targeted remediation prompts.
- Implement **live in-flight streaming abort** in both V1 and V2 host adapters (`src/index.ts`) on `message.part.updated` events with a strided tail check ($\ge 40$ chars growth) running in $< 0.02$ ms, immediately invoking `client.session.abort` or `context.session.interrupt` to preserve the user's token budget and prevent wasted generation.
- Add negative false-positive exemptions for Markdown table rows (`|---|---|`), banner comment dividers (`// ===`), hash dividers, small test array fixtures, and normal code loops.
- Add regression coverage in `tests/degenerative-loops.test.mjs` (24 new tests covering English, Chinese, Japanese, Turkish, code tokens, low-entropy collapse, circuit breaker integration, and V1/V2 in-flight stream aborts).

Validation on Node 24.22.0: 765 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.5.

## 0.12.4 — 2026-10-22

- Recognize native `write` tool payloads in preflight and telemetry categories; reject hardcoded credentials and source truncation placeholders while allowing safe file writes.
- Resolve the active session directory before V2 tool preflight and before-edit observation, ensuring multi-project environments evaluate strict per-project configuration without guessing directories from incomplete creation events.
- Install V2 auxiliary model guards independently of the initial project's secret setting and evaluate effective settings per request; support dynamic config updates and clean disposer teardown.
- Redact connection-string passwords with empty usernames or absent paths (including Redis, MySQL, Postgres URLs) while preserving URI structure and surrounding punctuation.
- Record structured replacement edits (including empty replacement and deletion operations) and individual affected paths as mutations in evidence tracking, ensuring stale test executions cannot satisfy post-change verification requirements.
- Inspect each patch file independently for undeclared dependencies (`no-ghost-deps`), retaining each file's language and nearest manifest boundaries across mixed-language and documentation edits.
- Add regression coverage in `tests/source-audit-fixes.test.mjs` (10 new tests).

Validation on Node 24.22.0: 741 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.4.

## 0.12.3 — 2026-10-21

- Expand in-progress and ongoing work reporting detection across all 13 supported international locales (English, Turkish, Spanish, Portuguese, French, German, Russian, Arabic, Hindi, Chinese, Japanese, Korean, Indonesian).
- Subagents reporting ongoing progress in any supported language (e.g., *"en progreso"*, *"trabajo en curso"*, *"en cours"*, *"in Bearbeitung"*, *"в процессе"*, *"قيد التنفيذ"*, *"काम जारी है"*, *"进行中"*, *"進行中"*, *"진행 중"*, *"sedang berlangsung"*) are recognized with `isInProgress === true` and never falsely blocked by `task/completion-gate`.
- Wire `REPORT_TERMS` in `locale-intents.ts` with explicit `inProgress` phrases and connect `classifyAgentReport` to `classifyInternationalAgentReport`.
- Add test coverage across all 11 international languages in `tests/multilingual-task.test.mjs` and `tests/subagent-progress-completion-gate.test.mjs`.

Validation on Node 24.22.0: 731 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.3.

## 0.12.2 — 2026-10-21

- Protect subagents and in-progress execution turns from false-positive completion gate blocking. Subagents reporting progress, step outcomes or communicating with their parent orchestrator without claiming task completion (`!report.isClosing`) pass through cleanly.
- Add `IN_PROGRESS_REGEX` and Unicode/Turkish-aware (`normalizeReportText`) classification in `locale-intents.ts` supporting Turkish and English ongoing work statements (*"işlem devam ediyor"*, *"çalışmaya devam ediyorum"*, *"ara rapor"*, *"durum güncellemesi"*, *"devredildi"*, *"work in progress"*, *"ongoing"*, *"investigating"*, etc.).
- Prevent false-positive completion-gate triggers when an orchestrator delegates work to a subagent or pauses for child execution.
- Retain strict verification enforcement when an agent explicitly claims completion (`report.isClosing === true`): required test checks and unresolved tool failures continue to be strictly gated.
- Add `ANTI_DISTRACTION_DIRECTIVE` in the remediation engine preventing agents from inspecting Guardian's plugin source code or audit logs.
- Standardize actionable remediation prompts across all 14 rules with numbered `ACTION REQUIRED:` directives.
- Add regression tests covering subagent progress reporting, orchestrator delegation, and completion validation.

Validation on Node 24.22.0: 730 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.2.

## 0.12.1 — 2026-10-20

- Documentation alignment and verification reporting maintenance.
- Maintain full 14-discipline rule coverage and bounded edit integrity heuristics.

Validation on Node 24.22.0: 725 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.1.

## 0.12.0 — 2026-10-20

- Normalize supported test counts and outcome reasons; reject zero-test, skipped-only and conflicting summaries as proof of required verification.
- Compare explicit current passed-test counts with fresh observations and distinguish user cancellation from test collection failures.
- Observe bounded whole-file edits through V1/V2 hooks; report suspicious content loss as advisory and reject source truncation placeholders in strict preflight.
- Add production dependency advisories and optional `productionOnly` enforcement; preserve test, build-tool and type-only imports.
- Share credential formats between file-write detection and output redaction.
- Improve lexical checks for stubs, swallowed errors and test bypasses; retain JS private fields/template execution and trusted prose exceptions.
- Enforce research-only constraints and tighten baseline, Git repository/refspec and hook-bypass authorization.
- Add a fourteen-discipline positive/negative corpus and focused regressions. See [coverage and limitations](docs/discipline-coverage.md); no new real-host or interactive TUI acceptance is claimed.

Validation on Node 24.22.0: 725 tests, standard/strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. Package metadata and documentation identify v0.12.0; historical live-host acceptance retains its original versions and results.

## 0.11.2 — 2026-10-20

- Sanitize all own `Error` properties recursively, including non-enumerable `cause`, aggregate errors and provider metadata, without modifying the original error.
- Remove executable serialization callbacks such as `toJSON` from sanitized values, and preserve reserved JSON keys without changing object prototypes.
- Read native V1 `session.deleted` events through `properties.info.id` and clear the associated task and capability state.
- Cancel stale V1 idle inspections on session deletion, plugin disposal and new human prompts, including attachment-only prompts.
- Prevent cancelled capability queries from repopulating deleted-session caches; clear previous task guidance on a new human turn.
- Honor V1 mutation-tool `deny`/`ask` rules and shared file-edit restrictions when deciding whether a child may remediate automatically.
- Add 19 debugging regressions and correct the capability test that treated enabled `apply_patch` as an override for an edit denial.

Validation on Node 24.22.0: 619 tests, strict TypeScript checks, lint, smoke test and 18 simulated scenarios passed. See the [Verification and Acceptance Report](docs/verification-report.md) for packaging checks and historical host-acceptance boundaries.
