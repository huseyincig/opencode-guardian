import { MAX_BOUNDED_SESSIONS, MESH_SKILL_PROVIDER_TIMEOUT_MS } from "./constants.js";
import { getMeshState, setBoundedMap, strictLeaseScope } from "./internal.js";
import { promptClaimKey } from "./session.js";
// ---------------------------------------------------------------------------
// 5. Orchestration Role Profile & Policy Intervention Bus
// ---------------------------------------------------------------------------
/**
 * Cross-plugin scope contract: a resolver is keyed by (directory, owner) and
 * may only vouch for profiles it manages. A resolver whose returned profile
 * names a different `managedBy` than its registering owner is a foreign claim
 * and is ignored at resolution; an empty owner or non-function resolver is
 * refused at registration (no-op disposer). A stale disposer never removes a
 * newer registration under the same key.
 */
export function registerRoleProfileResolver(input) {
    if (typeof input.owner !== "string" ||
        !input.owner.trim() ||
        typeof input.resolve !== "function") {
        return () => { };
    }
    const state = getMeshState();
    // Explicit invalid/relative directory is a no-op registration, never global "*".
    const dir = strictLeaseScope(input.directory);
    if (dir === undefined)
        return () => { };
    const key = `${dir}::${input.owner}`;
    const record = {
        owner: input.owner,
        directory: dir,
        resolve: input.resolve,
    };
    // Bounded: a new key is refused at capacity (never evict a live registration).
    if (!state.roleResolversByKey.has(key) && state.roleResolversByKey.size >= MAX_BOUNDED_SESSIONS) {
        return () => { };
    }
    state.roleResolversByKey.set(key, record);
    let disposed = false;
    return () => {
        if (disposed)
            return;
        disposed = true;
        if (state.roleResolversByKey.get(key) === record) {
            state.roleResolversByKey.delete(key);
        }
    };
}
/** Default per-resolver deadline so a hung resolver cannot starve later ones. */
const MESH_ROLE_RESOLVER_TIMEOUT_MS = 2_000;
/** Upper bound on sequential per-attempt budgets a resolver/provider chain may consume in total. */
const MAX_CHAIN_ATTEMPTS = 4;
export async function resolveMeshAgentProfile(sessionID, directory, options) {
    if (!sessionID)
        return undefined;
    const callerSignal = options?.signal;
    if (callerSignal?.aborted)
        return undefined;
    const state = getMeshState();
    const targetDir = strictLeaseScope(directory);
    if (targetDir === undefined)
        return undefined;
    const perResolverMs = typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? // setTimeout overflows above 2^31-1 and fires after ~1ms; clamp to the maximum.
            Math.min(options.timeoutMs, 2_147_483_647)
        : MESH_ROLE_RESOLVER_TIMEOUT_MS;
    // Total chain deadline: at most MAX_CHAIN_ATTEMPTS per-resolver budgets regardless of registrations.
    const totalDeadline = Date.now() + perResolverMs * MAX_CHAIN_ATTEMPTS;
    for (const entry of Array.from(state.roleResolversByKey.values())) {
        if (callerSignal?.aborted)
            return undefined;
        const remainingTotalMs = totalDeadline - Date.now();
        if (remainingTotalMs <= 0)
            return undefined;
        if (targetDir !== "*" &&
            entry.directory !== "*" &&
            entry.directory !== targetDir) {
            continue;
        }
        const controller = new AbortController();
        let timer;
        let onCallerAbort;
        try {
            const pending = Promise.resolve().then(() => entry.resolve(sessionID, targetDir, { signal: controller.signal }));
            pending.catch(() => { });
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(new Error("mesh role resolver timed out"));
                }, Math.min(perResolverMs, remainingTotalMs));
                // Deliberately ref'd: this awaited deadline must keep the process alive until it settles.
                if (callerSignal) {
                    onCallerAbort = () => {
                        controller.abort();
                        reject(new Error("mesh role resolution aborted"));
                    };
                    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
                }
            });
            deadline.catch(() => { });
            const profile = await Promise.race([pending, deadline]);
            // Foreign owners may not vouch for profiles managed by another plugin.
            if (profile &&
                profile.capability !== "unknown" &&
                profile.managedBy === entry.owner) {
                return profile;
            }
        }
        catch {
            // Timeout, abort or resolver error must never break the caller; fall through.
        }
        finally {
            if (timer)
                clearTimeout(timer);
            if (onCallerAbort)
                callerSignal?.removeEventListener("abort", onCallerAbort);
            if (!controller.signal.aborted)
                controller.abort();
        }
    }
    return undefined;
}
// ---------------------------------------------------------------------------
// 6. Shared Skill Catalog & Prompt Binding Coordination
// ---------------------------------------------------------------------------
export function registerSkillCatalogProvider(provider) {
    if (!provider ||
        typeof provider.owner !== "string" ||
        !provider.owner.trim() ||
        typeof provider.search !== "function") {
        return () => { };
    }
    const state = getMeshState();
    const dir = strictLeaseScope(provider.directory);
    if (dir === undefined)
        return () => { };
    const key = `${dir}::${provider.owner}`;
    const record = { ...provider, directory: dir };
    if (!state.skillProvidersByKey.has(key) && state.skillProvidersByKey.size >= MAX_BOUNDED_SESSIONS) {
        return () => { };
    }
    state.skillProvidersByKey.set(key, record);
    let disposed = false;
    return () => {
        if (disposed)
            return;
        disposed = true;
        // A stale disposer must not remove a newer re-registration under the same key.
        if (state.skillProvidersByKey.get(key) === record) {
            state.skillProvidersByKey.delete(key);
        }
    };
}
export async function queryMeshSkills(query, options) {
    const callerSignal = options?.signal;
    if (callerSignal?.aborted)
        return undefined;
    const state = getMeshState();
    const targetDir = strictLeaseScope(options?.directory);
    if (targetDir === undefined)
        return undefined;
    // Each provider gets its own bounded attempt deadline so a hung provider cannot starve later ones.
    const MAX_SAFE_TIMER_MS = 2_147_483_647;
    const rawTimeout = options?.timeoutMs;
    const perProviderMs = typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(rawTimeout, MAX_SAFE_TIMER_MS)
        : MESH_SKILL_PROVIDER_TIMEOUT_MS;
    const maxTotalMs = Math.min(perProviderMs * Math.min(MAX_CHAIN_ATTEMPTS, Math.max(1, state.skillProvidersByKey.size)), MAX_SAFE_TIMER_MS);
    const startedAt = Date.now();
    let emptyAnswer;
    for (const provider of Array.from(state.skillProvidersByKey.values())) {
        const remainingTotalMs = maxTotalMs - (Date.now() - startedAt);
        if (remainingTotalMs <= 0)
            break;
        if (callerSignal?.aborted)
            return undefined;
        if (targetDir !== "*" &&
            provider.directory !== "*" &&
            provider.directory !== targetDir) {
            continue;
        }
        const controller = new AbortController();
        let timer;
        let onCallerAbort;
        try {
            const search = Promise.resolve(provider.search(query, {
                ...(options?.topK !== undefined ? { topK: options.topK } : {}),
                ...(options?.scope !== undefined ? { scope: options.scope } : {}),
                ...(options?.allowedIds !== undefined ? { allowedIds: options.allowedIds } : {}),
                signal: controller.signal,
            }));
            search.catch(() => { });
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(new Error("mesh skill provider timed out"));
                }, Math.min(perProviderMs, remainingTotalMs));
                // Deliberately ref'd: this awaited deadline must keep the process alive until it settles.
                if (callerSignal) {
                    onCallerAbort = () => {
                        controller.abort();
                        reject(new Error("mesh skill search aborted"));
                    };
                    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
                }
            });
            deadline.catch(() => { });
            const hits = await Promise.race([search, deadline]);
            // Non-array or empty results are misses: fall through to later providers.
            if (!Array.isArray(hits))
                continue;
            if (hits.length === 0) {
                emptyAnswer = hits;
                continue;
            }
            return hits;
        }
        catch {
            // Timeout or failure: fall back to next provider or local skill search
        }
        finally {
            if (timer)
                clearTimeout(timer);
            if (onCallerAbort)
                callerSignal?.removeEventListener("abort", onCallerAbort);
        }
    }
    return callerSignal?.aborted ? undefined : emptyAnswer;
}
export function claimPromptSkillBinding(sessionID, turnKey, owner, skillIDs) {
    // No session identity: nothing to coordinate on; never share a "::latest" key.
    if (typeof sessionID !== "string" || !sessionID) {
        return { claimed: true, mergedSkillIDs: [...new Set(skillIDs)] };
    }
    const state = getMeshState();
    const key = promptClaimKey(sessionID, turnKey || "latest");
    const now = Date.now();
    const existing = state.promptSkillClaims.get(key);
    if (existing && now - existing.claimedAt < 10_000 && existing.owner !== owner) {
        const merged = [...new Set([...existing.skillIDs, ...skillIDs])];
        existing.skillIDs = merged;
        return { claimed: false, existingOwner: existing.owner, mergedSkillIDs: [...merged] };
    }
    const merged = [...new Set(skillIDs)];
    setBoundedMap(state.promptSkillClaims, key, { owner, skillIDs: merged, claimedAt: now }, MAX_BOUNDED_SESSIONS);
    return { claimed: true, mergedSkillIDs: [...merged] };
}
