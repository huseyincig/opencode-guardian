import { type HandoffGlobalState, type MeshCapacityRefusals, type MeshGlobalState } from "./types.js";
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export type OwnDataEntry = {
    accessor: false;
    value: unknown;
} | {
    accessor: true;
};
/** Descriptor-only own-property read: accessors are reported, never invoked; proxies are rejected. */
export declare function ownDataProperty(obj: unknown, key: string): OwnDataEntry | undefined;
export declare function ownData(obj: unknown, key: string): unknown;
/** True for a non-proxy real array (checked without invoking proxy traps). */
export declare function isDataArray(value: unknown): value is unknown[];
/**
 * Descriptor-only deep copy of own enumerable string-keyed DATA properties.
 * Accessors, Proxies, functions and non-plain/exotic values are skipped or
 * rejected fail-closed; getters, traps, toString and valueOf are never invoked.
 */
export declare function copyOwnEnumerableData(value: unknown): Record<string, unknown>;
/** Descriptor-only array element reads; accessors and proxies are flagged invalid and never invoked. */
export declare function ownArrayData(value: unknown): {
    values: unknown[];
    invalid: boolean;
};
export declare function canonicalMeshDirectory(directory?: string): string;
/**
 * Strict directory canonicalization: rejects empty, whitespace, NUL-bearing,
 * relative or unresolvable input. Never returns the `"*"` wildcard.
 */
export declare function strictMeshDirectory(directory?: string): string | undefined;
/**
 * Security-sensitive lease scope: an omitted directory keeps the legacy `"*"`
 * wildcard, but an explicitly supplied invalid/relative directory is rejected
 * (undefined) instead of silently widening to global scope.
 */
export declare function strictLeaseScope(directory?: string): string | undefined;
export declare function isMeshVersionCompatible(version: unknown): boolean;
/** LRU insert for evictable caches/tombstones only; live security state must use setBoundedMapNoEvict. */
export declare function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, max?: number, onEvict?: (evicted: V) => void): void;
/**
 * Never-evict bounded insert for live security state (provenance, interventions).
 * An existing key is updated in place; a new key at capacity first reclaims entries
 * the caller marks reclaimable (expired) and is otherwise refused (returns false).
 */
export declare function setBoundedMapNoEvict<K, V>(map: Map<K, V>, key: K, value: V, max: number, isReclaimable?: (existing: V) => boolean): boolean;
export type GlobalData = {
    present: false;
} | {
    present: true;
    accessor: true;
} | {
    present: true;
    accessor: false;
    value: unknown;
};
/** Descriptor-only read of a globalThis symbol slot: accessors are never invoked. */
export declare function readGlobalData(symbol: symbol): GlobalData;
export declare function getMeshState(): MeshGlobalState;
export declare function resetIsolatedMeshStateForTests(): void;
export declare function getHandoffGlobalState(): HandoffGlobalState;
/** Count one capacity refusal (never throws; no ids or paths are stored). */
export declare function recordMeshCapacityRefusal(kind: "provenanceSessionCapacity" | "provenanceTokenCapacity" | "peerCapacity"): void;
export declare function getMeshCapacityRefusals(): Readonly<MeshCapacityRefusals>;
