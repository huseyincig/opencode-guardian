import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_PROVENANCE_TTL_MS, MAX_BOUNDED_SESSIONS, MAX_PROVENANCE_TTL_MS, MAX_TOKENS_PER_SESSION, MESH_METADATA_KEY, MESH_VERSION, MIN_PROVENANCE_TTL_MS, } from "./constants.js";
import { copyOwnEnumerableData, getMeshState, isRecord, ownArrayData, ownDataProperty, recordMeshCapacityRefusal, setBoundedMapNoEvict, } from "./internal.js";
// ---------------------------------------------------------------------------
// 2. Cryptographic In-Process Session Provenance & Metadata Envelope
// ---------------------------------------------------------------------------
export const SYNTHETIC_MESH_KINDS = [
    "remediation",
    "visible",
    "handoff",
    "wake",
    "delegation",
];
function claimString(value) {
    if (typeof value === "string")
        return value;
    if (value === null || value === undefined)
        return String(value);
    const kind = typeof value;
    if (kind === "number" || kind === "boolean" || kind === "bigint" || kind === "symbol") {
        return String(value);
    }
    // Never invoke foreign toString/valueOf methods.
    return undefined;
}
function claimList(entry) {
    if (!entry)
        return { list: [], valid: true };
    if (entry.accessor)
        return { list: [], valid: false };
    const array = ownArrayData(entry.value);
    if (array.invalid)
        return { list: [], valid: false };
    const list = [];
    for (const item of array.values) {
        const text = claimString(item);
        if (text === undefined)
            return { list: [], valid: false };
        list.push(text);
    }
    return { list, valid: true };
}
function claimTuple(claims) {
    const protectedEntry = ownDataProperty(claims, "protected");
    const sanitizedEntry = ownDataProperty(claims, "sanitizedBy");
    const boundedEntry = ownDataProperty(claims, "boundedBy");
    const taskEntry = ownDataProperty(claims, "taskID");
    const requiredEntry = ownDataProperty(claims, "requiredSkills");
    const entries = [protectedEntry, sanitizedEntry, boundedEntry, taskEntry, requiredEntry];
    if (entries.some((entry) => entry?.accessor === true))
        return null;
    const value = (entry) => (entry && !entry.accessor ? entry.value : undefined);
    const sanitized = claimList(sanitizedEntry);
    const required = claimList(requiredEntry);
    if (!sanitized.valid || !required.valid)
        return null;
    const bounded = value(boundedEntry);
    const taskID = value(taskEntry);
    return [
        value(protectedEntry) === true,
        sanitized.list,
        typeof bounded === "string" ? bounded : "",
        typeof taskID === "string" ? taskID : "",
        required.list,
    ];
}
/** Canonical (bridge 1.0.0) claim digest: SHA-256 over the five-element claim tuple (content digest is bound separately). */
export function meshClaimDigest(claims) {
    const tuple = claimTuple(claims);
    return createHash("sha256").update(JSON.stringify(tuple ?? ["invalid-accessor"])).digest("hex");
}
/** SHA-256 hex over the normalized text of a string or message-like object. */
export function meshContentDigest(content) {
    const texts = [];
    const collectParts = (entry) => {
        if (!entry)
            return true;
        if (entry.accessor)
            return false;
        const array = ownArrayData(entry.value);
        if (array.invalid)
            return false;
        for (const part of array.values) {
            if (!isRecord(part))
                continue;
            const textEntry = ownDataProperty(part, "text");
            if (textEntry?.accessor)
                return false;
            if (textEntry && !textEntry.accessor && typeof textEntry.value === "string") {
                texts.push(textEntry.value);
            }
        }
        return true;
    };
    if (typeof content === "string")
        texts.push(content);
    else if (isRecord(content)) {
        const textEntry = ownDataProperty(content, "text");
        const contentEntry = ownDataProperty(content, "content");
        const payloadEntry = ownDataProperty(content, "payload");
        const partsEntry = ownDataProperty(content, "parts");
        if (textEntry?.accessor ||
            contentEntry?.accessor ||
            payloadEntry?.accessor ||
            partsEntry?.accessor) {
            return undefined;
        }
        if (textEntry && !textEntry.accessor && typeof textEntry.value === "string") {
            texts.push(textEntry.value);
        }
        if (contentEntry && !contentEntry.accessor && typeof contentEntry.value === "string") {
            texts.push(contentEntry.value);
        }
        if (payloadEntry && !payloadEntry.accessor) {
            const payload = payloadEntry.value;
            if (isRecord(payload)) {
                const payloadText = ownDataProperty(payload, "text");
                if (payloadText?.accessor)
                    return undefined;
                if (payloadText && !payloadText.accessor && typeof payloadText.value === "string") {
                    texts.push(payloadText.value);
                }
            }
        }
        if (!collectParts(partsEntry))
            return undefined;
        if (!collectParts(contentEntry))
            return undefined;
    }
    if (texts.length === 0)
        return undefined;
    return createHash("sha256").update(texts.join("\n")).digest("hex");
}
const DIGEST_RE = /^[0-9a-f]{64}$/i;
function pruneExpiredTokens(state, sID, now) {
    const tokens = state.provenanceBySession.get(sID);
    if (!tokens)
        return;
    for (const [id, rec] of tokens) {
        const expiry = rec.expiresAt ?? rec.createdAt + DEFAULT_PROVENANCE_TTL_MS;
        if (now >= expiry)
            tokens.delete(id);
    }
    if (tokens.size === 0)
        state.provenanceBySession.delete(sID);
}
/**
 * Metadata-only stamp. On ledger refusal the returned metadata is the unprovenanced form (see
 * `stampMeshMetadataResult`), so it never claims verified provenance; use the result form to
 * observe the refusal reason.
 */
