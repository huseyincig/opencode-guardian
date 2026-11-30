import type { SessionMessage, TurnEvidence } from "./types.js";
import {
  deniedVerification,
  extractAdvisoryTaskSignals,
  isExploratoryPrompt,
  sanitizeUserInstruction,
} from "./locale-intents.js";
import { isTrustedMeshMessage } from "./bridge.js";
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

function userText(message: SessionMessage, sessionID?: string): string {
  if (isTrustedMeshMessage({ ...message, parts: undefined }, sessionID)) return "";
  return message.parts
    .filter(
      (part) =>
        part.type === "text" &&
        typeof part.text === "string" &&
        part.synthetic !== true &&
        part.ignored !== true &&
        !isTrustedMeshMessage(part, sessionID)
    )
    .map((part) => part.text ?? "")
    .join("\n");
}

export function currentHumanMessage(
  messages: readonly SessionMessage[],
  sessionID?: string
): SessionMessage | undefined {
  return messages.findLast(
    (message) =>
      message.info.role === "user" &&
      userText(message, sessionID).trim().length > 0
  );
}

export function extractTaskContract(
  messages: readonly SessionMessage[],
  sessionID?: string
): TaskContract | undefined {
  const human = currentHumanMessage(messages, sessionID);
  if (!human) return undefined;
  const rawBody = userText(human, sessionID).trim();
  if (!rawBody) return undefined;

  const body = sanitizeUserInstruction(rawBody);
  const advisory = extractAdvisoryTaskSignals(body);
  const exploratory = isExploratoryPrompt(body) || advisory.exploratory;

  const requestedVerifications = exploratory ? [] : advisory.requiredVerifications;

  // A natural-language prohibition (including inline backticked commands like
  // "Do NOT run `npm run check`") takes precedence over requested checks.
  const allVerificationKinds = ["test", "build", "typecheck", "lint", "audit"] as const;
  const prohibitedVerifications = allVerificationKinds.filter((kind) =>
    deniedVerification(rawBody, kind)
  );
  const requiredVerifications = requestedVerifications.filter((kind) =>
    !prohibitedVerifications.includes(kind)
  );

  const signalLocale = advisory.signalLocale;

  return {
    turnKey: human.info.id ?? "no-human-user",
    explicitAction: !exploratory && advisory.explicitAction,
    requiredVerifications,
    ...(prohibitedVerifications.length > 0 ? { prohibitedVerifications } : {}),
    ...(signalLocale ? { signalLocale } : {}),
  };
}

export function latestMutationSequence(evidence: TurnEvidence): number {
  return evidence.fileMutations
    .filter((record) => record.status !== "failure")
    .reduce((latest, record) => Math.max(latest, record.sequence), -1);
}
