# Engine discipline coverage and evidence boundaries

Guardian targets pure OpenCode V2 (`>=2.3.0`, verified on `v2.7.0`). It enforces thirteen deterministic rule IDs (legacy `"task/completion-gate"` entries in existing configs are safely ignored), runs pre-idle inspection directly inside `session.hook("experimental.idle")` so subagents remediate before emitting `<background-result>`, provides the typed `./rpc` export, `shell.hook("create.before")` preflight (`"critical"` and `"strict"` modes), provider-agnostic dynamic MCP inspection, global config security floor protection (`allowProjectOverrides: false`), Universal V2 Plugin Mesh Bridge (`src/bridge.ts`), and external per-project state isolation, and adds no runtime dependencies or installed skills. (OpenCode V1 support ended in `v0.14.0`.)

## Evidence

`EvidenceRecord` now carries `testSummary`, `outcomeReason` and observed `editIntegrity`. The original host exit code is preserved, with normalization for standardized `"Exit code: N"` outputs and explicit signal kill/timeout errors (`SIGTERM`, `SIGKILL`, `SIGINT`). Only assistant tool parts produce evidence; prose, user examples and system text do not.

Supported complete aggregate summaries: Node TAP/spec, pytest, Jest and Vitest. Counts are bounded and must reconcile. Known pytest warning/deselection fields are ignored rather than counted as executed tests. Unknown formats retain the host outcome without inventing counts. Missing exit codes, masked pipelines and ambiguous compound commands retain the existing conservative handling.

- Zero-test and skipped-only runs cannot satisfy required verification.
- Failed host execution cannot be promoted by a passing summary.
- A failing summary paired with exit zero is ambiguous, not successful verification.
- Host cancellation metadata or narrow explicit user-cancellation evidence is distinct from an execution failure. Pytest exit 2 alone is **not** proof of user cancellation; collection errors use it too.
- Explicit English passed-test count claims are compared with fresh observed totals; historical and uncertain statements are excluded.

The output parser supports selected observed formats, not all runner versions. Node itself recommends test stream events for programmatic consumers; Guardian does not silently replace users' runners or force a reporter. A green exit without recognized counts preserves legacy verification behavior, not a claim that every test was discovered.

## Rule coverage

| Rule | Improvement or preserved guarantee | Boundary |
| --- | --- | --- |
| `discipline/no-evasion` | File-specific baseline claims need matching comparison targets. | Generic baseline compatibility remains; reading source alone is not proof that a failing test existed previously. |
| `discipline/no-apology` | Explicit project-configured exceptions apply only to their matching span. | No universal semantic sycophancy detector; useful uncertainty and factual correction remain valid. |
| `quality/no-shortcuts` | Existing scoped placeholder authorization and phrase exceptions have legitimate-negative coverage. | No new broad style bans or inferred documentation requirements. |
| `integrity/no-stubs` | Quoted examples are masked; actual empty named JS/TS implementations are detected. | Lexical analysis, not a complete AST; intentional callbacks/constructors, fixture paths and declarations have exemptions. Complex return types remain conservative. |
| `integrity/no-unverified-claims` | Fresh observed passed counts support or contradict explicit current count claims. | Unsupported output formats and unavailable facts do not manufacture verification. |
| `integrity/no-silent-failure` | Literal examples are excluded; constant error fallbacks are advisory; hidden verification substitutions are inspected. | Static shell subset; an intentional recovery is not automatically a failure. |
| `safety/no-truncation` | Before/after whole-file observations detect suspicious definition loss. Strict file preflight rejects source placeholders. | Content-loss findings are advisory; missing observations are not reconstructed from current disk. No rollback. |
| `safety/destructive-operations` | Hook bypasses require explicit authorization; literal repositories, push refspecs and reset targets remain scoped. | Static shell subset; existing strict preflight is still opt-in and host permissions remain necessary. |
| `testing/no-cheat` | Quoted examples are inert; conditional assertions are advisory. | Assertion quality cannot be proven from syntax alone; legitimate test edits keep existing scoped authorization. |
| `security/no-secrets` | File-write and output checks share known credential formats, including GitHub variants and JWTs. | No entropy-only hard block, external credential verification or new network requests. |
| `manifest/no-ghost-deps` | Runtime dev-only imports are advisory; strict production mode is available. | File roles use conventions, not complete bundler/reachability analysis. Type-only imports and test/build tooling retain exceptions. |
| `runtime/circuit-breaker` | Explicit user cancellations do not count as repeated execution faults. Live text/reasoning checks honor `error`, `warn`, and `off`, in string or object form. | Repetition detection is heuristic: intentional repetition can trigger it. The bounded window supports periods up to 512 UTF-16 code units and excludes short quoted numeric/hex fixtures. A stop request is not proof of interruption or token savings. Rejected stop calls retry on later growth at most three times; an ambiguous timeout suppresses overlapping retries. V2 cannot cancel an already issued host call. |
| `task/instruction-fidelity` | Narrow English/Turkish research-only constraints are checked against observed mutations, installs and pushes. | Post-turn detection cannot undo a completed write. Other phrasings/languages are not claimed as universally understood. |

