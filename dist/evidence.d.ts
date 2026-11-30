import type { EvidenceKind, EvidenceRecord, MessagePart, SessionMessage, TurnEvidence } from "./types.js";
import { type EditIntegrityEvidence } from "./edit-integrity.js";
export { isOpaqueShellExecution } from "./shell-risk.js";
export declare function normalizeErrorFingerprint(errorText: string): string;
export declare function isVerificationFailureMask(command: string, depth?: number): boolean;
export declare function gitCleanInvocation(command: string): string | undefined;
/**
 * Detect literal destructive shell actions, including common shell rewrites.
 * Post-execution classification cannot serve as a pre-execution safety gate.
 */
export declare function isDestructiveCommand(command: string, depth?: number): boolean;
/** Recognize actual literal rm invocations, not quoted examples or help output.
 * Separate from recursive-force classification to preserve existing evidence kinds. */
export declare function isSimpleFileRemoval(command: string, depth?: number): boolean;
/**
 * True ONLY for non-recursive `rm` of concrete relative file paths strictly inside `.tmp/`
 * (no sudo, no -r/-R/--recursive, no globs, no `..`, no substitutions/redirections).
 */
export declare function isSafeEphemeralScratchRemoval(command: string): boolean;
/**
 * True for concrete `rm` / `rm -rf` cleanup of named ephemeral scratch paths strictly inside
 * `.tmp/<subpath>` or `/tmp/opencode/<subpath>` (no sudo, no globs, no quotes/backslashes/whitespace,
 * no `..`, no bare `.tmp/` or `/tmp/opencode/`).
 * Optionally resolves simple literal variable references (e.g. `S=.tmp/hi-scratch/aud; rm -rf $S`)
 * captured from earlier unconditional stages of the same command.
 */
export declare function isSafeScratchCleanupCommand(command: string, localVars?: ReadonlyMap<string, string>): boolean;
export declare function splitTopLevelShellSegments(command: string): Array<{
    text: string;
    followedBy?: string;
}>;
export declare function extractMutatedFilePaths(part: MessagePart): string[];
export declare function extractMutatedFilePath(part: MessagePart): string | undefined;
export declare function calculateProductFingerprint(directory?: string, files?: Iterable<string>): string;
/** Captured by a real tool-after event, not reconstructed from message history. */
export interface VerificationSnapshot {
    fingerprint?: string | undefined;
    files: string[];
    editIntegrity?: EditIntegrityEvidence;
    incomplete?: boolean | undefined;
}
/**
 * Shared snapshot freshness check used by remediation verification
 * and unverified-claims so disk tampering after verification is detected uniformly.
 */
export declare function isVerificationSnapshotCurrent(record: EvidenceRecord | undefined, evidence: TurnEvidence | undefined, directory?: string): boolean;
/** Live tool-after observations; never invent a historical disk snapshot at idle. */
export declare class VerificationSnapshotStore {
    private readonly sessions;
    private static readonly MAX_SESSIONS;
    private static readonly MAX_PATHS;
    private getOrCreateSession;
    observeBefore(sessionID: string, callID: string, tool: string, input: Record<string, unknown>, directory: string): void;
    observe(sessionID: string, callID: string, tool: string, input: Record<string, unknown>, output: unknown, metadata: Record<string, unknown>, directory: string, status?: string): void;
    beginTurn(sessionID: string): void;
    snapshots(sessionID: string): ReadonlyMap<string, VerificationSnapshot>;
    forget(sessionID: string): void;
    clear(): void;
}
export declare function collectTurnEvidence(currentTurn: SessionMessage[], directory?: string, snapshots?: ReadonlyMap<string, VerificationSnapshot>): TurnEvidence;
export declare function latestEvidence(evidence: TurnEvidence | undefined, kind: EvidenceKind): EvidenceRecord | undefined;
export declare function hasSuccessfulEvidence(evidence: TurnEvidence | undefined, kind: EvidenceKind): boolean;
export declare function hasSuccessfulVerification(evidence: TurnEvidence | undefined): boolean;
