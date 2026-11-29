import type { SessionMessage, TurnInspectionContext } from "./types.js";
/** Human text only; generated reminders, mesh messages, and tool output cannot grant authority. */
export declare function humanInstructionText(message: SessionMessage | undefined, sessionID?: string): string;
export declare function latestHumanInstruction(context: TurnInspectionContext): string;
/** Strip examples/comments while preserving literal inline command targets. */
export declare function authorizationText(text: string): string;
/**
 * Whole-instruction research-only detector.
 * A coding task that includes scoped guardrails ("No changes outside declared scope",
 * "Do NOT edit docs/") is scoped-write, never research-only.
 */
export declare function hasResearchOnlyConstraint(instruction: string): boolean;
