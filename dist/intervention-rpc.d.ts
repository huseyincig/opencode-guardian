import type { PluginUpdateStatus } from "./plugin-update.js";
import type { GuardianToastPayload } from "./toast.js";
export declare const GUARDIAN_INTERVENTION_RPC_ID = "opencode-guardian.intervention";
export declare const GUARDIAN_INTERVENTION_RPC_METHOD = "latest";
export declare const GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD = "clear";
export declare const GUARDIAN_STATUS_RPC_METHOD = "status";
export declare const GUARDIAN_RESET_RPC_METHOD = "reset";
export declare const GUARDIAN_SNAPSHOT_RPC_METHOD = "snapshot";
export declare const GUARDIAN_UPDATE_RPC_METHOD = "update";
export declare const GUARDIAN_CONFIGURE_RPC_METHOD = "configure";
export declare const GUARDIAN_INTERVENTION_RPC_DEFINITION: {
    readonly id: "opencode-guardian.intervention";
    readonly methods: {
        readonly latest: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                };
                readonly required: readonly ["sessionID"];
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly active: {
                        readonly type: "boolean";
                    };
                    readonly title: {
                        readonly type: "string";
                    };
                    readonly message: {
                        readonly type: "string";
                    };
                    readonly variant: {
                        readonly type: "string";
                        readonly enum: readonly ["error", "warning", "info"];
                    };
                    readonly duration: {
                        readonly type: "number";
                    };
                };
                readonly required: readonly ["active", "title", "message", "variant", "duration"];
                readonly additionalProperties: false;
            };
        };
        readonly clear: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                };
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly cleared: {
                        readonly type: "boolean";
                    };
                };
                readonly required: readonly ["cleared"];
                readonly additionalProperties: false;
            };
        };
        readonly status: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                };
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                    readonly status: {
                        readonly type: "object";
                    };
                };
                readonly required: readonly ["ok"];
                readonly additionalProperties: false;
            };
        };
        readonly reset: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                };
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                    readonly title: {
                        readonly type: "string";
                    };
                    readonly message: {
                        readonly type: "string";
                    };
                };
                readonly required: readonly ["ok", "title", "message"];
                readonly additionalProperties: false;
            };
        };
        readonly snapshot: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                    readonly refresh: {
                        readonly type: "boolean";
                    };
                };
                readonly required: readonly ["sessionID"];
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                    readonly snapshot: {
                        readonly type: "object";
                    };
                };
                readonly required: readonly ["ok"];
                readonly additionalProperties: false;
            };
        };
        readonly update: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly confirm: {
                        readonly type: "boolean";
                    };
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                };
                readonly required: readonly ["confirm"];
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                    readonly status: {
                        readonly type: "string";
                        readonly enum: readonly ["updated", "up_to_date", "pinned", "unsupported", "in_progress", "failed"];
                    };
                    readonly current: {
                        readonly type: "string";
                    };
                    readonly latest: {
                        readonly type: "string";
                    };
                    readonly restartRequired: {
                        readonly type: "boolean";
                    };
                    readonly command: {
                        readonly type: "string";
                    };
                    readonly message: {
                        readonly type: "string";
                    };
                };
                readonly required: readonly ["ok", "status", "message"];
                readonly additionalProperties: false;
            };
        };
        readonly configure: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly directory: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 4096;
                    };
                    readonly rules: {
                        readonly type: "object";
                        readonly additionalProperties: {
                            readonly type: "string";
                            readonly enum: readonly ["error", "warn", "off"];
                        };
                    };
                    readonly secretsEnabled: {
                        readonly type: "boolean";
                    };
                    readonly preflightMode: {
                        readonly type: "string";
                        readonly enum: readonly ["disabled", "critical", "strict"];
                    };
                    readonly remediationBudget: {
                        readonly type: "integer";
                        readonly minimum: 0;
                        readonly maximum: 5;
                    };
                    readonly telemetryLevel: {
                        readonly type: "string";
                        readonly enum: readonly ["violations", "all", "off"];
                    };
                    readonly resetDefaults: {
                        readonly type: "boolean";
                    };
                };
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                    readonly restartRequired: {
                        readonly type: "boolean";
                    };
                    readonly message: {
                        readonly type: "string";
                    };
                    readonly overridden: {
                        readonly type: "array";
                        readonly items: {
                            readonly type: "string";
                        };
                    };
                    readonly snapshot: {
                        readonly type: "object";
                    };
                };
                readonly required: readonly ["ok", "restartRequired", "message"];
                readonly additionalProperties: false;
            };
        };
    };
    readonly events: {};
};
export interface GuardianInterventionSnapshot extends GuardianToastPayload {
    active: boolean;
}
export interface GuardianGuiSnapshot {
    version: string;
    now: number;
    sessionID: string;
    configValid: boolean;
    enabled: boolean;
    protectionMode: "disabled" | "standard" | "critical" | "strict";
    preflightMode: "disabled" | "critical" | "strict";
    preflightState: "active" | "inactive" | "unknown";
    secretsEnabled: boolean;
    telemetryLevel: "violations" | "all" | "off";
    remediationBudget: number;
    allowProjectOverrides: boolean;
    hasCustomConfig: boolean;
    hooksRegistered: {
        preflight: boolean;
        secrets: boolean;
    };
    restartRequired: boolean;
    intervention: GuardianInterventionSnapshot;
    stats: {
        inspected: number;
        blocked: number;
        redacted: number;
        warnings: number;
        remediations: number;
        verified: number;
        failed: number;
        unverified: number;
        errors: number;
        streamStops: number;
        streamVerified: number;
        streamIneffective: number;
        lastKind: string | null;
        lastAt: string | null;
        truncated: boolean;
    };
    rules: Array<{
        id: string;
        severity: "error" | "warn" | "off";
        defaultSeverity: "error" | "warn" | "off";
        isOverride: boolean;
        recentHits: number;
    }>;
    recentActivity: Array<{
        at: string;
        kind: string;
        tool?: string;
        rules?: string[];
    }>;
    mesh: {
        protocol: "hi-mesh";
        wireMajor: number;
        revision: string;
        peerCount: number;
        peers: string[];
        blockingLease: string | null;
    };
    pluginUpdate?: PluginUpdateStatus;
}
export declare function inactiveGuardianIntervention(): GuardianInterventionSnapshot;
export declare function activeGuardianIntervention(payload: GuardianToastPayload): GuardianInterventionSnapshot;
export declare function parseGuardianInterventionSnapshot(value: unknown): GuardianInterventionSnapshot | undefined;
export declare function readGuardianInterventionSessionID(input: unknown): string | undefined;
export declare function readGuardianInterventionDirectory(input: unknown): string | undefined;
