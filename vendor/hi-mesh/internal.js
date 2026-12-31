import { realpathSync } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { types } from "node:util";
import { HANDOFF_STATE_SYMBOL, MAX_BOUNDED_SESSIONS, MESH_ISOLATED_SYMBOL, MESH_SYMBOL, MESH_VERSION } from "./constants.js";
export function isRecord(value) {
    return Boolean(value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        !types.isProxy(value));
}
/** Descriptor-only own-property read: accessors are reported, never invoked; proxies are rejected. */
export function ownDataProperty(obj, key) {
    if (!obj || typeof obj !== "object" || types.isProxy(obj))
        return undefined;
    try {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc)
            return undefined;
        return "value" in desc ? { accessor: false, value: desc.value } : { accessor: true };
    }
    catch {
        return undefined;
    }
}
export function ownData(obj, key) {
    const entry = ownDataProperty(obj, key);
    return entry && !entry.accessor ? entry.value : undefined;
}
/** True for a non-proxy real array (checked without invoking proxy traps). */
export function isDataArray(value) {
    return Boolean(value && typeof value === "object" && !types.isProxy(value) && Array.isArray(value));
}
const DROP_OWN_DATA = Symbol("drop-own-data");
const MAX_OWN_DATA_DEPTH = 16;
function cloneOwnData(value, depth, seen) {
    if (value === null || value === undefined)
        return value;
    if (typeof value !== "object") {
        return typeof value === "function" ? DROP_OWN_DATA : value;
    }
    if (types.isProxy(value))
        return DROP_OWN_DATA;
    if (seen.has(value))
        return seen.get(value);
    if (depth > MAX_OWN_DATA_DEPTH)
        return DROP_OWN_DATA;
    if (isDataArray(value)) {
        const array = ownArrayData(value);
        if (array.invalid)
            return DROP_OWN_DATA;
        const copy = [];
        seen.set(value, copy);
        for (const item of array.values) {
            const cloned = cloneOwnData(item, depth + 1, seen);
            copy.push(cloned === DROP_OWN_DATA ? undefined : cloned);
        }
        return copy;
    }
    let proto;
    try {
        proto = Object.getPrototypeOf(value);
    }
    catch {
        return DROP_OWN_DATA;
    }
    if (proto !== Object.prototype && proto !== null)
        return DROP_OWN_DATA;
    let keys;
    try {
        keys = Object.getOwnPropertyNames(value);
    }
    catch {
        return DROP_OWN_DATA;
    }
    const copy = {};
    seen.set(value, copy);
    for (const key of keys) {
        let enumerable = false;
        try {
            enumerable = Object.getOwnPropertyDescriptor(value, key)?.enumerable === true;
        }
        catch {
            continue;
        }
        if (!enumerable)
            continue;
        const entry = ownDataProperty(value, key);
        if (!entry || entry.accessor)
            continue;
        const cloned = cloneOwnData(entry.value, depth + 1, seen);
        if (cloned === DROP_OWN_DATA)
            continue;
        // Define rather than assign so a "__proto__" key cannot hit a setter.
        Object.defineProperty(copy, key, {
            value: cloned,
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return copy;
}
/**
 * Descriptor-only deep copy of own enumerable string-keyed DATA properties.
 * Accessors, Proxies, functions and non-plain/exotic values are skipped or
 * rejected fail-closed; getters, traps, toString and valueOf are never invoked.
 */
export function copyOwnEnumerableData(value) {
    const cloned = cloneOwnData(value, 0, new WeakMap());
    return isRecord(cloned) ? cloned : {};
}
/** Descriptor-only array element reads; accessors and proxies are flagged invalid and never invoked. */
export function ownArrayData(value) {
    if (!value || typeof value !== "object")
        return { values: [], invalid: false };
    if (types.isProxy(value))
        return { values: [], invalid: true };
    if (!Array.isArray(value))
        return { values: [], invalid: false };
    const lengthEntry = ownDataProperty(value, "length");
    const length = lengthEntry && !lengthEntry.accessor ? lengthEntry.value : undefined;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
        return { values: [], invalid: true };
    }
    const values = [];
    for (let index = 0; index < length; index += 1) {
        const entry = ownDataProperty(value, String(index));
        if (!entry)
            continue;
        if (entry.accessor)
            return { values: [], invalid: true };
        values.push(entry.value);
    }
    return { values, invalid: false };
}
export function canonicalMeshDirectory(directory) {
    if (typeof directory !== "string" || !directory.trim() || directory.includes("\0")) {
        return "*";
    }
    const trimmed = directory.trim();
    if (!isAbsolute(trimmed))
        return "*";
    try {
        return realpathSync(trimmed);
    }
    catch {
        try {
            return resolvePath(trimmed);
        }
        catch {
            return "*";
        }
    }
}
/**
 * Strict directory canonicalization: rejects empty, whitespace, NUL-bearing,
 * relative or unresolvable input. Never returns the `"*"` wildcard.
 */
export function strictMeshDirectory(directory) {
    if (typeof directory !== "string" || !directory.trim() || directory.includes("\0")) {
        return undefined;
    }
    const trimmed = directory.trim();
    if (!isAbsolute(trimmed))
        return undefined;
    try {
        return realpathSync(trimmed);
    }
    catch {
        try {
            return resolvePath(trimmed);
        }
        catch {
            return undefined;
        }
    }
}
/**
 * Security-sensitive lease scope: an omitted directory keeps the legacy `"*"`
 * wildcard, but an explicitly supplied invalid/relative directory is rejected
 * (undefined) instead of silently widening to global scope.
 */
export function strictLeaseScope(directory) {
    // Only an omitted (undefined) directory is legacy-unscoped; null and any other
    // explicit invalid value is rejected.
    if (directory === undefined)
        return "*";
    return strictMeshDirectory(directory);
}
export function isMeshVersionCompatible(version) {
    return typeof version === "number" && Number.isInteger(version) && version === MESH_VERSION;
}
/** LRU insert for evictable caches/tombstones only; live security state must use setBoundedMapNoEvict. */
export function setBoundedMap(map, key, value, max = MAX_BOUNDED_SESSIONS, onEvict) {
    if (map.has(key))
        map.delete(key);
    map.set(key, value);
    while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined)
            break;
        const evicted = map.get(oldest);
        map.delete(oldest);
        if (onEvict) {
            try {
                onEvict(evicted);
            }
            catch {
                // eviction cleanup must never break the caller
            }
        }
    }
}
/**
 * Never-evict bounded insert for live security state (provenance, interventions).
 * An existing key is updated in place; a new key at capacity first reclaims entries
 * the caller marks reclaimable (expired) and is otherwise refused (returns false).
 */
