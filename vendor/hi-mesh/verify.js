import { DEFAULT_PROVENANCE_TTL_MS, MESH_METADATA_KEY } from "./constants.js";
import { getMeshState, isDataArray, isMeshVersionCompatible, isRecord, ownArrayData, ownData, ownDataProperty, } from "./internal.js";
import { extractMetadataRecord, extractMetadataWithOwner, extractOwnMetadataRecord } from "./metadata.js";
import { SYNTHETIC_MESH_KINDS, meshClaimDigest, meshContentDigest } from "./stamp.js";
export function verifyMeshMetadata(sessionID, valueOrMetadata, expectedKind, expectedOwner) {
    if (!sessionID)
        return false;
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    return verifyMeshMetadataRecord(sessionID, extracted.meta, expectedKind, expectedOwner, extracted.owner, valueOrMetadata);
}
function hasAccessor(obj, keys) {
    return keys.some((key) => ownDataProperty(obj, key)?.accessor === true);
}
function meshEnvelope(meta) {
    const raw = ownData(meta, MESH_METADATA_KEY);
    return isRecord(raw) ? raw : undefined;
}
const LEGACY_PROVENANCE_KEY = "opencode-guardian-provenance";
const ENVELOPE_FIELDS = [
    "token",
    "contentDigest",
    "v",
    "owner",
    "kind",
    "synthetic",
    "protected",
    "sanitizedBy",
    "boundedBy",
    "taskID",
    "requiredSkills",
];
function resolveContentDigest(owner, wrapper) {
    const ownerDigest = meshContentDigest(owner);
    if (ownerDigest !== undefined)
        return ownerDigest;
    if (wrapper !== undefined && wrapper !== owner) {
        return meshContentDigest(wrapper);
    }
    return undefined;
}
function verifyMeshMetadataRecord(sessionID, meta, expectedKind, expectedOwner, candidate, wrapper) {
    const state = getMeshState();
    // "global" is the stamp-side bucket for an empty sessionID; it is never a
    // valid verification scope and is never merged into a concrete session (HI-M04).
    if (!sessionID || sessionID === "global")
        return false;
    const sessionTokens = state.provenanceBySession.get(sessionID);
    if (!sessionTokens)
        return false;
    if (hasAccessor(meta, [MESH_METADATA_KEY, LEGACY_PROVENANCE_KEY]))
        return false;
    const meshEnv = meshEnvelope(meta);
    if (meshEnv && hasAccessor(meshEnv, ENVELOPE_FIELDS))
        return false;
    const primaryTokenRaw = ownData(meshEnv, "token");
    const primaryToken = typeof primaryTokenRaw === "string" ? primaryTokenRaw : undefined;
    const legacyTokenRaw = ownData(meta, "opencode-guardian-provenance");
    const legacyToken = typeof legacyTokenRaw === "string" ? legacyTokenRaw : undefined;
    if (!primaryToken && !legacyToken)
        return false;
    const record = (primaryToken ? sessionTokens.get(primaryToken) : undefined) ??
        (legacyToken ? sessionTokens.get(legacyToken) : undefined);
    if (!record)
        return false;
    const expiry = record.expiresAt ?? record.createdAt + DEFAULT_PROVENANCE_TTL_MS;
    if (Date.now() >= expiry) {
        if (primaryToken && sessionTokens.get(primaryToken) === record)
            sessionTokens.delete(primaryToken);
        else if (legacyToken)
            sessionTokens.delete(legacyToken);
        if (sessionTokens.size === 0 && state.provenanceBySession.get(sessionID) === sessionTokens) {
            state.provenanceBySession.delete(sessionID);
        }
        return false;
    }
    if (record.contentDigest !== undefined) {
        const envDigest = ownData(meshEnv, "contentDigest");
        if (meshEnv &&
            !(typeof envDigest === "string" && envDigest.toLowerCase() === record.contentDigest)) {
            return false;
        }
        if (resolveContentDigest(candidate, wrapper) !== record.contentDigest)
            return false;
    }
    else if (meshEnv && ownData(meshEnv, "contentDigest") !== undefined) {
        return false;
    }
    if (meshEnv) {
        if (!isMeshVersionCompatible(ownData(meshEnv, "v")))
            return false;
        const envOwner = ownData(meshEnv, "owner");
        if (typeof envOwner !== "string" || envOwner !== record.owner)
            return false;
        const envKind = ownData(meshEnv, "kind");
        if (typeof envKind !== "string" || envKind !== record.kind)
            return false;
        const envSynthetic = ownData(meshEnv, "synthetic");
        // `synthetic` is not in the claim digest (pinned five-element tuple): the envelope must carry
        // an explicit boolean equal to the record, so a stripped claim never verifies.
        if (typeof envSynthetic !== "boolean" || envSynthetic !== (record.synthetic === true))
            return false;
        // Bind the capability token to the claims it was minted with. Ledger records may omit
        // `claimDigest`; their claims are then compared exactly via the canonical digest.
        if (typeof record.claimDigest === "string") {
            if (meshClaimDigest(meshEnv) !== record.claimDigest)
                return false;
        }
        else {
            // Records without a stored digest: exact claim equality. Absent claims normalize to
            // canonical defaults inside meshClaimDigest; any added/changed/absent claim fails.
            if (meshClaimDigest(record) !== meshClaimDigest(meshEnv))
                return false;
        }
    }
    if (expectedOwner && record.owner !== expectedOwner)
        return false;
    if (expectedKind) {
        const allowed = Array.isArray(expectedKind) ? expectedKind : [expectedKind];
        if (!allowed.includes(record.kind))
            return false;
    }
    return true;
}
/**
 * Per-node trust: only provenance carried by this exact object counts.
 * Nested `payload`/`info`/`state` metadata is intentionally ignored here so a
 * verified child can never vouch for a sibling or parent field (HI-R088).
 */
