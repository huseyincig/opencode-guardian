import type { SessionMessage, TurnEvidence } from "./types.js";
export { isExploratoryPrompt } from "./locale-intents.js";
/** Explicit user verification requirements & prohibitions extracted from the latest human turn. */
export interface TaskContract {
    turnKey: string;
    explicitAction: boolean;
    requiredVerifications: Array<"test" | "build" | "typecheck" | "lint" | "audit">;
    prohibitedVerifications?: Array<"test" | "build" | "typecheck" | "lint" | "audit">;
    /** Optional locale of explicit multilingual signals. Not a universal language detector. */
    signalLocale?: string;
}
export declare function currentHumanMessage(messages: readonly SessionMessage[], sessionID?: string): SessionMessage | undefined;
export declare function extractTaskContract(messages: readonly SessionMessage[], sessionID?: string): TaskContract | undefined;
export declare function latestMutationSequence(evidence: TurnEvidence): number;
