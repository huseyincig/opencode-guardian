import type { MeshWireVersion } from "./constants.js";
import { MESH_STATE_RPC_DEFINITION } from "./rpc-definition.js";
export interface MeshStateRpcRegistration {
    dispose?: () => Promise<void> | void;
    /** Official V2 event publisher (`RpcRegistration.events.emit`); used best-effort for `updated`. */
    events?: {
        emit?: (event: "updated", payload: Readonly<Record<string, unknown>>) => Promise<void> | void;
    } | undefined;
    /** Legacy top-level publisher; consulted only when `events.emit` is absent. */
    emit?: (event: string, payload: unknown) => Promise<void> | void;
}
/** Handler set for the mesh state RPC; explicit keys keep the official `RpcHandlers` assignable. */
export type MeshStateRpcHandlers = {
    sessionState: (arg: any, callOptions?: any) => Promise<any>;
    setInteractionLease: (arg: any, callOptions?: any) => Promise<any>;
};
export type MeshStateRpcRegister = ((definition: typeof MESH_STATE_RPC_DEFINITION, handlers: MeshStateRpcHandlers) => Promise<MeshStateRpcRegistration | void> | MeshStateRpcRegistration | void);
export type MeshRpcFailureCode = "unavailable" | "timeout" | "invalid_output" | "cancelled" | "error";
export type MeshRpcResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    code: MeshRpcFailureCode;
    message?: string;
};
export type MeshCapability = "policy.gate" | "interaction.ask" | "orchestration.task" | "skills.catalog" | "context.prune";
export type MeshMessageKind = "remediation" | "visible" | "handoff" | "wake" | "delegation" | "task-contract" | "skill-injection" | "trimmed-output" | "tool-output";
export type MeshLeaseKind = "user_interaction" | "active_remediation" | "orchestration_dispatch";
export type HandoffKind = "clarification" | "choice" | "approval";
export type HandoffAutoSelect = "allowed" | "forbidden";
export interface OpenCodeHandoff {
    version: "v1";
    source: string;
    action: "question_required";
    kind: HandoffKind;
    autoSelect: HandoffAutoSelect;
    handoffId: string;
}
export interface MeshPeerDescriptor {
    id: string;
    version: number;
    directory: string;
    capabilities: readonly MeshCapability[];
    metadata?: Record<string, unknown> | undefined;
}
export interface MeshMetadataEnvelope {
    v: MeshWireVersion;
    owner: string;
    kind: MeshMessageKind;
    token: string;
    synthetic?: boolean | undefined;
    protected?: boolean | undefined;
    sanitizedBy?: readonly string[] | undefined;
    boundedBy?: string | undefined;
    taskID?: string | undefined;
    requiredSkills?: readonly string[] | undefined;
    contentDigest?: string | undefined;
}
export interface MeshStampOptions {
    /** Provenance lifetime in ms; clamped to the provenance TTL bounds. */
    ttlMs?: number | undefined;
    /** Content to bind the token to (SHA-256 over normalized text). */
    content?: unknown;
    /** Explicit 64-hex SHA-256 content digest. */
    contentDigest?: string | undefined;
    owner: string;
    kind: MeshMessageKind;
    protected?: boolean | undefined;
    sanitizedBy?: readonly string[] | undefined;
    boundedBy?: string | undefined;
    taskID?: string | undefined;
    requiredSkills?: readonly string[] | undefined;
    synthetic?: boolean | undefined;
    legacyGuardian?: boolean | undefined;
}
/** Why a provenance stamp was not recorded in the ledger (live provenance is never evicted). */
export type MeshStampRefusal = "session-capacity" | "token-capacity";
/**
 * Explicit stamp outcome. When `admitted` is false the token is NOT in the ledger: `metadata`
 * then carries no token, no `synthetic`/guardian provenance claims and an `unprovenanced`
 * envelope, so it can never read as verified provenance.
 */
