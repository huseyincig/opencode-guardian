/** Prompt-claim key prefix for a session (`<len>:<sid>::`). */
export declare function promptClaimPrefix(sessionID: string): string;
export declare function promptClaimKey(sessionID: string, turnKey: string): string;
export declare function remoteLeaseKey(dir: string, sessionID: string, owner: string): string;
/** Parses the directory and session segments of a remote lease key; undefined if malformed. */
export declare function parseRemoteLeaseKey(key: string): {
    dir: string;
    sessionID: string;
} | undefined;
/**
 * Forgets all mesh state for a session. With an explicit `directory`, remote leases, interventions and
 * peer callbacks are limited to that directory (an invalid directory is a no-op, never widened);
 * omitted `directory` keeps the legacy global behavior.
 */
export declare function forgetMeshSession(sessionID: string, directory?: string): void;
