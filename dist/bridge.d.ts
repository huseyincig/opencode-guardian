import { acquireSessionLease as acquireCanonicalSessionLease, type MeshAgentProfile, type MeshLeaseKind } from "../vendor/hi-mesh/public.js";
export * from "../vendor/hi-mesh/public.js";
export { MESH_STATE_RPC_DEFINITION } from "../vendor/hi-mesh/rpc-definition.js";
export { resetMeshStateForTests } from "../vendor/hi-mesh/rpc.js";
/** Canonical acquire (throws `MeshLeaseCapacityError` at capacity), tagged with a local renewal token. */
export declare function acquireSessionLease(input: Parameters<typeof acquireCanonicalSessionLease>[0]): (() => void) & {
    leaseToken: string;
};
/**
 * Extends a live lease in place so its original release function stays valid
 * (re-acquiring would replace the record). Never revives an expired lease.
 */
export declare function renewSessionLease(input: {
    sessionID: string;
    owner: string;
    kind: MeshLeaseKind;
    ttlMs?: number | undefined;
    leaseToken?: string | undefined;
}): boolean;
/**
 * Overrides the canonical first-registered-wins lookup: every in-scope resolver is asked and the
 * most restrictive answer wins. Exact-directory resolvers take precedence over `"*"` ones.
 */
export declare function resolveMeshAgentProfile(sessionID: string, directory?: string, options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<MeshAgentProfile | undefined>;
/** Canonical clear is owner-agnostic; `expectedOwner` keeps Guardian from erasing a sibling's record. */
export declare function clearMeshIntervention(sessionID: string, expectedOwner?: string): void;
/** Drops only `owner`'s provenance, leases and intervention; sibling plugins' state is untouched. */
export declare function forgetMeshOwnerSession(sessionID: string, owner: string): void;
