// Terminology: this is the mesh `[OPENCODE_HANDOFF:v1]` provenance/lease protocol, distinct
// from peer `kind=handoff` messages, the SQ handoff-veto and the plan-handoff capsule.
import { createHash } from "node:crypto";
import { CLOSED_HANDOFF_TTL_MS, DEFAULT_HANDOFF_TTL_MS, GUARDIAN_REMEDIATION_MARKER, MAX_BOUNDED_SESSIONS, MESH_REMEDIATION_MARKER, OPENCODE_HANDOFF_HEADER } from "./constants.js";
import { getHandoffGlobalState, isRecord, setBoundedMap } from "./internal.js";
import { isDirectlyTrustedMeshMessage, isTrustedMeshMessage } from "./verify.js";
// ---------------------------------------------------------------------------
// 4. N-Way Handoff Protocol (Backward-Compatible with [OPENCODE_HANDOFF:v1])
// ---------------------------------------------------------------------------
const VALID_HANDOFF_SOURCE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export function createMeshHandoffId(source, sessionID, turnKey, ruleOrReasonIds, sequence = 1) {
    const prefix = source.replace(/^opencode-/, "").slice(0, 4) || "mh";
    const hash = createHash("sha256")
        .update(`${source}:${sessionID}:${turnKey}:${sequence}:${ruleOrReasonIds.join(",")}`)
        .digest("hex")
        .slice(0, 10);
    return `${prefix}q_${hash}`;
}
// Non-empty single-line id: no control characters (incl. CR/LF/NUL/DEL/U+2028/2029).
function isValidHandoffId(id) {
    if (typeof id !== "string" || id.length === 0 || id !== id.trim())
        return false;
    for (const ch of id) {
        const cp = ch.codePointAt(0) ?? 0;
        if (cp <= 0x1f || cp === 0x7f || cp === 0x85 || cp === 0x2028 || cp === 0x2029)
            return false;
    }
    return true;
}
// A human approval must never be auto-selectable.
function isValidHandoffPair(kind, autoSelect) {
    return !(kind === "approval" && autoSelect === "allowed");
}
/**
 * Contract (HI-M05): throws `TypeError` for any value `parseMeshHandoff` would reject
 * (bad action/kind/autoSelect/source/handoffId, or kind=approval with autoSelect=allowed).
 * An omitted `source` keeps the legacy `guardian` default; an explicit invalid one throws.
 */
