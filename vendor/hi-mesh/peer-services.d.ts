import { type MeshAgentProfile, type MeshRoleProfileResolver, type MeshSkillCatalogProvider, type MeshSkillHit } from "./types.js";
/**
 * Cross-plugin scope contract: a resolver is keyed by (directory, owner) and
 * may only vouch for profiles it manages. A resolver whose returned profile
 * names a different `managedBy` than its registering owner is a foreign claim
 * and is ignored at resolution; an empty owner or non-function resolver is
 * refused at registration (no-op disposer). A stale disposer never removes a
 * newer registration under the same key.
 */
export declare function registerRoleProfileResolver(input: {
    owner: string;
    directory?: string | undefined;
    resolve: MeshRoleProfileResolver;
}): () => void;
export declare function resolveMeshAgentProfile(sessionID: string, directory?: string, options?: {
    /** Per-resolver deadline (default 2000ms). */
    timeoutMs?: number | undefined;
    /** Caller cancellation; aborts the in-flight resolver and stops the chain. */
    signal?: AbortSignal | undefined;
}): Promise<MeshAgentProfile | undefined>;
export declare function registerSkillCatalogProvider(provider: MeshSkillCatalogProvider): () => void;
export declare function queryMeshSkills(query: string, options?: {
    directory?: string | undefined;
    topK?: number | undefined;
    scope?: "native" | "vault" | undefined;
    allowedIds?: ReadonlySet<string> | readonly string[] | undefined;
    timeoutMs?: number | undefined;
    /** Caller cancellation; aborts the in-flight provider search and stops the chain. */
    signal?: AbortSignal | undefined;
}): Promise<readonly MeshSkillHit[] | undefined>;
export declare function claimPromptSkillBinding(sessionID: string, turnKey: string, owner: string, skillIDs: readonly string[]): {
    claimed: boolean;
    existingOwner?: string | undefined;
    mergedSkillIDs: string[];
};
