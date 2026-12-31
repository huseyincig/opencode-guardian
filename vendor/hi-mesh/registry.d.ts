import { type MeshCapability, type MeshPeerDescriptor, type MeshPeerRegistrationResult, type MeshPeerRejections } from "./types.js";
export declare function getMeshPeerRejections(): Readonly<MeshPeerRejections>;
export interface MeshPeerRegistrationInput {
    id: string;
    capabilities?: readonly MeshCapability[] | undefined;
    directory?: string | undefined;
    version?: number | undefined;
    metadata?: Record<string, unknown> | undefined;
    onSessionForget?: ((sessionID: string) => void) | undefined;
}
/** Disposer-only form; a refused registration yields a no-op disposer (use the result form to detect it). */
export declare function registerMeshPeer(input: MeshPeerRegistrationInput): () => void;
/** Explicit registration outcome: admitted, or a detectable refusal reason (never a silent no-op). */
export declare function registerMeshPeerResult(input: MeshPeerRegistrationInput): MeshPeerRegistrationResult;
export declare function getMeshPeers(options?: {
    directory?: string | undefined;
    capability?: MeshCapability | undefined;
}): MeshPeerDescriptor[];
export declare function hasMeshCapability(capability: MeshCapability, directory?: string): boolean;
