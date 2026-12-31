export { extractToolAction } from "./tool-input.js";
import type { PreflightMode } from "./types.js";
import type { SanitizerOptions } from "./secrets/types.js";
export type PreflightFinding = "destructive-command" | "opaque-shell-execution" | "uninspectable-shell-input" | "hardcoded-secret-in-file-write" | "truncation-placeholder-in-file-write" | "uninspectable-file-input" | "high-risk-environment-dump" | "lazy-commit-message" | "hallucinated-or-malformed-package";
export declare function isShellExecutionTool(tool: string, additionalTools?: readonly string[], input?: unknown): boolean;
export declare function isFileMutationTool(tool: string, input?: unknown): boolean;
/** A process launcher requires inspection of both the executable and argv. */
export declare function isProcessStartTool(tool: string, input?: unknown): boolean;
export declare function evaluateFileMutationPreflight(tool: string, input: unknown, mode?: PreflightMode, secretOptions?: SanitizerOptions): PreflightFinding | undefined;
export declare function extractGitCommitMessage(command: string): string | undefined;
export declare function isLazyCommitMessage(command: string): boolean;
export declare function isHallucinatedOrMalformedPackageInstall(command: string): boolean;
export declare function evaluatePreflight(tool: string, input: unknown, additionalTools?: readonly string[], mode?: PreflightMode, secretOptions?: SanitizerOptions): PreflightFinding | undefined;
export declare class GuardianPreflightError extends Error {
    readonly reason: PreflightFinding;
    constructor(reason: PreflightFinding);
}
/**
 * Opt-in strict guard: reject recognized risks before a host executes a tool.
 * This does not parse arbitrary shell syntax or replace OS/host permissions.
 */
export declare function enforcePreflight(tool: string, input: unknown, additionalTools?: readonly string[], mode?: PreflightMode, secretOptions?: SanitizerOptions): void;
