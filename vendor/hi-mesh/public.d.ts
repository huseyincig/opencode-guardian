/**
 * Clean production Mesh surface: public APIs and types only. Test-only helpers
 * (`resetMeshStateForTests`) and internal state maps are intentionally excluded.
 */
export { MESH_VERSION, BRIDGE_REVISION, MESH_SYMBOL, COORDINATION_SYMBOL, HANDOFF_STATE_SYMBOL, MESH_METADATA_KEY, OPENCODE_HANDOFF_HEADER, GUARDIAN_REMEDIATION_MARKER, MESH_REMEDIATION_MARKER, MESH_STATE_RPC_ID, DEFAULT_HANDOFF_TTL_MS, CLOSED_HANDOFF_TTL_MS, MAX_BOUNDED_SESSIONS, MAX_TOKENS_PER_SESSION, DEFAULT_PROVENANCE_TTL_MS, MIN_PROVENANCE_TTL_MS, MAX_PROVENANCE_TTL_MS, MESH_SKILL_PROVIDER_TIMEOUT_MS, MIN_MESH_LEASE_TTL_MS, MAX_MESH_LEASE_TTL_MS, } from "./constants.js";
export type { MeshCapability, MeshMessageKind, MeshLeaseKind, HandoffKind, HandoffAutoSelect, OpenCodeHandoff, MeshPeerDescriptor, MeshMetadataEnvelope, MeshStampOptions, MeshSessionLease, MeshAgentProfile, MeshInterventionRecord, MeshSkillHit, MeshSkillCatalogProvider, MeshRoleProfileResolver, MeshRpcFailureCode, MeshRpcResult, MeshStateRpcRegistration, MeshPeerRejections, } from "./types.js";
export { MESH_STATE_RPC_DEFINITION } from "./rpc-definition.js";
export type { MeshStampRefusal, MeshStampResult, MeshPeerRefusal, MeshPeerRegistrationResult, MeshCapacityRefusals, } from "./types.js";
export { canonicalMeshDirectory, strictMeshDirectory, isMeshVersionCompatible, getMeshCapacityRefusals } from "./internal.js";
export { registerMeshPeer, registerMeshPeerResult, getMeshPeers, hasMeshCapability, getMeshPeerRejections } from "./registry.js";
export { stampMeshMetadata, stampMeshMetadataResult, meshClaimDigest, meshContentDigest } from "./stamp.js";
export { extractMetadataRecord } from "./metadata.js";
export { verifyMeshMetadata, isTrustedMeshMessage, isMeshProtectedPart, isVerifiedMeshProtectedPart, wasMeshSanitized, wasMeshBounded, } from "./verify.js";
export { forgetMeshSession } from "./session.js";
export { MeshLeaseCapacityError, acquireSessionLease, getBlockingSessionLease, isSessionWaitingOnUser, isSessionRemediating, } from "./lease.js";
export { createMeshHandoffId, formatMeshHandoff, parseMeshHandoff, extractTrustedMeshHandoff, extractCurrentTurnMeshHandoff, setActiveMeshHandoff, getActiveMeshHandoff, consumeActiveMeshHandoff, invalidateActiveMeshHandoff, clearActiveMeshHandoff, } from "./handoff.js";
export { registerRoleProfileResolver, resolveMeshAgentProfile, registerSkillCatalogProvider, queryMeshSkills, claimPromptSkillBinding, } from "./peer-services.js";
export { recordMeshIntervention, getLatestMeshIntervention, clearMeshIntervention, } from "./intervention.js";
export { MeshRpcError, callMeshRpc, callMeshRpcResult, registerMeshStateRpc } from "./rpc.js";
export type { MeshRpcCallResult } from "./rpc.js";
