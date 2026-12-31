# OWASP Agentic Top 10 (2026): Guardian Coverage and Safety Limits

Documentation for OpenCode Guardian **v0.20.0**.

This document maps OpenCode Guardian's architecture and guardrails to the **OWASP Top 10 for Agentic Applications (2026)** framework. It serves as an evidence-linked engineering mapping of current capabilities and explicit non-goals.

Sources:
- [OWASP Top 10 for Agentic Applications (2026)](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
- Erik Meijer, *"Guardians of the Agents"*, *Communications of the ACM*, December 2025 ([DOI: 10.1145/3777544](https://doi.org/10.1145/3777544))
- Adversa AI, *"GuardFall: Shell Command Security Flaws in Autonomous Agents"*, June 2026

---

## Risk-by-Risk Coverage Matrix

| OWASP Risk | Guardian Defense Mechanisms | Explicit Limitations & Non-Goals |
| :--- | :--- | :--- |
| **ASI01 – Agent Goal Hijack** | Task contracts extract supported human intent patterns. Quoted examples, code snippets and synthetic messages are filtered. Instruction-fidelity checks current instructions, including narrow English/Turkish research-only constraints. | Not a general prompt-injection filter; research-only checks run after the turn and cannot undo mutations. Other task-contract languages do not imply equivalent research-only coverage. |
| **ASI02 – Tool Misuse** | Post-turn inspection evaluates tool calls against 13 rules. Optional strict preflight intercepts recognized destructive shell forms, secret-bearing writes and source truncation placeholders. Destructive-operation inspection scopes supported authorization to literal paths, repositories and refspecs. MCP `<server>_<tool>` names and shell `args[]` are inspected. | The destructive-operation rule defaults to `warn`; other rules may block remediation completion. Post-turn findings cannot undo commands. Static preflight is not a substitute for host sandboxing. |
| **ASI03 – Identity & Privilege Abuse** | Deletion authorization requires explicit, literal path matches. Consent to delete a file does not grant permission to escalate privileges via `sudo`. GUI settings writes are limited to the global Guardian config with symlink and `.opencode` refusal. | Does not authenticate human identity or replace container/OS user privilege boundaries. |
| **ASI04 – Agentic Supply Chain** | `manifest/no-ghost-deps` cross-checks imports against supported manifests. Runtime JS/TS dev-only imports are advisory by default, with optional `productionOnly` enforcement. CI includes dependency audit gates. The vendored `hi-mesh` build is checked against pinned SHA-256 digests. | File-role conventions do not establish complete production reachability. Digest pinning is not signature verification, and external plugin authenticity is not verified; dependency audits reported 0 vulnerabilities for v0.20.0 at release time. |
| **ASI05 – Unexpected Code Execution** | Strict preflight detects destructive shell forms, GuardFall obfuscations (quote removal, `$IFS`, active backticks), and decoded Base64 pipelines piped into shells. | Not a full shell interpreter; dynamic payloads and unknown custom tools fall outside static preflight checks. |
| **ASI06 – Memory & Context Poisoning** | Synthetic remediation turns are segregated. Normalized verification records come from observed assistant tool parts, not plain context memories or prose. | Does not attest tool-output authenticity or manage external vector databases and persistent third-party memory stores. |
| **ASI07 – Insecure Inter-Agent Communication** | OpenCode V2 message normalization (`normalizeV2Messages`) validates structured tool parts, `shell`, and `agent-switched` entries before inspection. Synchronous `subagent` handoffs finalize before the parent consumes the delegated result, while `background === true` subagents are isolated from the blocking handoff path. | Does not implement inter-agent TLS or cryptographic envelope signing between distributed agent sidecars; background-agent delivery remains governed by the host runtime. |
| **ASI08 – Cascading Failures** | `runtime/circuit-breaker` flags the same execution failure repeated 3 times without progress; explicit user cancellations are excluded. Bounded `remediationBudget` limits automatic prompt loops. | Post-turn checks do not halt an already running process or provide distributed rollback across external APIs or microservices. |
| **ASI09 – Human-Agent Trust Exploitation** | `integrity/no-unverified-claims` correlates success claims with observed outcomes and explicit current passed counts with fresh supported summaries. Direct contradictions can trigger bounded remediation. | Limited output formats and lexical claim patterns; does not prove general truthfulness or prevent deceptive external UI/social engineering. |
| **ASI10 – Rogue Agents** | `task/instruction-fidelity` blocks unrequested mutations under explicit read-only/research-only prompts and prevents historical refusals; `integrity/no-unverified-claims` catches fabricated verification pass claims. | Does not replace human confirmation for production deployment and destructive infrastructure actions. |

---

## Reproducible Test Regressions

The mappings above are continuously validated through automated domain test suites:
- [`tests/preflight.test.mjs`](../tests/preflight.test.mjs): 17-case synthetic preflight benchmark, GuardFall obfuscated shell rewrites, path scoping, `sudo` privilege escalation, and Windows/generic MCP command preflight.
- [`tests/rules-discipline.test.mjs`](../tests/rules-discipline.test.mjs): 26-case balanced 13-rule baseline (one violation and one legitimate-negative per rule), scoped Git authorization boundaries, recognized MCP shell tools, and literal format/fork-bomb signatures.
- [`tests/rules-completion-and-evidence.test.mjs`](../tests/rules-completion-and-evidence.test.mjs): Supported test-runner counts, outcome semantics, aborted/interrupted tool classification, verification claims, and edit integrity.
- [`tests/secrets-and-redaction.test.mjs`](../tests/secrets-and-redaction.test.mjs): Multi-layer secret redaction across tool outputs and model context, plus example-file credential rules.
- [`tests/runtime-v2-lifecycle.test.mjs`](../tests/runtime-v2-lifecycle.test.mjs): V2 hook lifecycle, session/prompt cancellation, multi-location deduplication, Code Mode, and background job isolation.
- [`sandbox/comprehensive-test.mjs`](../sandbox/comprehensive-test.mjs): 21 end-to-end failure mode and recovery scenarios.

## Operational Visibility

The TUI adds project-scoped, redacted status, activity, diagnostics commands, and visible color-coded toast interventions. Reset requires confirmation and preserves audit events subject to normal rotation. These are operational features, not new cryptographic controls or proof of OWASP-wide protection; live-host V2 (`v2.7.0`) acceptance is documented in [Verification Report](verification-report.md). The Desktop sidebar can also turn protections down (with confirmation for redaction, preflight and restoring defaults), so access to it should be treated as access to Guardian's global settings.