export function stampMeshMetadata(sessionID, options, base = {}) {
    return stampMeshMetadataResult(sessionID, options, base).metadata;
}
export function stampMeshMetadataResult(sessionID, options, base = {}) {
    const state = getMeshState();
    const token = randomUUID();
    const sID = String(sessionID || "global");
    const isSynthetic = options.synthetic ??
        (options.kind === "remediation" ||
            options.kind === "visible" ||
            options.kind === "handoff" ||
            options.kind === "wake" ||
            options.kind === "delegation");
    const now = Date.now();
    const ttl = typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? Math.min(MAX_PROVENANCE_TTL_MS, Math.max(MIN_PROVENANCE_TTL_MS, options.ttlMs))
        : DEFAULT_PROVENANCE_TTL_MS;
    const contentDigest = typeof options.contentDigest === "string" && DIGEST_RE.test(options.contentDigest)
        ? options.contentDigest.toLowerCase()
        : options.content !== undefined
            ? meshContentDigest(options.content)
            : undefined;
    pruneExpiredTokens(state, sID, now);
    // Never evict live provenance: expired sessions/tokens are reclaimed, otherwise the insert is
    // refused and the token stays unrecorded (verification fails closed).
    const isExpired = (rec) => now >= (rec.expiresAt ?? rec.createdAt + DEFAULT_PROVENANCE_TTL_MS);
    let sessionTokens = state.provenanceBySession.get(sID);
    if (!sessionTokens) {
        const fresh = new Map();
        const admitted = setBoundedMapNoEvict(state.provenanceBySession, sID, fresh, MAX_BOUNDED_SESSIONS, (tokens) => [...tokens.values()].every(isExpired));
        if (admitted)
            sessionTokens = fresh;
    }
    const isProtected = options.protected ??
        (options.kind === "remediation" ||
            options.kind === "handoff" ||
            options.kind === "task-contract" ||
            options.kind === "skill-injection");
    const sanitizedBy = options.sanitizedBy?.length ? [...options.sanitizedBy] : undefined;
    const requiredSkills = options.requiredSkills?.length ? [...options.requiredSkills] : undefined;
    const recorded = sessionTokens ? setBoundedMapNoEvict(sessionTokens, token, {
        owner: options.owner,
        kind: options.kind,
        synthetic: isSynthetic,
        protected: Boolean(isProtected),
        ...(sanitizedBy ? { sanitizedBy } : {}),
        ...(options.boundedBy ? { boundedBy: options.boundedBy } : {}),
        ...(options.taskID ? { taskID: options.taskID } : {}),
        ...(requiredSkills ? { requiredSkills } : {}),
        ...(contentDigest ? { contentDigest } : {}),
        createdAt: now,
        expiresAt: now + ttl,
        claimDigest: meshClaimDigest({
            protected: Boolean(isProtected),
            sanitizedBy,
            boundedBy: options.boundedBy,
            taskID: options.taskID,
            requiredSkills,
        }),
    }, MAX_TOKENS_PER_SESSION, isExpired) : false;
    if (!recorded) {
        // Refused: the stamp id is not in the ledger, so no envelope may carry it or claim provenance.
        const sessionFull = sessionTokens === undefined;
        const refusal = sessionFull ? "session-capacity" : "token-capacity";
        recordMeshCapacityRefusal(sessionFull ? "provenanceSessionCapacity" : "provenanceTokenCapacity");
        const unprovenanced = {
            v: MESH_VERSION,
            owner: options.owner,
            kind: options.kind,
            synthetic: false,
            unprovenanced: true,
            refusal,
        };
        const refused = { ...copyOwnEnumerableData(base), [MESH_METADATA_KEY]: unprovenanced };
        if (options.owner === "opencode-hi")
            refused["opencode-hi"] = true;
        return { admitted: false, metadata: refused, refusal };
    }
    const envelope = {
        v: MESH_VERSION,
        owner: options.owner,
        kind: options.kind,
        token,
        synthetic: Boolean(isSynthetic),
        ...(isProtected ? { protected: true } : {}),
        ...(options.sanitizedBy?.length ? { sanitizedBy: [...options.sanitizedBy] } : {}),
        ...(options.boundedBy ? { boundedBy: options.boundedBy } : {}),
        ...(options.taskID ? { taskID: options.taskID } : {}),
        ...(options.requiredSkills?.length ? { requiredSkills: [...options.requiredSkills] } : {}),
        ...(contentDigest ? { contentDigest } : {}),
    };
    const out = {
        ...copyOwnEnumerableData(base),
        [MESH_METADATA_KEY]: envelope,
    };
    if (isSynthetic) {
        out.synthetic = true;
    }
    // R36: Guardian and Smart Questions read these metadata names today (integration keys, not
    // version fields); `legacyGuardian` keeps that cross-plugin contract.
    if (options.owner === "opencode-guardian" || options.legacyGuardian) {
        out["opencode-guardian"] = true;
        out["opencode-guardian-provenance"] = token;
        out["opencode-guardian-kind"] = options.kind === "visible" ? "visible" : "remediation";
    }
    if (options.owner === "opencode-smart-questions") {
        out["opencode-smart-questions"] = true;
    }
    if (options.owner === "opencode-hi") {
        out["opencode-hi"] = true;
    }
    if (options.requiredSkills?.length || options.taskID) {
        const lazyEntry = ownDataProperty(base, "lazySkill");
        const existingLazy = lazyEntry && !lazyEntry.accessor && isRecord(lazyEntry.value)
            ? copyOwnEnumerableData(lazyEntry.value)
            : {};
        out.lazySkill = {
            ...existingLazy,
            ...(options.taskID ? { taskId: options.taskID } : {}),
            ...(options.requiredSkills?.length ? { requiredSkills: [...options.requiredSkills] } : {}),
        };
    }
    return { admitted: true, metadata: out };
}