export interface MeshStampResult {
    admitted: boolean;
    metadata: Record<string, unknown>;
    refusal?: MeshStampRefusal | undefined;
}
export type MeshPeerRefusal = "invalid-id" | "version-mismatch" | "invalid-capabilities" | "invalid-directory" | "capacity";
/** Explicit registration outcome; `dispose` is always callable (a no-op when not admitted). */
export interface MeshPeerRegistrationResult {
    admitted: boolean;
    dispose: () => void;
    refusal?: MeshPeerRefusal | undefined;
    /** True when descriptor metadata had non-plain/accessor/over-deep parts that were dropped from the copy. */
    metadataOmitted?: boolean | undefined;
}
/** Bounded counters of capacity refusals; never carries ids, paths or tokens. */
export interface MeshCapacityRefusals {
    provenanceSessionCapacity: number;
    provenanceTokenCapacity: number;
    peerCapacity: number;
    total: number;
}
export interface MeshSessionLease {
    sessionID: string;
    owner: string;
    kind: MeshLeaseKind;
    priority: number;
    acquiredAt: number;
    expiresAt: number;
    reason?: string | undefined;
}
export interface MeshAgentProfile {
    sessionID: string;
    agentName?: string | undefined;
    capability: "write-allowed" | "read-only" | "unknown";
    access?: "primary" | "read-write" | "read-only" | "unknown" | undefined;
    taskID?: string | undefined;
    requiredSkills?: readonly string[] | undefined;
    allowedSkills?: readonly string[] | undefined;
    defaultSkills?: readonly string[] | undefined;
    maxActiveSkills?: number | undefined;
    /** Who performs automatic skill binding; absent means not reported. */
    bindingOwner?: "self" | "external" | undefined;
    managedBy: string;
}
export interface MeshInterventionRecord {
    sessionID: string;
    directory: string;
    owner: string;
    kind: "preflight-blocked" | "post-remediation" | "post-warning" | "stream-interrupt";
    ruleIds: readonly string[];
    deterministic: boolean;
    active: boolean;
    updatedAt: number;
    title?: string | undefined;
    message?: string | undefined;
}
export interface MeshSkillHit {
    id: string;
    name?: string | undefined;
    description?: string | undefined;
    scope: "native" | "vault" | "bundled";
    origin?: "host" | "project" | "global" | "bundled" | undefined;
    score: number;
    coverage?: number | undefined;
}
export interface MeshSkillCatalogProvider {
    owner: string;
    directory: string;
    search: (query: string, options?: {
        topK?: number;
        scope?: "native" | "vault";
        allowedIds?: ReadonlySet<string> | readonly string[];
        signal?: AbortSignal;
    }) => Promise<readonly MeshSkillHit[]>;
}
/** Server-local `ctx.rpc` call options: only a signal; location/headers are forbidden by the host. */
export interface MeshRpcServerCallOptions {
    signal?: AbortSignal | undefined;
    location?: never;
    headers?: never;
}
/** Network/TUI/GUI `client.rpc` call options: an optional signal and directory location. */
export interface MeshRpcClientCallOptions {
    signal?: AbortSignal | undefined;
    location?: {
        directory: string;
    } | undefined;
}
export type MeshRoleProfileResolver = (sessionID: string, directory: string, 
/** Aborted on per-resolver deadline, caller cancellation and finalization (cooperative). */
context?: {
    signal?: AbortSignal;
}) => Promise<MeshAgentProfile | undefined> | MeshAgentProfile | undefined;
interface ProvenanceRecord {
    owner: string;
    kind: MeshMessageKind;
    synthetic: boolean;
    protected?: boolean | undefined;
    sanitizedBy?: readonly string[] | undefined;
    boundedBy?: string | undefined;
    taskID?: string | undefined;
    requiredSkills?: readonly string[] | undefined;
    createdAt: number;
    expiresAt?: number | undefined;
    contentDigest?: string | undefined;
    /** Digest of the envelope claims (protected/sanitizedBy/boundedBy/taskID/requiredSkills/contentDigest). */
    claimDigest?: string | undefined;
}
interface PromptSkillClaim {
    owner: string;
    skillIDs: string[];
    claimedAt: number;
}
interface TrackedHandoff {
    handoff: OpenCodeHandoff;
    createdAt: number;
}
export interface HandoffGlobalState {
    activeHandoffsBySession: Map<string, TrackedHandoff>;
    closedHandoffIds: Map<string, number>;
}
export interface RpcStandbyCandidate {
    owner: string;
    directory?: string | undefined;
    rpcRegister: MeshStateRpcRegister;
    disposed: boolean;
    activeDispose?: (() => Promise<void>) | undefined;
}
export interface MeshPeerRegistrationHandle {
    descriptor: MeshPeerDescriptor;
    onSessionForget?: ((sessionID: string) => void) | undefined;
}
/** Bounded counts of fail-closed peer registrations; never carries peer ids or paths. */
export interface MeshPeerRejections {
    invalidId: number;
    versionMismatch: number;
    invalidDirectory: number;
    lastForeignMajor?: number | undefined;
    total: number;
}
export interface MeshGlobalState {
    version: number;
    coordinationRoot?: Record<string, unknown> | undefined;
    coordinationWrites?: Map<"guardian" | "smartQuestions", Record<string, unknown>> | undefined;
    peersByKey: Map<string, {
        descriptor: MeshPeerDescriptor;
        count: number;
        onSessionForgets?: Set<(sessionID: string) => void> | undefined;
        handles?: Map<symbol, MeshPeerRegistrationHandle> | undefined;
        legacy?: {
            count: number;
            descriptor: MeshPeerDescriptor;
            onSessionForgets: Set<(sessionID: string) => void>;
        } | undefined;
    }>;
    provenanceBySession: Map<string, Map<string, ProvenanceRecord>>;
    leasesBySession: Map<string, Map<string, MeshSessionLease>>;
    interventionsBySession: Map<string, MeshInterventionRecord>;
    roleResolversByKey: Map<string, {
        owner: string;
        directory: string;
        resolve: MeshRoleProfileResolver;
    }>;
    skillProvidersByKey: Map<string, MeshSkillCatalogProvider>;
    promptSkillClaims: Map<string, PromptSkillClaim>;
    rpcHostsByDir: Map<string, {
        owner: string;
        releaseAll: () => void;
    }>;
    rpcStandbysByDir?: Map<string, RpcStandbyCandidate[]> | undefined;
    remoteInteractionLeases: Map<string, () => void>;
    remoteInteractionLeaseExpiry?: WeakMap<() => void, number> | undefined;
    /** Lazily created on adopted states; absent means zero rejections. */
    rejections?: MeshPeerRejections | undefined;
    /** Lazily created capacity refusals (provenance stamps, peer registrations); absent means zero. */
    refusals?: MeshCapacityRefusals | undefined;
}
export {};
