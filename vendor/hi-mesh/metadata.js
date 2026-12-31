import { MESH_METADATA_KEY } from "./constants.js";
import { isRecord, ownData } from "./internal.js";
export function extractMetadataWithOwner(value) {
    if (!isRecord(value))
        return undefined;
    const meta = ownData(value, "metadata");
    if (isRecord(meta) && Object.keys(meta).length > 0)
        return { meta, owner: value };
    const prompt = ownData(value, "prompt");
    const promptMeta = ownData(prompt, "metadata");
    if (isRecord(promptMeta) && Object.keys(promptMeta).length > 0) {
        return { meta: promptMeta, owner: prompt };
    }
    const info = ownData(value, "info");
    const infoMeta = ownData(info, "metadata");
    if (isRecord(infoMeta) && Object.keys(infoMeta).length > 0) {
        return { meta: infoMeta, owner: info };
    }
    const payload = ownData(value, "payload");
    const payloadMeta = ownData(payload, "metadata");
    if (isRecord(payloadMeta) && Object.keys(payloadMeta).length > 0) {
        return { meta: payloadMeta, owner: payload };
    }
    const state = ownData(value, "state");
    const stateMeta = ownData(state, "metadata");
    if (isRecord(stateMeta) && Object.keys(stateMeta).length > 0) {
        return { meta: stateMeta, owner: state };
    }
    if (isRecord(meta))
        return { meta, owner: value };
    if (isRecord(promptMeta))
        return { meta: promptMeta, owner: prompt };
    if (isRecord(infoMeta))
        return { meta: infoMeta, owner: info };
    if (isRecord(payloadMeta))
        return { meta: payloadMeta, owner: payload };
    if (isRecord(stateMeta))
        return { meta: stateMeta, owner: state };
    if (isRecord(ownData(value, MESH_METADATA_KEY)) ||
        ownData(value, "opencode-guardian") === true ||
        ownData(value, "opencode-smart-questions") === true ||
        ownData(value, "opencode-hi") === true ||
        typeof ownData(value, "hi-internal") === "string" ||
        typeof ownData(value, "hi-message") === "string") {
        return { meta: value, owner: value };
    }
    return undefined;
}
export function extractMetadataRecord(value) {
    return extractMetadataWithOwner(value)?.meta;
}
/**
 * Metadata carried by this exact node, never borrowed from a wrapped
 * `prompt`/`info`/`payload`/`state` child. HI-R088: a verified nested part
 * must not vouch for a sibling or parent text field, so per-node trust is
 * decided from per-node provenance only.
 */
export function extractOwnMetadataRecord(value) {
    if (!isRecord(value))
        return undefined;
    const meta = ownData(value, "metadata");
    if (isRecord(meta))
        return meta;
    if (isRecord(ownData(value, MESH_METADATA_KEY)) ||
        ownData(value, "opencode-guardian") === true ||
        ownData(value, "opencode-smart-questions") === true ||
        ownData(value, "opencode-hi") === true ||
        typeof ownData(value, "opencode-guardian-provenance") === "string" ||
        typeof ownData(value, "hi-internal") === "string" ||
        typeof ownData(value, "hi-message") === "string") {
        return value;
    }
    return undefined;
}
