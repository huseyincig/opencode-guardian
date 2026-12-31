import { COORDINATION_SYMBOL, MAX_BOUNDED_SESSIONS, MESH_VERSION } from "./constants.js";
import { getMeshState, isRecord, readGlobalData, ownData, recordMeshCapacityRefusal, strictLeaseScope, strictMeshDirectory } from "./internal.js";
/** Safe read of the coordination slot: never throws, never invokes foreign accessors. */
function readCoordinationSlot() {
    const data = readGlobalData(COORDINATION_SYMBOL);
    if (!data.present)
        return { present: false };
    if (data.accessor)
        return { present: true, value: undefined };
    return data.value === undefined || data.value === null ? { present: false } : { present: true, value: data.value };
}
/** Plain, extensible, non-Proxy object whose guardian/smartQuestions keys are absent or own writable data. */
function isUsableLegacyRoot(value) {
    if (!isRecord(value) || !Object.isExtensible(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        return false;
    for (const key of ["guardian", "smartQuestions"]) {
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc && (!("value" in desc) || desc.writable !== true || desc.configurable !== true))
            return false;
    }
    return true;
}
/**
 * Mirrors peers into the shared `opencode.coordination.v1` slot read by Guardian/SmartQuestions
 * (R36). A cross-plugin coordination slot, not a Hi wire version; its `version: 1` is that contract's.
 */
function syncCoordinationRegistry(state) {
    const g = globalThis;
    const slot = readCoordinationSlot();
    // Foreign/frozen/Proxy/throwing slot: ignore and never mutate.
    if (slot.present && !isUsableLegacyRoot(slot.value))
        return;
    let hasGuardian = false;
    let hasSmartQuestions = false;
    for (const { descriptor, count } of state.peersByKey.values()) {
        if (count <= 0)
            continue;
        if (descriptor.id === "opencode-guardian" || descriptor.capabilities.includes("policy.gate")) {
            hasGuardian = true;
        }
        if (descriptor.id === "opencode-smart-questions" || descriptor.capabilities.includes("interaction.ask")) {
            hasSmartQuestions = true;
        }
    }
    let root;
    if (slot.present) {
        root = slot.value;
    }
    else {
        if (!hasGuardian && !hasSmartQuestions)
            return;
        root = {};
        try {
            g[COORDINATION_SYMBOL] = root;
        }
        catch {
            return;
        }
        state.coordinationRoot = root;
    }
    const rootOwned = state.coordinationRoot === root;
    const writes = (state.coordinationWrites ??= new Map());
    const desiredByKey = {
        guardian: hasGuardian ? Object.freeze({ version: 1, supportsHandoff: true }) : undefined,
        smartQuestions: hasSmartQuestions
            ? Object.freeze({ version: 1, mainAgentOnly: true, supportsAutoSelect: true })
            : undefined,
    };
    for (const key of ["guardian", "smartQuestions"]) {
        const current = ownData(root, key);
        const own = writes.get(key);
        const desired = desiredByKey[key];
        try {
            if (desired) {
                // Only add when absent or replacing a value Hi itself wrote; foreign values stay untouched.
                if (current === undefined || current === own) {
                    root[key] = desired;
                    writes.set(key, desired);
                }
            }
            else if (current !== undefined && current === own) {
                delete root[key];
                writes.delete(key);
            }
        }
        catch {
            // Non-writable/frozen key: leave as-is.
        }
    }
    // Delete the slot only when Hi created it and it is empty; a foreign root is never removed.
    if (rootOwned && Reflect.ownKeys(root).length === 0) {
        try {
            delete g[COORDINATION_SYMBOL];
        }
        catch {
            return;
        }
        state.coordinationRoot = undefined;
        state.coordinationWrites = undefined;
    }
}
// ---------------------------------------------------------------------------
// 1. Peer & Capability Discovery
// ---------------------------------------------------------------------------
const MAX_CLONE_DEPTH = 16;
function dataValue(holder, key) {
    const desc = Object.getOwnPropertyDescriptor(holder, key);
    // Accessors are never invoked; they are dropped from the copy.
    return desc && "value" in desc ? desc.value : undefined;
}
// HI-M06H/AUD-108: structural deep clone of plain data. Primitives pass through; cyclic references
// map to the corresponding clone; non-plain objects, accessors and values beyond the depth cap are
// dropped so no registry-owned reference is ever shared with a caller.
// Functions and symbols are never copied (no callable/foreign reference may leak); any trap that
// throws (proxy, revoked proxy) fails closed to `undefined` for that value.
const MAX_CLONE_ARRAY_LENGTH = 4096;
function cloneValue(value, depth = 0, seen = new WeakMap(), drops) {
    const drop = () => {
        if (drops)
            drops.n += 1;
        return undefined;
    };
    if (typeof value === "function" || typeof value === "symbol")
        return drop();
    if (value === null || typeof value !== "object")
        return value;
    try {
        if (seen.has(value))
            return seen.get(value);
        if (depth > MAX_CLONE_DEPTH)
            return drop();
        if (Array.isArray(value)) {
            const arr = [];
            seen.set(value, arr);
            const lenDesc = Object.getOwnPropertyDescriptor(value, "length");
            const len = lenDesc && typeof lenDesc.value === "number" ? lenDesc.value : 0;
            if (len > MAX_CLONE_ARRAY_LENGTH)
                return drop();
            for (let i = 0; i < len; i++)
                arr.push(cloneValue(dataValue(value, i), depth + 1, seen, drops));
            return arr;
        }
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null)
            return drop();
        const out = {};
        seen.set(value, out);
        for (const k of Object.keys(value)) {
            const desc = Object.getOwnPropertyDescriptor(value, k);
            if (!desc || !("value" in desc)) {
                drop();
                continue;
            }
            Object.defineProperty(out, k, {
                value: cloneValue(desc.value, depth + 1, seen, drops),
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return out;
    }
    catch {
        return drop();
    }
}
function cloneDescriptor(d) {
    return {
        ...d,
        capabilities: [...d.capabilities],
        ...(d.metadata ? { metadata: cloneValue(d.metadata) } : {}),
    };
}
function buildActivePeerView(handles, legacy) {
    const live = [...handles.values()];
    const capabilities = new Set();
    const onSessionForgets = new Set();
    if (legacy && legacy.count > 0 && legacy.descriptor.version === MESH_VERSION) {
        for (const cap of legacy.descriptor.capabilities)
            capabilities.add(cap);
        for (const cb of legacy.onSessionForgets)
            onSessionForgets.add(cb);
    }
    for (const h of live) {
        for (const cap of h.descriptor.capabilities)
            capabilities.add(cap);
        if (h.onSessionForget)
            onSessionForgets.add(h.onSessionForget);
    }
    const primary = live.length > 0 ? live[live.length - 1].descriptor : legacy.descriptor;
    return {
        descriptor: {
            ...primary,
            capabilities: [...capabilities],
        },
        onSessionForgets,
    };
}
function reconcileLegacyBaseline(entry) {
    if (!entry.legacy)
        return undefined;
    const handlesSize = entry.handles instanceof Map ? entry.handles.size : 0;
    // Reconcile against legacy disposers that decremented `entry.count` without updating `entry.legacy`.
    const liveCount = Math.min(entry.legacy.count, Math.max(0, entry.count - handlesSize));
    if (liveCount <= 0) {
        entry.legacy = undefined;
        return undefined;
    }
    entry.legacy.count = liveCount;
    return entry.legacy;
}
/**
 * Increments a fail-closed registration counter. Never throws and never stores
 * a peer id or directory path; only `versionMismatch` may retain a bounded major.
 */
function recordRejection(kind, foreignVersion) {
    try {
        const state = getMeshState();
        const rejections = state.rejections ??
            (state.rejections = {
                invalidId: 0,
                versionMismatch: 0,
                invalidDirectory: 0,
                total: 0,
            });
        rejections[kind] += 1;
        rejections.total += 1;
        if (kind === "versionMismatch" &&
            typeof foreignVersion === "number" &&
            Number.isInteger(foreignVersion) &&
            foreignVersion >= 0 &&
            foreignVersion <= 999) {
            rejections.lastForeignMajor = foreignVersion;
        }
    }
    catch {
        // A rejection must never break peer registration.
    }
}
export function getMeshPeerRejections() {
    try {
        const rejections = getMeshState().rejections;
        return rejections
            ? {
                invalidId: rejections.invalidId,
                versionMismatch: rejections.versionMismatch,
                invalidDirectory: rejections.invalidDirectory,
                total: rejections.total,
                ...(rejections.lastForeignMajor !== undefined
                    ? { lastForeignMajor: rejections.lastForeignMajor }
                    : {}),
            }
            : { invalidId: 0, versionMismatch: 0, invalidDirectory: 0, total: 0 };
    }
    catch {
        return { invalidId: 0, versionMismatch: 0, invalidDirectory: 0, total: 0 };
    }
}
/** Disposer-only form; a refused registration yields a no-op disposer (use the result form to detect it). */
export function registerMeshPeer(input) {
    return registerMeshPeerResult(input).dispose;
}
const NOOP = () => { };
const refused = (refusal) => ({ admitted: false, dispose: NOOP, refusal });
/** Explicit registration outcome: admitted, or a detectable refusal reason (never a silent no-op). */
export function registerMeshPeerResult(input) {
    if (!input || typeof input.id !== "string" || !input.id.trim()) {
        recordRejection("invalidId");
        return refused("invalid-id");
    }
    // Fail closed on wire version: only exact MESH_VERSION (or omitted) may register.
    if (input.version !== undefined && input.version !== MESH_VERSION) {
        recordRejection("versionMismatch", input.version);
        return refused("version-mismatch");
    }
    if (input.capabilities !== undefined && !Array.isArray(input.capabilities)) {
        // Counted under invalidId: the rejection counter shape is a closed contract.
        recordRejection("invalidId");
        return refused("invalid-capabilities");
    }
    const state = getMeshState();
    // Explicit invalid/relative directory is a no-op registration, never global "*".
    const dir = strictLeaseScope(input.directory);
    if (dir === undefined) {
        recordRejection("invalidDirectory");
        return refused("invalid-directory");
    }
    const key = `${dir}::${input.id}`;
    const existing = state.peersByKey.get(key);
    // Bounded: a new peer key is refused at capacity (never evict a live registration).
    if (!existing && state.peersByKey.size >= MAX_BOUNDED_SESSIONS) {
        recordMeshCapacityRefusal("peerCapacity");
        return refused("capacity");
    }
    const handles = existing?.handles instanceof Map
        ? existing.handles
        : new Map();
    const legacy = existing && !(existing.handles instanceof Map) && existing.count > 0
        ? existing.descriptor.version === MESH_VERSION
            ? {
                count: existing.count,
                descriptor: existing.descriptor,
                onSessionForgets: new Set(existing.onSessionForgets ?? []),
            }
            : undefined // foreign/old-version baseline never contributes capabilities or callbacks
        : existing
            ? reconcileLegacyBaseline(existing)
            : undefined;
    // Bounded: per-key live handles are capped too (refuse, never evict).
    if (handles.size >= MAX_BOUNDED_SESSIONS) {
        recordMeshCapacityRefusal("peerCapacity");
        return refused("capacity");
    }
    const forgetCb = typeof input.onSessionForget === "function" ? input.onSessionForget : undefined;
    const metadataDrops = { n: 0 };
    const descriptor = {
        id: input.id,
        version: input.version ?? MESH_VERSION,
        directory: dir,
        capabilities: [...new Set(input.capabilities ?? [])],
        ...(input.metadata ? { metadata: cloneValue(input.metadata, 0, new WeakMap(), metadataDrops) } : {}),
    };
    const token = Symbol("mesh-peer-handle");
    handles.set(token, { descriptor, onSessionForget: forgetCb });
    const derived = buildActivePeerView(handles, legacy);
    state.peersByKey.set(key, {
        descriptor: derived.descriptor,
        count: (legacy?.count ?? 0) + handles.size,
        onSessionForgets: derived.onSessionForgets,
        handles,
        ...(legacy ? { legacy } : {}),
    });
    syncCoordinationRegistry(state);
    let disposed = false;
    const dispose = () => {
        if (disposed)
            return;
        disposed = true;
        const current = state.peersByKey.get(key);
        if (!current)
            return;
        if (current.handles instanceof Map) {
            const liveLegacy = reconcileLegacyBaseline(current);
            current.handles.delete(token);
            const nextCount = (liveLegacy?.count ?? 0) + current.handles.size;
            if (nextCount > 0) {
                const nextView = buildActivePeerView(current.handles, liveLegacy);
                current.descriptor = nextView.descriptor;
                current.onSessionForgets = nextView.onSessionForgets;
                current.count = nextCount;
            }
            else {
                state.peersByKey.delete(key);
            }
        }
        else if (current.count > 1) {
            if (forgetCb)
                current.onSessionForgets?.delete(forgetCb);
            current.count -= 1;
        }
        else {
            state.peersByKey.delete(key);
        }
        syncCoordinationRegistry(state);
    };
    return { admitted: true, dispose, ...(metadataDrops.n > 0 ? { metadataOmitted: true } : {}) };
}
export function getMeshPeers(options) {
    const state = getMeshState();
    let targetDir;
    if (options?.directory !== undefined) {
        targetDir = strictMeshDirectory(options.directory);
        // Explicit invalid/relative directory matches nothing (never widens to "*").
        if (targetDir === undefined)
            return [];
    }
    const out = [];
    for (const { descriptor, count } of state.peersByKey.values()) {
        if (count <= 0)
            continue;
        if (descriptor.version !== MESH_VERSION)
            continue;
        if (targetDir &&
            targetDir !== "*" &&
            descriptor.directory !== "*" &&
            descriptor.directory !== targetDir) {
            continue;
        }
        if (options?.capability && !descriptor.capabilities.includes(options.capability)) {
            continue;
        }
        out.push(cloneDescriptor(descriptor));
    }
    return out;
}
export function hasMeshCapability(capability, directory) {
    if (getMeshPeers({ directory, capability }).length > 0)
        return true;
    // The legacy global registry is process-wide and carries no directory, so a
    // directory-scoped query must not be satisfied by it.
    // Any explicit directory (including invalid/empty/null) is scoped: never fall back to the
    // process-wide legacy registry. Only an omitted directory may use it.
    if (directory !== undefined)
        return false;
    const slot = readCoordinationSlot();
    if (!slot.present || !isRecord(slot.value))
        return false;
    // Descriptor-only reads: foreign accessors are never invoked.
    if (capability === "policy.gate" && ownData(slot.value, "guardian"))
        return true;
    if (capability === "interaction.ask" && ownData(slot.value, "smartQuestions"))
        return true;
    return false;
}
