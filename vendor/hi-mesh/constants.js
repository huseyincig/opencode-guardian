export const MESH_VERSION = 1;
export const BRIDGE_REVISION = "1.0.0";
export const MESH_SYMBOL = Symbol.for("opencode.mesh.v1");
export const MESH_ISOLATED_SYMBOL = Symbol.for("opencode.mesh.v1.isolated");
// Shared cross-plugin discovery slots (read by Guardian/SmartQuestions); their `v1` is that
// contract's own namespace, not a Hi wire version.
export const COORDINATION_SYMBOL = Symbol.for("opencode.coordination.v1");
export const HANDOFF_STATE_SYMBOL = Symbol.for("opencode.handoff.state.v1");
export const MESH_METADATA_KEY = "opencode-mesh";
export const OPENCODE_HANDOFF_HEADER = "[OPENCODE_HANDOFF:v1]";
export const GUARDIAN_REMEDIATION_MARKER = "[opencode-guardian remediation]";
export const MESH_REMEDIATION_MARKER = "[opencode-mesh remediation]";
export const MESH_STATE_RPC_ID = "opencode-mesh.state";
export const DEFAULT_HANDOFF_TTL_MS = 120_000;
export const CLOSED_HANDOFF_TTL_MS = 10 * 60_000;
export const MIN_MESH_LEASE_TTL_MS = 1_000;
export const MAX_MESH_LEASE_TTL_MS = 600_000;
export const MAX_BOUNDED_SESSIONS = 512;
export const MAX_TOKENS_PER_SESSION = 128;
export const DEFAULT_PROVENANCE_TTL_MS = 60 * 60_000;
export const MIN_PROVENANCE_TTL_MS = 1_000;
export const MAX_PROVENANCE_TTL_MS = 24 * 60 * 60_000;
export const MESH_SKILL_PROVIDER_TIMEOUT_MS = 2_000;
