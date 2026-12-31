import { clearActiveMeshHandoff } from "./handoff.js";
import { getMeshState, strictMeshDirectory } from "./internal.js";
/** Length-prefixed segment: unambiguous even when the value itself contains `::`. */
function seg(value) {
    return `${value.length}:${value}`;
}
/** Prompt-claim key prefix for a session (`<len>:<sid>::`). */
export function promptClaimPrefix(sessionID) {
    return `${seg(sessionID)}::`;
}
export function promptClaimKey(sessionID, turnKey) {
    return `${promptClaimPrefix(sessionID)}${turnKey}`;
}
export function remoteLeaseKey(dir, sessionID, owner) {
    return `${seg(dir)}::${seg(sessionID)}::${owner}`;
}
/** Parses the directory and session segments of a remote lease key; undefined if malformed. */
export function parseRemoteLeaseKey(key) {
    let pos = 0;
    const parts = [];
    for (let i = 0; i < 2; i++) {
        const colon = key.indexOf(":", pos);
        const digits = colon > pos ? key.slice(pos, colon) : "";
        if (!/^\d{1,6}$/.test(digits))
            return undefined;
        const end = colon + 1 + Number(digits);
        if (end > key.length || key.slice(end, end + 2) !== "::")
            return undefined;
        parts.push(key.slice(colon + 1, end));
        pos = end + 2;
    }
    return { dir: parts[0], sessionID: parts[1] };
}
/**
 * Forgets all mesh state for a session. With an explicit `directory`, remote leases, interventions and
 * peer callbacks are limited to that directory (an invalid directory is a no-op, never widened);
 * omitted `directory` keeps the legacy global behavior.
 */
export function forgetMeshSession(sessionID, directory) {
    if (!sessionID)
        return;
    let dir;
    if (directory !== undefined) {
        dir = strictMeshDirectory(directory);
        if (dir === undefined)
            return;
    }
    const state = getMeshState();
    state.provenanceBySession.delete(sessionID);
    state.leasesBySession.delete(sessionID);
    const intervention = state.interventionsBySession.get(sessionID);
    if (dir === undefined || (intervention && (intervention.directory === dir || intervention.directory === "*"))) {
        state.interventionsBySession.delete(sessionID);
    }
    for (const key of state.promptSkillClaims.keys()) {
        if (key.startsWith(promptClaimPrefix(sessionID))) {
            state.promptSkillClaims.delete(key);
        }
    }
    for (const [key, release] of state.remoteInteractionLeases) {
        const parsed = parseRemoteLeaseKey(key);
        const match = parsed !== undefined && parsed.sessionID === sessionID && (dir === undefined || parsed.dir === dir);
        if (match) {
            state.remoteInteractionLeases.delete(key);
            try {
                release();
            }
            catch { }
        }
    }
    clearActiveMeshHandoff(sessionID);
    for (const peer of state.peersByKey.values()) {
        if (peer.count <= 0 || !(peer.onSessionForgets instanceof Set))
            continue;
        if (dir !== undefined && peer.descriptor.directory !== dir && peer.descriptor.directory !== "*")
            continue;
        for (const cb of peer.onSessionForgets) {
            try {
                cb(sessionID);
            }
            catch { }
        }
    }
}
