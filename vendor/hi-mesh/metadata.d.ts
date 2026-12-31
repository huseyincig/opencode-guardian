export declare function extractMetadataWithOwner(value: unknown): {
    meta: Record<string, unknown>;
    owner: unknown;
} | undefined;
export declare function extractMetadataRecord(value: unknown): Record<string, unknown> | undefined;
/**
 * Metadata carried by this exact node, never borrowed from a wrapped
 * `prompt`/`info`/`payload`/`state` child. HI-R088: a verified nested part
 * must not vouch for a sibling or parent text field, so per-node trust is
 * decided from per-node provenance only.
 */
export declare function extractOwnMetadataRecord(value: unknown): Record<string, unknown> | undefined;