export function setBoundedMapNoEvict(map, key, value, max, isReclaimable) {
    if (map.has(key)) {
        map.set(key, value);
        return true;
    }
    if (map.size >= max && isReclaimable) {
        for (const [k, v] of map) {
            let dead = false;
            try {
                dead = isReclaimable(v);
            }
            catch {
                dead = false;
            }
            if (dead)
                map.delete(k);
            if (map.size < max)
                break;
        }
    }
    if (map.size >= max)
        return false;
    map.set(key, value);
    return true;
}
/** Descriptor-only read of a globalThis symbol slot: accessors are never invoked. */
export function readGlobalData(symbol) {
    try {
        const desc = Object.getOwnPropertyDescriptor(globalThis, symbol);
        if (!desc)
            return { present: false };
        if (!("value" in desc))
            return { present: true, accessor: true };
        return { present: true, accessor: false, value: desc.value };
    }
    catch {
        return { present: true, accessor: true };
    }
}
function freshMeshState() {
    return {
        version: MESH_VERSION,
        peersByKey: new Map(),
        provenanceBySession: new Map(),
        leasesBySession: new Map(),
        interventionsBySession: new Map(),
        roleResolversByKey: new Map(),
        skillProvidersByKey: new Map(),
        promptSkillClaims: new Map(),
        rpcHostsByDir: new Map(),
        remoteInteractionLeases: new Map(),
        remoteInteractionLeaseExpiry: new WeakMap(),
        rejections: { invalidId: 0, versionMismatch: 0, invalidDirectory: 0, total: 0 },
    };
}
const REQUIRED_MESH_MAP_FIELDS = [
    "peersByKey",
    "provenanceBySession",
    "leasesBySession",
    "interventionsBySession",
    "roleResolversByKey",
    "skillProvidersByKey",
    "promptSkillClaims",
    "rpcHostsByDir",
    "remoteInteractionLeases",
];
/** Own, writable DATA property value; accessors are never invoked. */
function ownWritableData(obj, key) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || !("value" in desc) || desc.writable !== true)
        return undefined;
    return { value: desc.value };
}
/**
 * A state we may adopt: extensible plain object (Object.prototype or null prototype),
 * not a Proxy, whose `version` is exactly MESH_VERSION and whose every required map field is an
 * own writable data property holding a Map. Reads use descriptors only, so getters on
 * a foreign object are never executed, and an adopted state is never repaired in place.
 */
