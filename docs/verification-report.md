# Verification and Acceptance Report

This document reports the **v0.20.0 automated verification suite and live OpenCode v2.7.0 host acceptance**, evaluated on **31 December 2026** with **Node 26.15.1**, **Bun 1.5.0**, and **OpenCode v2.7.0**. (OpenCode V1 support ended in `v0.14.0`; historical release notes are preserved in [CHANGELOG.md](../CHANGELOG.md).)

---

## Executive Summary

- **Package Version:** OpenCode Guardian `v0.20.0` (Pure OpenCode V2 `>=2.3.0`)
- **Automated Source Suite:** **1027 / 1027 tests passed** across `91` suites (`tests/*.test.mjs`), zero failed or skipped
- **Sandbox:** smoke test passed; **21 / 21** comprehensive scenarios passed
- **Live V2 Host Acceptance:** packed `.tgz` passed in Node `26.15.1` + Bun `1.5.0` and loaded in a real `opencode v2.7.0` server ([details](acceptance-v2.md))
- **Desktop GUI:** Ubuntu (EN) and Windows (TR) visual checks passed; macOS blocked
- **Static & Supply-Chain Gates:** strict and GUI typechecks, Oxlint (`0 warnings, 0 errors` across 82 files), documentation checks, and 0 vulnerabilities in both production and development audits

> v0.20.0 adds the native Desktop sidebar (`./gui-experimental`), the `snapshot` / `update` / `configure` RPCs, the vendored `hi-mesh` wire build, issue #5 secret-detection precision fixes, and OpenCode `v2.7.0` Code Mode and MCP hardening.

---

## Automated Source Verification Results — v0.20.0

| Verification Suite | Target & Description | Result |
| :--- | :--- | :---: |
| **Mesh Vendor** | `npm run verify:mesh`: manifest digest and 17 pinned files | **PASS** |
| **Unit & Regression Suite** | 1027 tests across `91` suites, including `tests/v270-runtime-and-mcp.test.mjs`, `tests/issue5-secrets-precision.test.mjs`, `tests/gui-experimental.test.mjs` and `tests/gui-rpc-and-update.test.mjs` | **1027 / 1027 PASS** |
| **End-to-End Sandbox** | `sandbox/comprehensive-test.mjs` | **21 / 21 PASS** |
| **Smoke Test** | `sandbox/smoke-test.mjs` | **PASS** |
| **Typecheck** | `typecheck:strict` and `typecheck:gui` | **PASS** |
| **Lint** | Oxlint (`src` + `tests`, warnings denied; 82 files) | **PASS** |
| **Documentation & Links** | `scripts/check-docs.mjs` | **PASS** |
| **Production Audit** | `npm audit --omit=dev` | **PASS** (0 vulnerabilities) |
| **Development Audit** | `node scripts/check-dev-audit.mjs` (empty allowlists) | **PASS** (0 vulnerabilities) |
| **Live OpenCode V2 Acceptance** | `sandbox/v2-live-acceptance.mjs` | **PASS** |

## 13-Discipline Accuracy Suite

`sandbox/full-discipline-accuracy-suite.mjs` results for v0.20.0:

| Measure | Result |
| :--- | :--- |
| Part A scenarios | 133 |
| Recall | 100.00% (TP 68 / FN 0) |
| False-positive rate | 0.00% (TN 73 / FP 0) |
| Code/Markdown byte integrity | 100.00% (25/25) |
| Secret redaction | 100.00% (96/96) |
| Spurious loops | 0 |
| Lifecycle checks | 20/20 |

## Native Desktop Visual Verification (OpenCode Desktop v2.7.0)

| Platform | Result |
| :--- | :---: |
| Ubuntu 26.04.1 LTS (EN) | **PASS** |
| Windows 11 Pro (TR) | **PASS** |
| macOS 15.7.9 Sequoia | **BLOCKED** (TCC: Screen Recording and Accessibility not granted to Terminal.app) |

---

## Methodological Boundaries & Limitations

1. **Synthetic Accuracy:** The accuracy figures describe an authored corpus. They are not real-world precision or recall guarantees.
2. **Opt-In Preflight:** Strict preflight is an opt-in safety net (`preflight.enabled: true`) designed to catch common accidental destructive commands and obvious secrets before execution. It is pattern-based and does not replace operating system user permissions, containers, or sandboxing.
3. **Post-Turn Scope:** Post-turn rule violations guide agent behavior and trigger automated remediation, but cannot retroactively reverse an operation that already completed.
4. **Log Rotation & Low-I/O Telemetry:** The per-project event log (`~/.local/state/opencode-guardian/projects/<projectHash>/guardian-events.jsonl`) is bounded by default to 512 KiB (configurable via `telemetry.maxBytes` or `OPENCODE_GUARDIAN_MAX_LOG_BYTES`), with one rotated archive (`guardian-events.jsonl.1`). In default `violations` mode, benign preflight-allowed and clean-turn events bypass disk I/O entirely without creating files inside `<project>/.opencode/`.
5. **Live Coverage:** The real-host CLI check verifies server loading. macOS Desktop rendering is unverified.

---

## Reproducing the Verification Suite

Run all local verification checks from the repository root:

```bash
# Install dependencies
npm ci

# Mesh vendor, typechecks, lint, tests, and docs gate
npm run verify

# Sandbox scenarios and live host acceptance
node sandbox/smoke-test.mjs
node sandbox/comprehensive-test.mjs
node sandbox/full-discipline-accuracy-suite.mjs
node sandbox/v2-live-acceptance.mjs

# Security and package integrity audits
npm audit --omit=dev
node scripts/check-dev-audit.mjs
npm pack --dry-run
```
