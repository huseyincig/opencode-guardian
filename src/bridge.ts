/**
 * Guardian's view of the private `hi-mesh` protocol (wire major 1, bridge revision 1.0.0).
 *
 * The wire implementation is the manifest-verified build in `vendor/hi-mesh/`; do not
 * re-implement it here. Only Guardian-local helpers that the canonical public surface
 * does not provide live in this file, and they operate on canonical state.
 */
import { randomUUID } from "node:crypto";
import {
  acquireSessionLease as acquireCanonicalSessionLease,
  clearMeshIntervention as clearCanonicalMeshIntervention,
  MAX_MESH_LEASE_TTL_MS,
  MIN_MESH_LEASE_TTL_MS,
  type MeshAgentProfile,
  type MeshLeaseKind,
  type MeshSessionLease,
} from "../vendor/hi-mesh/public.js";
import { getMeshState, strictLeaseScope } from "../vendor/hi-mesh/internal.js";
import { DEFAULT_LEASE_TTL_MS } from "../vendor/hi-mesh/lease.js";

export * from "../vendor/hi-mesh/public.js";
export { MESH_STATE_RPC_DEFINITION } from "../vendor/hi-mesh/rpc-definition.js";
export { resetMeshStateForTests } from "../vendor/hi-mesh/rpc.js";

const leaseTokens = new WeakMap<MeshSessionLease, string>();

function findLease(sessionID: string, owner: string, kind: MeshLeaseKind): MeshSessionLease | undefined {
  return getMeshState().leasesBySession.get(String(sessionID ?? ""))?.get(`${owner}::${kind}`);
}

/** Canonical acquire (throws `MeshLeaseCapacityError` at capacity), tagged with a local renewal token. */
export function acquireSessionLease(
  input: Parameters<typeof acquireCanonicalSessionLease>[0]
): (() => void) & { leaseToken: string } {
  const release = acquireCanonicalSessionLease(input);
  const leaseToken = randomUUID();
  const lease = findLease(input.sessionID, input.owner, input.kind);
  if (lease) leaseTokens.set(lease, leaseToken);
  return Object.assign(release, { leaseToken });
}

/**
 * Extends a live lease in place so its original release function stays valid
 * (re-acquiring would replace the record). Never revives an expired lease.
 */
export function renewSessionLease(input: {
  sessionID: string;
  owner: string;
  kind: MeshLeaseKind;
  ttlMs?: number | undefined;
  leaseToken?: string | undefined;
}): boolean {
  const lease = findLease(input.sessionID, input.owner, input.kind);
  const now = Date.now();
  if (!lease || lease.expiresAt <= now) return false;
  if (input.leaseToken !== undefined && leaseTokens.get(lease) !== input.leaseToken) return false;
  const requested =
    typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? input.ttlMs
      : DEFAULT_LEASE_TTL_MS[input.kind];
  lease.expiresAt = now + Math.min(MAX_MESH_LEASE_TTL_MS, Math.max(MIN_MESH_LEASE_TTL_MS, requested));
  return true;
}

const ROLE_RESOLVER_TIMEOUT_MS = 2_000;
const CAPABILITY_RESTRICTIVENESS: Record<string, number> = {
  "read-only": 3,
  "write-requires-approval": 2,
  "write-allowed": 1,
};

type RoleResolverEntry =
  ReturnType<typeof getMeshState>["roleResolversByKey"] extends Map<string, infer Entry> ? Entry : never;

async function askRoleResolver(
  entry: RoleResolverEntry,
  sessionID: string,
  directory: string,
  timeoutMs: number,
  callerSignal: AbortSignal | undefined
): Promise<MeshAgentProfile | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    const expired = new Promise<undefined>((resolve) => {
      stop = () => {
        controller.abort();
        resolve(undefined);
      };
      timer = setTimeout(stop, timeoutMs);
      callerSignal?.addEventListener("abort", stop, { once: true });
    });
    const pending = Promise.resolve().then(() =>
      entry.resolve(sessionID, directory, { signal: controller.signal })
    );
    const profile = await Promise.race([pending, expired]);
    return profile &&
      profile.managedBy === entry.owner &&
      Object.hasOwn(CAPABILITY_RESTRICTIVENESS, profile.capability)
      ? profile
      : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    if (stop) callerSignal?.removeEventListener("abort", stop);
    controller.abort();
  }
}

/**
 * Overrides the canonical first-registered-wins lookup: every in-scope resolver is asked and the
 * most restrictive answer wins. Exact-directory resolvers take precedence over `"*"` ones.
 */
export async function resolveMeshAgentProfile(
  sessionID: string,
  directory?: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<MeshAgentProfile | undefined> {
  const signal = options?.signal;
  if (!sessionID || signal?.aborted) return undefined;
  const target = strictLeaseScope(directory);
  if (target === undefined) return undefined;
  const requested = options?.timeoutMs;
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0
      ? Math.min(requested, 2_147_483_647)
      : ROLE_RESOLVER_TIMEOUT_MS;
  const entries = Array.from(getMeshState().roleResolversByKey.values());
  const tiers =
    target === "*"
      ? [entries]
      : [
          entries.filter((entry) => entry.directory === target),
          entries.filter((entry) => entry.directory === "*"),
        ];
  for (const tier of tiers) {
    const answers = await Promise.all(
      tier.map((entry) => askRoleResolver(entry, sessionID, target, timeoutMs, signal))
    );
    if (signal?.aborted) return undefined;
    let strictest: MeshAgentProfile | undefined;
    for (const profile of answers) {
      if (!profile) continue;
      if (
        !strictest ||
        (CAPABILITY_RESTRICTIVENESS[profile.capability] ?? 0) >
          (CAPABILITY_RESTRICTIVENESS[strictest.capability] ?? 0)
      ) {
        strictest = profile;
      }
    }
    if (strictest) return strictest;
  }
  return undefined;
}

/** Canonical clear is owner-agnostic; `expectedOwner` keeps Guardian from erasing a sibling's record. */
export function clearMeshIntervention(sessionID: string, expectedOwner?: string): void {
  if (expectedOwner) {
    const existing = getMeshState().interventionsBySession.get(sessionID);
    if (existing && existing.owner !== expectedOwner) return;
  }
  clearCanonicalMeshIntervention(sessionID);
}

/** Drops only `owner`'s provenance, leases and intervention; sibling plugins' state is untouched. */
export function forgetMeshOwnerSession(sessionID: string, owner: string): void {
  if (!sessionID || !owner) return;
  const state = getMeshState();
  const ledger = state.provenanceBySession.get(sessionID);
  if (ledger) {
    for (const [token, record] of ledger) {
      if (record.owner === owner) ledger.delete(token);
    }
    if (ledger.size === 0) state.provenanceBySession.delete(sessionID);
  }
  const leases = state.leasesBySession.get(sessionID);
  if (leases) {
    for (const [key, lease] of leases) {
      if (lease.owner === owner) leases.delete(key);
    }
    if (leases.size === 0) state.leasesBySession.delete(sessionID);
  }
  clearMeshIntervention(sessionID, owner);
}
