import { type MeshMessageKind } from "./types.js";
export declare function verifyMeshMetadata(sessionID: string | undefined, valueOrMetadata: unknown, expectedKind?: MeshMessageKind | readonly MeshMessageKind[], expectedOwner?: string): boolean;
/**
 * Per-node trust: only provenance carried by this exact object counts.
 * Nested `payload`/`info`/`state` metadata is intentionally ignored here so a
 * verified child can never vouch for a sibling or parent field (HI-R088).
 */
export declare function isDirectlyTrustedMeshMessage(value: unknown, sessionID?: string, expectedKind?: MeshMessageKind | readonly MeshMessageKind[]): boolean;
export declare function isTrustedMeshMessage(value: unknown, sessionID?: string, expectedKind?: MeshMessageKind | readonly MeshMessageKind[]): boolean;
/**
 * @deprecated Permissive legacy check: trusts unverified metadata flags (for example
 * `opencode-guardian`/`opencode-smart-questions`) and an optional session. Security-sensitive callers
 * (context processing/pruning) MUST use {@link isVerifiedMeshProtectedPart}
 * (`part`, `sessionID`, `parentMessage`), which requires ledger-verified provenance.
 */
export declare function isMeshProtectedPart(part: unknown, parentMessage?: unknown, sessionID?: string): boolean;
/**
 * Strict session-bound check: requires a non-empty sessionID and a
 * ledger-verified provenance token; never trusts session-less owner flags.
 */
export declare function isVerifiedMeshProtectedPart(part: unknown, sessionID: string, parentMessage?: unknown): boolean;
/**
 * Provenance-verified sanitized marker: requires a concrete sessionID and a
 * ledger token whose stored claims match the envelope.
 */
export declare function wasMeshSanitized(valueOrMetadata: unknown, sessionID?: string, owner?: string): boolean;
/**
 * Provenance-verified bounded marker. A shaped `boundedBy` claim or a bare
 * `hiOutput.bounded` flag can be copied/forged, so only a mesh token minted for
 * this session with the same claim skips output bounding.
 */
export declare function wasMeshBounded(valueOrMetadata: unknown, sessionID?: string): boolean;
