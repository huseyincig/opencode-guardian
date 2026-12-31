import type { Severity } from "./types.js";
export interface GuardianConfigPatch {
    rules?: Record<string, Severity>;
    secretsEnabled?: boolean;
    preflightMode?: "disabled" | "critical" | "strict";
    remediationBudget?: number;
    telemetryLevel?: "violations" | "all" | "off";
    resetDefaults?: boolean;
}
export interface GuardianConfigUpdateResult {
    ok: boolean;
    changed: boolean;
    message: string;
}
/** Merges a validated patch into the global Guardian configuration, preserving unrelated keys. */
export declare function applyGuardianConfigUpdate(globalConfigPath: string, patch: GuardianConfigPatch, validRuleIds: ReadonlySet<string>): GuardianConfigUpdateResult;
