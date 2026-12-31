# OpenCode V2 Acceptance Result

## v0.20.0 Live OpenCode v2.7.0 + Bun 1.5.0 Host Acceptance

> **Verification Date:** 31 December 2026  
> **Host Environment:** OpenCode `v2.7.0`, Node `26.15.1`, Bun `1.5.0`  
> **Plugin Under Test:** `opencode-guardian@0.20.0` (Pure OpenCode V2)  
> **Acceptance Script:** [`sandbox/v2-live-acceptance.mjs`](../sandbox/v2-live-acceptance.mjs)  
> **Result:** **PASS**

| Stage | Scope | Result |
| :--- | :--- | :---: |
| **1. Packed tarball** | `.tgz` contains the `./gui-experimental` files and export; `.`, `./tui`, `./rpc` and `dist/bridge.js` import in Node `26.15.1` and Bun `1.5.0` | **PASS** |
| **2. Server lifecycle** (simulated host) | V2 hook and RPC registration, preflight, error secret redaction, post-turn remediation and clean-turn clear, `violations` telemetry, disposal | **PASS** |
| **3. TUI** (simulated host) | Additive slots, 7 commands + `/guardian`, `enabled: false` | **PASS** |
| **4. Real CLI host** | `opencode v2.7.0` server loads the packed `dist/index.js` with no plugin load errors | **PASS** |

Stage 4 verifies server loading only. It does not exercise the TUI or Desktop GUI in the real host.

## Native Desktop GUI Visual Verification (OpenCode Desktop v2.7.0)

| Platform | Locale | Result |
| :--- | :---: | :---: |
| Ubuntu 26.04.1 LTS | EN | **PASS** |
| Windows 11 Pro | TR | **PASS** |
| macOS 15.7.9 Sequoia | — | **BLOCKED** (Screen Recording and Accessibility permissions not granted to Terminal.app) |

macOS rendering and interaction are therefore not verified.

---

## Multi-Plugin Mesh & Handoff Verification

Coexistence and handoff security between Guardian and sibling V2 plugins (such as `opencode-smart-questions` and `opencode-hi`) are verified via [`tests/mesh-and-handoff.test.mjs`](../tests/mesh-and-handoff.test.mjs) and [`tests/subagent-and-capability.test.mjs`](../tests/subagent-and-capability.test.mjs):

- **Canonical Wire Build:** `hi-mesh` wire major 1, bridge revision `1.0.0`, vendored in `vendor/hi-mesh/` and checked by [`scripts/verify-mesh-vendor.mjs`](../scripts/verify-mesh-vendor.mjs) (17 SHA-256-pinned files).
- **Protocol & Provenance:** `Symbol.for("opencode.mesh.v1")`, `opencode-mesh.state` RPC (with directory-scoped authorization, bounded lease TTLs up to 10 minutes, and standby RPC failover on primary failure), `[OPENCODE_HANDOFF:v1]` compatibility, and per-session cryptographic provenance tokens (`metadata["opencode-mesh"].token`) verify all trust-critical envelope fields (`owner`, `kind`, `synthetic`, `protected`, `sanitizedBy`, `boundedBy`, `taskID`, `requiredSkills`) against the immutable ledger without falling back to unsigned synthetic flags when a token is tampered, and isolate plugin-local cleanup (`forgetMeshOwnerSession`) from full session deletion (`forgetMeshSession`).
- **Session Leases & Handoffs:** `active_remediation` leases automatically renew via heartbeat during long foreground subagent and idle remediations, track per-instance ownership for clean disposal, and respect `user_interaction` priority; `question_presented` handoffs pause re-blocking until a human reply arrives.
- **Subagent Isolation:** Host `session.permissions` and host-assigned `session.agent` profiles always intersect and override permissive peer mesh role profiles (including `write-requires-approval`); read-only, approval-required, unknown, and `ses_aut_*` automation subagents never receive root self-remediation prompts.
- **Host Compatibility & Supply-Chain Gates:** Live host acceptance is verified on OpenCode `v2.7.0`; `>=2.3.0` peer compatibility (including legacy `session.idle` / `session.status` fallbacks and optional `experimental.idle` / `shell.create.before` hooks) is covered by automated V2 lifecycle tests, not by live runs on older hosts. Dev-dependency auditing (`scripts/check-dev-audit.mjs`) has empty allowlists and fails on any advisory. Historical V1 support ended in `v0.14.0` (see [CHANGELOG.md](../CHANGELOG.md)).