function isAdoptableMeshState(value) {
    if (!isRecord(value) || !Object.isExtensible(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return false;
    const version = ownWritableData(value, "version");
    if (!version || !isMeshVersionCompatible(version.value))
        return false;
    for (const field of REQUIRED_MESH_MAP_FIELDS) {
        const entry = ownWritableData(value, field);
        if (!entry || !(entry.value instanceof Map))
            return false;
    }
    return true;
}
/** Private fallback when globalThis mesh symbols throw or are non-writable. */
let isolatedMeshState;
export function getMeshState() {
    const g = globalThis;
    const fallback = () => (isolatedMeshState ??= freshMeshState());
    const tryIsolate = () => {
        const state = isolatedMeshState ?? freshMeshState();
        try {
            g[MESH_ISOLATED_SYMBOL] = state;
            return state;
        }
        catch {
            return fallback();
        }
    };
    const isolatedData = readGlobalData(MESH_ISOLATED_SYMBOL);
    // An accessor (or unreadable) isolated slot is never invoked or written.
    if (isolatedData.present && isolatedData.accessor)
        return fallback();
    if (isolatedData.present && isAdoptableMeshState(isolatedData.value)) {
        // Isolation is sticky: once a valid isolated state exists it stays authoritative.
        return isolatedData.value;
    }
    const primaryData = readGlobalData(MESH_SYMBOL);
    if (primaryData.present && primaryData.accessor)
        return tryIsolate();
    const primary = primaryData.present ? primaryData.value : undefined;
    if (primary === undefined || primary === null) {
        const state = freshMeshState();
        try {
            g[MESH_SYMBOL] = state;
            return state;
        }
        catch {
            return tryIsolate();
        }
    }
    if (isAdoptableMeshState(primary)) {
        return primary;
    }
    // Foreign/frozen/Proxy/incompatible primary: never mutate it.
    return tryIsolate();
}
/** Private fallback when the handoff slot is held by an incompatible foreign object (never mutated). */
let isolatedHandoffState;
export function resetIsolatedMeshStateForTests() {
    isolatedMeshState = undefined;
    isolatedHandoffState = undefined;
}
/** Plain, extensible, non-Proxy object whose known fields are absent or own writable data. */
function isUsableHandoffSlot(value) {
    if (!isRecord(value) || !Object.isExtensible(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return false;
    for (const key of ["activeHandoffsBySession", "closedHandoffIds"]) {
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (!desc)
            continue;
        if (!("value" in desc) || desc.writable !== true || !(desc.value instanceof Map))
            return false;
        if (desc.value.size > MAX_BOUNDED_SESSIONS)
            return false;
    }
    return true;
}
export function getHandoffGlobalState() {
    const g = globalThis;
    const fallback = () => (isolatedHandoffState ??= {
        activeHandoffsBySession: new Map(),
        closedHandoffIds: new Map(),
    });
    const slotData = readGlobalData(HANDOFF_STATE_SYMBOL);
    if (slotData.present && slotData.accessor)
        return fallback();
    const slot = slotData.present ? slotData.value : undefined;
    let state;
    if (slot === undefined || slot === null || typeof slot !== "object") {
        state = {
            activeHandoffsBySession: new Map(),
            closedHandoffIds: new Map(),
        };
        try {
            g[HANDOFF_STATE_SYMBOL] = state;
        }
        catch {
            return fallback();
        }
    }
    else if (isUsableHandoffSlot(slot)) {
        state = slot;
    }
    else {
        return fallback();
    }
    // Initialize only absent fields; a present non-Map value is unreachable (rejected by the guard).
    if (!Object.getOwnPropertyDescriptor(state, "activeHandoffsBySession")) {
        state.activeHandoffsBySession = new Map();
    }
    if (!Object.getOwnPropertyDescriptor(state, "closedHandoffIds")) {
        state.closedHandoffIds = new Map();
    }
    return state;
}
const EMPTY_REFUSALS = { provenanceSessionCapacity: 0, provenanceTokenCapacity: 0, peerCapacity: 0, total: 0 };
/** Count one capacity refusal (never throws; no ids or paths are stored). */
export function recordMeshCapacityRefusal(kind) {
    try {
        const state = getMeshState();
        const refusals = (state.refusals ??= { ...EMPTY_REFUSALS });
        refusals[kind] += 1;
        refusals.total += 1;
    }
    catch {
        // Diagnostics must never break the refusing caller.
    }
}
export function getMeshCapacityRefusals() {
    try {
        const refusals = getMeshState().refusals;
        return refusals ? { ...refusals } : { ...EMPTY_REFUSALS };
    }
    catch {
        return { ...EMPTY_REFUSALS };
    }
}