export function formatMeshHandoff(handoff) {
    if (handoff.source !== undefined && !(typeof handoff.source === "string" && VALID_HANDOFF_SOURCE.test(handoff.source))) {
        throw new TypeError("invalid mesh handoff source");
    }
    const source = handoff.source === undefined ? "guardian" : handoff.source.toLowerCase();
    if (handoff.action !== "question_required")
        throw new TypeError("invalid mesh handoff action");
    if (handoff.kind !== "clarification" && handoff.kind !== "choice" && handoff.kind !== "approval") {
        throw new TypeError("invalid mesh handoff kind");
    }
    if (handoff.autoSelect !== "allowed" && handoff.autoSelect !== "forbidden") {
        throw new TypeError("invalid mesh handoff auto_select");
    }
    if (!isValidHandoffPair(handoff.kind, handoff.autoSelect)) {
        throw new TypeError("mesh handoff approval must not allow auto_select");
    }
    if (!isValidHandoffId(handoff.handoffId))
        throw new TypeError("invalid mesh handoff id");
    return [
        OPENCODE_HANDOFF_HEADER,
        `source=${source}`,
        `action=${handoff.action}`,
        `kind=${handoff.kind}`,
        `auto_select=${handoff.autoSelect}`,
        `handoff_id=${handoff.handoffId}`,
    ].join("\n");
}
export function parseMeshHandoff(text, options) {
    if (typeof text !== "string" || !text.includes(OPENCODE_HANDOFF_HEADER))
        return null;
    const requireMarker = typeof options === "boolean"
        ? options
        : Boolean(options?.requireRemediationMarker);
    if (requireMarker &&
        !text.includes(GUARDIAN_REMEDIATION_MARKER) &&
        !text.includes(MESH_REMEDIATION_MARKER)) {
        return null;
    }
    const match = /\[OPENCODE_HANDOFF:v1\]\s*([\s\S]*?)(?:\n\n|\r\n\r\n|$)/.exec(text);
    if (!match || !match[1])
        return null;
    const map = new Map();
    for (const line of match[1].split(/\r?\n/)) {
        const eq = line.indexOf("=");
        if (eq > 0) {
            const key = line.slice(0, eq).trim().toLowerCase();
            // HI-M05: a repeated key (any case) is ambiguous; never let a later line overwrite an earlier one.
            if (map.has(key))
                return null;
            map.set(key, line.slice(eq + 1).trim());
        }
    }
    const source = map.get("source")?.toLowerCase();
    const action = map.get("action");
    const kind = map.get("kind");
    const autoSelect = map.get("auto_select");
    const handoffId = map.get("handoff_id");
    if (!source || !VALID_HANDOFF_SOURCE.test(source) || action !== "question_required" || !handoffId) {
        return null;
    }
    if (typeof options === "object" &&
        options?.allowedSources &&
        !options.allowedSources.map((s) => s.toLowerCase()).includes(source)) {
        return null;
    }
    if (kind !== "clarification" && kind !== "choice" && kind !== "approval") {
        return null;
    }
    if (autoSelect !== "allowed" && autoSelect !== "forbidden") {
        return null;
    }
    if (!isValidHandoffId(handoffId) || !isValidHandoffPair(kind, autoSelect))
        return null;
    return {
        version: "v1",
        source,
        action: "question_required",
        kind,
        autoSelect,
        handoffId,
    };
}
const MESH_HANDOFF_KINDS = ["remediation", "handoff"];
/**
 * Normalized view of the text this exact node may contribute: a node vouches
 * only for its own `text`/`content`/`payload.text`, while each part is its own
 * provenance scope. A verified part therefore cannot upgrade a sibling or an
 * unverified parent field (HI-R088).
 */
function collectVerifiedMeshHandoffTexts(source, sessionID) {
    if (!isRecord(source))
        return [];
    const texts = [];
    if (isDirectlyTrustedMeshMessage(source, sessionID, MESH_HANDOFF_KINDS)) {
        if (typeof source.text === "string")
            texts.push(source.text);
        if (typeof source.content === "string")
            texts.push(source.content);
        if (isRecord(source.payload) && typeof source.payload.text === "string") {
            texts.push(source.payload.text);
        }
    }
    const parts = Array.isArray(source.parts)
        ? source.parts
        : Array.isArray(source.content)
            ? source.content
            : undefined;
    if (parts) {
        for (const part of parts) {
            if (isRecord(part) &&
                typeof part.text === "string" &&
                isDirectlyTrustedMeshMessage(part, sessionID, MESH_HANDOFF_KINDS)) {
                texts.push(part.text);
            }
        }
    }
    return texts;
}
const MAX_HANDOFF_WALK_DEPTH = 16;
const MAX_HANDOFF_WALK_NODES = 512;
/**
 * Bounded iterative walk with the precedence message subtree, own verified
 * texts, then prompt subtree. Cycles, excessive depth/node counts and hostile
 * accessors fail closed (null) instead of overflowing the stack or throwing.
 */