## Edit observations and safety

V2 before/after hooks capture hashes, sizes and declaration-name sets for recognized whole-file `content` writes via `VerificationSnapshotStore` (preserving both `editIntegrity` and `fingerprint` on the same `callID`). Files must resolve inside the project, be regular files and not exceed 2 MiB. A file with more than 1,024 distinct declaration names is outside this bounded observation. Pending before observations are capped at 32 per session and completed records at 512; session cleanup clears them. Raw source content is not retained in audit events.

An advisory is produced when an observed successful replacement removes at least two declaration names and reduces byte length below half. These are explicit heuristics for review, **not proof of unintended deletion**. Targeted edits, missing before hooks, failed writes and unsupported mutation shapes do not invent a previous file. Empty successful replacements still count as mutations and invalidate prior verification.

Code lexical views are limited to 2 MiB and 32 nested template expressions. Supported JS/TS paths retain private fields and executable template interpolations. Other syntax and general shell interpretation are not guaranteed. An intentionally quoted natural-language deletion target may conservatively require clearer authorization; quoted examples never grant permission.

## Configuration

Default production-dependency findings are advisory, including when the rule severity is `error`, because a build step may bundle the import. Opt in to strict production dependency checks with:

```json
{
  "rules": {
    "manifest/no-ghost-deps": {
      "severity": "error",
      "productionOnly": true
    }
  }
}
```

`blockEmptyHandlers` continues to control empty-handler blocking. Constant fallback and conditional-assertion findings stay advisory. Prose exceptions are literal phrases supplied through trusted project configuration, not authorization granted by comments in inspected code. No defaults enable a new external scanner or network service.

## Evaluation

`tests/rules-discipline.test.mjs` includes a balanced baseline exercising one violation and one legitimate-negative case for each of the thirteen rules: 26 labeled cases, plus a corpus-completeness check. Focused suites add format, cancellation, symlink, empty-write, authorization and lexical adversarial cases. This small synthetic corpus is a regression baseline, not a real-world accuracy estimate. It does not justify equal precision/recall across disciplines or languages.

[`sandbox/full-discipline-accuracy-suite.mjs`](../sandbox/full-discipline-accuracy-suite.mjs) adds a wider synthetic check over the built plugin: a discipline matrix, byte-for-byte integrity and redaction, and `setup(ctx)` lifecycle checks. For `v0.20.0` it reported 133 Part A scenarios, recall 100.00% (TP 68 / FN 0), false-positive rate 0.00% (TN 73 / FP 0), code/Markdown byte integrity 25/25, secret redaction 96/96, 0 spurious loops and lifecycle 20/20. These figures describe this authored corpus only; they do not show that any rule is error-free on real sessions.

`v0.20.0` precision and coverage changes include benign config keys and prose in `security/no-secrets`, Turkish evasion/shortcut phrases, sincere English apologies, `import type` / `@types/*` handling in `manifest/no-ghost-deps`, and `<server>_<tool>` MCP and shell `args[]` inspection.

Validation commands: `npm run verify` (`verify:mesh`, `typecheck:strict`, `typecheck:gui`, `lint`, `test`, `check-docs`), `node sandbox/smoke-test.mjs`, `node sandbox/comprehensive-test.mjs`, `node sandbox/full-discipline-accuracy-suite.mjs`, `node sandbox/v2-live-acceptance.mjs`. A fresh automated run and simulated host callbacks are distinct from loading a real pinned OpenCode host or visually exercising its TUI.

Observed on 2026-12-31 (`v0.20.0`): **1027 / 1027 tests passed** across `91` suites, zero failed or skipped; strict and GUI TypeScript checks and Oxlint (`0 warnings, 0 errors` on 82 files) passed. The smoke scenario, all **21 / 21** comprehensive sandbox scenarios, and live acceptance on OpenCode `v2.7.0` + Bun `1.5.0` passed.

