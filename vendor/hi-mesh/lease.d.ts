import { type MeshLeaseKind, type MeshSessionLease } from "./types.js";
export declare const DEFAULT_LEASE_TTL_MS: Record<MeshLeaseKind, number>;
export declare class MeshLeaseCapacityError extends Error {
    constructor(scope?: "sessions" | "session-leases");
}
export declare function acquireSessionLease(input: {
    sessionID: string;
    owner: string;
    kind: MeshLeaseKind;
    ttlMs?: number | undefined;
    reason?: string | undefined;
}): () => void;
export declare function getBlockingSessionLease(sessionID: string, callerKind: MeshLeaseKind, callerOwner?: string): MeshSessionLease | undefined;
export declare function isSessionWaitingOnUser(sessionID: string): boolean;
export declare function isSessionRemediating(sessionID: string): boolean;