export function extractTrustedMeshHandoff(source, sessionID) {
    try {
        if (!isRecord(source))
            return null;
        const seen = new Set();
        const stack = [{ kind: "node", node: source, depth: 0 }];
        while (stack.length > 0) {
            const item = stack.pop();
            if (item.kind === "texts") {
                for (const text of collectVerifiedMeshHandoffTexts(item.node, sessionID)) {
                    const parsed = parseMeshHandoff(text, false);
                    if (parsed)
                        return parsed;
                }
                continue;
            }
            const { node, depth } = item;
            if (seen.has(node) || depth > MAX_HANDOFF_WALK_DEPTH || seen.size >= MAX_HANDOFF_WALK_NODES) {
                return null;
            }
            seen.add(node);
            const message = node.message;
            const prompt = node.prompt;
            // LIFO: prompt child last, then own texts, then message child first.
            if (isRecord(prompt))
                stack.push({ kind: "node", node: prompt, depth: depth + 1 });
            stack.push({ kind: "texts", node });
            if (isRecord(message))
                stack.push({ kind: "node", node: message, depth: depth + 1 });
        }
        return null;
    }
    catch {
        return null;
    }
}
export function extractCurrentTurnMeshHandoff(messages, sessionID) {
    try {
        if (!Array.isArray(messages))
            return null;
        for (let i = messages.length - 1; i >= 0; i--) {
            const msg = messages[i];
            const handoff = extractTrustedMeshHandoff(msg, sessionID);
            if (handoff)
                return handoff;
            if (isRecord(msg)) {
                const role = typeof msg.role === "string"
                    ? msg.role
                    : msg.type === "user"
                        ? "user"
                        : isRecord(msg.info) && typeof msg.info.role === "string"
                            ? msg.info.role
                            : undefined;
                if (role === "user" && !isTrustedMeshMessage(msg, sessionID)) {
                    return null;
                }
            }
        }
        return null;
    }
    catch {
        // Hostile accessors/proxies fail closed, like extractTrustedMeshHandoff.
        return null;
    }
}
function pruneClosedHandoffs(state, now = Date.now()) {
    for (const [id, closedAt] of state.closedHandoffIds) {
        if (now - closedAt > CLOSED_HANDOFF_TTL_MS) {
            state.closedHandoffIds.delete(id);
        }
    }
    while (state.closedHandoffIds.size > MAX_BOUNDED_SESSIONS) {
        const oldest = state.closedHandoffIds.keys().next().value;
        if (!oldest)
            break;
        state.closedHandoffIds.delete(oldest);
    }
}
export function setActiveMeshHandoff(sessionID, handoff, timestamp = Date.now()) {
    const sID = String(sessionID ?? "");
    if (!sID || !handoff)
        return false;
    // Same predicates as formatMeshHandoff; the stored value is a private clone.
    if (typeof handoff.source !== "string" || !VALID_HANDOFF_SOURCE.test(handoff.source)) {
        throw new TypeError("invalid mesh handoff source");
    }
    if (handoff.action !== "question_required")
        throw new TypeError("invalid mesh handoff action");
    if (handoff.kind !== "clarification" && handoff.kind !== "choice" && handoff.kind !== "approval") {
        throw new TypeError("invalid mesh handoff kind");
    }
    if (handoff.autoSelect !== "allowed" && handoff.autoSelect !== "forbidden") {
        throw new TypeError("invalid mesh handoff auto_select");
    }
    if (!isValidHandoffPair(handoff.kind, handoff.autoSelect)) {
        throw new TypeError("mesh handoff approval must not allow auto_select");
    }
    if (!isValidHandoffId(handoff.handoffId))
        throw new TypeError("invalid mesh handoff id");
    const nowMs = Date.now();
    // Caller-supplied clock drives closed-id pruning; the stored createdAt is clamped
    // to now so a future timestamp cannot keep the entry alive past its TTL.
    const ts = typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : nowMs;
    const createdAt = Math.min(ts, nowMs);
    const stored = {
        version: "v1",
        source: handoff.source.toLowerCase(),
        action: "question_required",
        kind: handoff.kind,
        autoSelect: handoff.autoSelect,
        handoffId: handoff.handoffId,
    };
    const state = getHandoffGlobalState();
    pruneClosedHandoffs(state, ts);
    if (state.closedHandoffIds.has(stored.handoffId))
        return false;
    // Fail closed at capacity: only expired handoffs are pruned (and tombstoned); live ones are never evicted.
    if (!state.activeHandoffsBySession.has(sID) && state.activeHandoffsBySession.size >= MAX_BOUNDED_SESSIONS) {
        for (const [id, entry] of state.activeHandoffsBySession) {
            if (isValidStoredHandoff(entry) && createdAt - entry.createdAt > DEFAULT_HANDOFF_TTL_MS) {
                state.activeHandoffsBySession.delete(id);
                setBoundedMap(state.closedHandoffIds, entry.handoff.handoffId, createdAt, MAX_BOUNDED_SESSIONS);
            }
        }
        if (state.activeHandoffsBySession.size >= MAX_BOUNDED_SESSIONS)
            return false;
    }
    // Never evict: an existing session is updated in place, a new one only fits below capacity.
    state.activeHandoffsBySession.set(sID, { handoff: stored, createdAt });
    return true;
}
const STORED_HANDOFF_SOURCE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Structural validation of an entry read from a (possibly foreign-adopted) active map. */
function isValidStoredHandoff(entry) {
    if (!isRecord(entry) || typeof entry.createdAt !== "number" || !Number.isFinite(entry.createdAt))
        return false;
    const h = entry.handoff;
    if (!isRecord(h) || h.version !== "v1")
        return false;
    if (typeof h.source !== "string" || !STORED_HANDOFF_SOURCE.test(h.source))
        return false;
    if (h.action !== "question_required")
        return false;
    if (h.kind !== "clarification" && h.kind !== "choice" && h.kind !== "approval")
        return false;
    if (h.autoSelect !== "allowed" && h.autoSelect !== "forbidden")
        return false;
    if (!isValidHandoffPair(h.kind, h.autoSelect))
        return false;
    return isValidHandoffId(h.handoffId);
}
/** A valid, non-tombstoned entry or undefined; never mutates state. */
function liveEntry(state, sID) {
    const entry = state.activeHandoffsBySession.get(sID);
    if (!isValidStoredHandoff(entry))
        return undefined;
    if (state.closedHandoffIds.has(entry.handoff.handoffId))
        return undefined;
    return entry;
}
function cloneHandoff(handoff) {
    return { ...handoff };
}
export function getActiveMeshHandoff(sessionID, maxAgeMs = DEFAULT_HANDOFF_TTL_MS) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return undefined;
    const state = getHandoffGlobalState();
    const now = Date.now();
    pruneClosedHandoffs(state, now);
    const entry = liveEntry(state, sID);
    if (!entry)
        return undefined;
    if (now - entry.createdAt > maxAgeMs) {
        state.activeHandoffsBySession.delete(sID);
        setBoundedMap(state.closedHandoffIds, entry.handoff.handoffId, now, MAX_BOUNDED_SESSIONS);
        return undefined;
    }
    return cloneHandoff(entry.handoff);
}
export function consumeActiveMeshHandoff(sessionID, maxAgeMs = DEFAULT_HANDOFF_TTL_MS) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return undefined;
    const state = getHandoffGlobalState();
    const now = Date.now();
    pruneClosedHandoffs(state, now);
    const entry = liveEntry(state, sID);
    if (!entry)
        return undefined;
    state.activeHandoffsBySession.delete(sID);
    setBoundedMap(state.closedHandoffIds, entry.handoff.handoffId, now, MAX_BOUNDED_SESSIONS);
    // HI-M06F: an expired entry is closed (tombstoned) but never handed to the caller.
    if (now - entry.createdAt > maxAgeMs)
        return undefined;
    return cloneHandoff(entry.handoff);
}
export function invalidateActiveMeshHandoff(sessionID) {
    return consumeActiveMeshHandoff(sessionID);
}
export function clearActiveMeshHandoff(sessionID) {
    const sID = String(sessionID ?? "");
    if (!sID)
        return;
    const state = getHandoffGlobalState();
    const entry = liveEntry(state, sID);
    if (!entry)
        return;
    const now = Date.now();
    pruneClosedHandoffs(state, now);
    state.activeHandoffsBySession.delete(sID);
    setBoundedMap(state.closedHandoffIds, entry.handoff.handoffId, now, MAX_BOUNDED_SESSIONS);
}