export function isDirectlyTrustedMeshMessage(value, sessionID, expectedKind) {
    if (!isRecord(value))
        return false;
    const effectiveExpectedKind = expectedKind ?? SYNTHETIC_MESH_KINDS;
    const meta = extractOwnMetadataRecord(value);
    if (!sessionID || !meta)
        return false;
    if (!verifyMeshMetadataRecord(sessionID, meta, effectiveExpectedKind, undefined, value)) {
        return false;
    }
    const meshEnv = meshEnvelope(meta);
    return !(expectedKind === undefined && ownData(meshEnv, "synthetic") === false);
}
export function isTrustedMeshMessage(value, sessionID, expectedKind) {
    // Bounded iterative walk: cycles, excessive depth or node count fail closed (false)
    // instead of overflowing the stack on host-supplied nested values.
    const seen = new Set();
    const stack = [{ node: value, depth: 0 }];
    while (stack.length > 0) {
        const { node, depth } = stack.pop();
        if (!isRecord(node) || seen.has(node))
            continue;
        if (depth > MAX_TRUST_WALK_DEPTH || seen.size >= MAX_TRUST_WALK_NODES)
            return false;
        seen.add(node);
        if (isDirectlyTrustedMeshMessage(node, sessionID, expectedKind))
            return true;
        const nodeParts = ownData(node, "parts");
        const nodeContent = ownData(node, "content");
        const rawParts = isDataArray(nodeParts)
            ? nodeParts
            : isDataArray(nodeContent)
                ? nodeContent
                : undefined;
        const message = ownData(node, "message");
        const prompt = ownData(node, "prompt");
        if (isRecord(message))
            stack.push({ node: message, depth: depth + 1 });
        if (isRecord(prompt))
            stack.push({ node: prompt, depth: depth + 1 });
        if (rawParts) {
            const parts = ownArrayData(rawParts);
            if (parts.invalid)
                return false;
            // Visit parts in order (pushed reversed onto the LIFO stack); cap the fan-out.
            for (let i = Math.min(parts.values.length, MAX_TRUST_WALK_NODES) - 1; i >= 0; i--) {
                stack.push({ node: parts.values[i], depth: depth + 1 });
            }
        }
    }
    return false;
}
const MAX_TRUST_WALK_DEPTH = 16;
const MAX_TRUST_WALK_NODES = 512;
/**
 * @deprecated Permissive legacy check: trusts unverified metadata flags (for example
 * `opencode-guardian`/`opencode-smart-questions`) and an optional session. Security-sensitive callers
 * (context processing/pruning) MUST use {@link isVerifiedMeshProtectedPart}
 * (`part`, `sessionID`, `parentMessage`), which requires ledger-verified provenance.
 */
