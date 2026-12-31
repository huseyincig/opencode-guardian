import { type OpenCodeHandoff } from "./types.js";
export declare function createMeshHandoffId(source: string, sessionID: string, turnKey: string, ruleOrReasonIds: readonly string[], sequence?: number): string;
/**
 * Contract (HI-M05): throws `TypeError` for any value `parseMeshHandoff` would reject
 * (bad action/kind/autoSelect/source/handoffId, or kind=approval with autoSelect=allowed).
 * An omitted `source` keeps the legacy `guardian` default; an explicit invalid one throws.
 */
export declare function formatMeshHandoff(handoff: Omit<OpenCodeHandoff, "version" | "source"> & {
    source?: string | undefined;
}): string;
export declare function parseMeshHandoff(text: unknown, options?: {
    requireRemediationMarker?: boolean;
    allowedSources?: readonly string[];
} | boolean): OpenCodeHandoff | null;
/**
 * Bounded iterative walk with the precedence message subtree, own verified
 * texts, then prompt subtree. Cycles, excessive depth/node counts and hostile
 * accessors fail closed (null) instead of overflowing the stack or throwing.
 */
export declare function extractTrustedMeshHandoff(source: unknown, sessionID?: string): OpenCodeHandoff | null;
export declare function extractCurrentTurnMeshHandoff(messages: unknown, sessionID?: string): OpenCodeHandoff | null;
export declare function setActiveMeshHandoff(sessionID: string, handoff: OpenCodeHandoff, timestamp?: number): boolean;
export declare function getActiveMeshHandoff(sessionID: string, maxAgeMs?: number): OpenCodeHandoff | undefined;
export declare function consumeActiveMeshHandoff(sessionID: string, maxAgeMs?: number): OpenCodeHandoff | undefined;
export declare function invalidateActiveMeshHandoff(sessionID: string): OpenCodeHandoff | undefined;
export declare function clearActiveMeshHandoff(sessionID: string): void;
