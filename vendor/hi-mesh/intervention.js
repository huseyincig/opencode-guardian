import { MAX_BOUNDED_SESSIONS } from "./constants.js";
import { canonicalMeshDirectory, getMeshState, setBoundedMapNoEvict } from "./internal.js";
const STALE_INTERVENTION_MS = 60_000;
export function recordMeshIntervention(record) {
    if (!record.sessionID)
        return;
    const state = getMeshState();
    // Never evict a live intervention: only stale records are reclaimed, otherwise the new one is refused.
    const now = Date.now();
    setBoundedMapNoEvict(state.interventionsBySession, record.sessionID, {
        ...record,
        directory: canonicalMeshDirectory(record.directory),
        ruleIds: [...record.ruleIds],
        // Non-finite or future timestamps from callers would never age out; clamp to now.
        updatedAt: Number.isFinite(record.updatedAt) && record.updatedAt > 0 && record.updatedAt <= now
            ? record.updatedAt
            : now,
    }, MAX_BOUNDED_SESSIONS, (existing) => !(now - existing.updatedAt <= STALE_INTERVENTION_MS));
}
export function getLatestMeshIntervention(sessionID, maxAgeMs = 60_000) {
    if (!sessionID)
        return undefined;
    const state = getMeshState();
    const entry = state.interventionsBySession.get(sessionID);
    if (!entry)
        return undefined;
    if (Date.now() - entry.updatedAt > maxAgeMs) {
        state.interventionsBySession.delete(sessionID);
        return undefined;
    }
    return { ...entry, ruleIds: [...entry.ruleIds] };
}
export function clearMeshIntervention(sessionID) {
    if (!sessionID)
        return;
    getMeshState().interventionsBySession.delete(sessionID);
}