export function isMeshProtectedPart(part, parentMessage, sessionID) {
    for (const candidate of [part, parentMessage]) {
        if (!isRecord(candidate))
            continue;
        const meta = extractMetadataRecord(candidate);
        if (!meta)
            continue;
        const meshEnv = meshEnvelope(meta);
        const primaryToken = ownData(meshEnv, "token");
        const legacyToken = ownData(meta, "opencode-guardian-provenance");
        const hasProvenanceToken = (typeof primaryToken === "string" && primaryToken.length > 0) ||
            (typeof legacyToken === "string" && legacyToken.length > 0);
        // With a session, a provenance-bearing candidate counts only when the
        // ledger verifies it; a forged envelope never reaches the claim checks.
        const verified = Boolean(sessionID) && hasProvenanceToken && verifyMeshMetadata(sessionID, candidate);
        if (sessionID && hasProvenanceToken && !verified)
            continue;
        if (meshEnv) {
            if (sessionID && !verified)
                continue;
            if (ownData(meshEnv, "protected") === true)
                return true;
            const kind = ownData(meshEnv, "kind");
            if (kind === "remediation" ||
                kind === "handoff" ||
                kind === "task-contract" ||
                kind === "skill-injection") {
                return true;
            }
        }
        const isHostSynthetic = ownData(candidate, "type") === "synthetic" ||
            ownData(candidate, "synthetic") === true ||
            ownData(candidate, "ignored") === true;
        if ((!sessionID || isHostSynthetic) &&
            (ownData(meta, "opencode-guardian") === true || ownData(meta, "opencode-smart-questions") === true)) {
            return true;
        }
        const hiOutput = ownData(meta, "hiOutput");
        if (isRecord(hiOutput) && ownData(hiOutput, "protected") === true && (!sessionID || verified)) {
            return true;
        }
    }
    return false;
}
/**
 * Strict session-bound check: requires a non-empty sessionID and a
 * ledger-verified provenance token; never trusts session-less owner flags.
 */
export function isVerifiedMeshProtectedPart(part, sessionID, parentMessage) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    for (const candidate of [part, parentMessage]) {
        if (!isRecord(candidate))
            continue;
        const extracted = extractMetadataWithOwner(candidate);
        if (!extracted)
            continue;
        const { meta, owner } = extracted;
        if (!verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, owner, candidate))
            continue;
        const meshEnv = meshEnvelope(meta);
        if (meshEnv) {
            const kind = ownData(meshEnv, "kind");
            if (ownData(meshEnv, "protected") === true ||
                kind === "remediation" ||
                kind === "handoff" ||
                kind === "task-contract" ||
                kind === "skill-injection") {
                return true;
            }
        }
    }
    return false;
}
/**
 * Provenance-verified sanitized marker: requires a concrete sessionID and a
 * ledger token whose stored claims match the envelope.
 */
export function wasMeshSanitized(valueOrMetadata, sessionID, owner) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    const { meta, owner: metaOwner } = extracted;
    const meshEnv = meshEnvelope(meta);
    const sanitizedEntry = ownDataProperty(meshEnv, "sanitizedBy");
    if (!sanitizedEntry || sanitizedEntry.accessor)
        return false;
    const sanitizedBy = ownArrayData(sanitizedEntry.value);
    if (sanitizedBy.invalid || sanitizedBy.values.length === 0)
        return false;
    if (!verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, metaOwner, valueOrMetadata)) {
        return false;
    }
    return owner ? sanitizedBy.values.includes(owner) : true;
}
/**
 * Provenance-verified bounded marker. A shaped `boundedBy` claim or a bare
 * `hiOutput.bounded` flag can be copied/forged, so only a mesh token minted for
 * this session with the same claim skips output bounding.
 */
export function wasMeshBounded(valueOrMetadata, sessionID) {
    if (typeof sessionID !== "string" || sessionID.length === 0)
        return false;
    const extracted = extractMetadataWithOwner(valueOrMetadata);
    if (!extracted)
        return false;
    const { meta, owner } = extracted;
    const meshEnv = meshEnvelope(meta);
    const boundedBy = ownData(meshEnv, "boundedBy");
    if (typeof boundedBy !== "string" || boundedBy.length === 0)
        return false;
    return verifyMeshMetadataRecord(sessionID, meta, undefined, undefined, owner, valueOrMetadata);
}
