import type { GuardRule } from "../types.js";
import type { SanitizerOptions } from "../secrets/types.js";
export declare const SECRET_PATTERNS: {
    regex: RegExp;
    name: string;
}[];
export declare function extractFilePathFromPatch(patch: unknown): string | undefined;
export declare function extractAddedLines(text: unknown): string;
export declare function maskSecret(secret: string): string;
export declare function isExplicitTemplateValue(secretValue: string, capturedPassword?: string): boolean;
/** Documented, local-only example credentials are not real deployment secrets.
 * Never exempt token-shaped strings or remote service credentials by filename. */
export declare function isDocumentedLocalPasswordSample(filePath: string | undefined, value: string, password: string | undefined): boolean;
/**
 * Obvious synthetic placeholder credentials inside explicit unit/integration test files or Markdown docs:
 * either (a) an explicit synthetic word (SECRET/FAKE/DUMMY/MOCK/...) plus sequential/repeated filler,
 * OR (b) an obviously degenerate zero-entropy filler payload (e.g., `"A".repeat(40)`, `1234567890...`).
 * Never exempts realistic/high-entropy keys, traversal paths (`..`), or other files.
 */
export declare function isSyntheticTestFixtureToken(filePath: string | undefined, value: string): boolean;
export interface DetectedSecret {
    name: string;
    secretValue: string;
    masked: string;
}
export declare function findAllSecretsInCode(code: string, filePath?: string, alreadySeen?: Set<string>, secretOptions?: SanitizerOptions): DetectedSecret[];
export declare function findSecretInCode(code: string, filePath?: string, secretOptions?: SanitizerOptions): DetectedSecret | undefined;
export declare const noSecretsRule: GuardRule;
