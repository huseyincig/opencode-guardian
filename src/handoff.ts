/**
 * OpenCode Coordination Handoff Protocol (v1)
 * Enables decoupled, autonomous collaboration between OpenCode Guardian and Smart Questions.
 */
import { createHash } from "node:crypto";
import type { RuleResult } from "./types.js";
import {
  COORDINATION_SYMBOL,
  formatMeshHandoff,
  parseMeshHandoff,
  registerMeshPeer,
  type HandoffAutoSelect,
  type HandoffKind,
  type OpenCodeHandoff,
} from "./bridge.js";

export { COORDINATION_SYMBOL, OPENCODE_HANDOFF_HEADER } from "./bridge.js";
export type { HandoffAutoSelect, HandoffKind, OpenCodeHandoff } from "./bridge.js";

export interface OpenCodeCoordinationRegistry {
  guardian?: {
    version: number;
    supportsHandoff: boolean;
  };
  smartQuestions?: {
    version: number;
    mainAgentOnly?: boolean;
    supportsAutoSelect?: boolean;
  };
}

/**
 * Format an OpenCode handoff descriptor to the versioned text protocol block.
 */
export function formatOpenCodeHandoff(
  handoff: Omit<OpenCodeHandoff, "version" | "source">
): string {
  return formatMeshHandoff({ ...handoff, source: "guardian" });
}

/**
 * Parse an OpenCode handoff block from remediation or message text.
 */
export function parseOpenCodeHandoff(text: string): OpenCodeHandoff | null {
  return parseMeshHandoff(text);
}

/**
 * Analyze blocking rule results and produce an appropriate question handoff if user input/choice is required.
 * Relies strictly on rules explicitly requesting handoff through `result.handoff`.
 */
export function createHandoffForBlockingResults(
  results: readonly RuleResult[],
  sessionID: string,
  turnKey: string,
  sequence = 1
): OpenCodeHandoff | null {
  const blockingResults = results.filter((r) => r.decision === "block");
  if (blockingResults.length === 0) return null;

  const ruleIds = blockingResults.map((r) => r.ruleId);
  const handoffRequests = blockingResults
    .map((r) => r.handoff)
    .filter((h): h is NonNullable<typeof h> => Boolean(h && h.required));

  let kind: HandoffKind | null = null;
  let autoSelect: HandoffAutoSelect = "allowed";

  if (handoffRequests.length > 0) {
    if (handoffRequests.some((h) => h.kind === "approval" || h.autoSelect === "forbidden")) {
      kind = "approval";
      autoSelect = "forbidden";
    } else if (handoffRequests.some((h) => h.kind === "choice")) {
      kind = "choice";
      autoSelect = "allowed";
    } else if (handoffRequests.some((h) => h.kind === "clarification")) {
      kind = "clarification";
      autoSelect = "allowed";
    }
  }

  if (!kind) return null;

  const handoffHash = createHash("sha256")
    .update(`${sessionID}:${turnKey}:${sequence}:${ruleIds.join(",")}`)
    .digest("hex")
    .slice(0, 10);
  const handoffId = `gq_${handoffHash}`;

  return {
    version: "v1",
    source: "guardian",
    action: "question_required",
    kind,
    autoSelect,
    handoffId,
  };
}

/**
 * Register Guardian capability in the global OpenCode coordination registry.
 * Returns an idempotent cleanup that restores the prior registration after the
 * last Guardian instance unloads.
 */
export function registerGuardianCapability(directory?: string): () => void {
  return registerMeshPeer({
    id: "opencode-guardian",
    directory,
    capabilities: ["policy.gate", "context.prune"],
  });
}

/**
 * Check if Smart Questions is registered in the in-process capability registry.
 */
export function getSmartQuestionsCapability():
  | OpenCodeCoordinationRegistry["smartQuestions"]
  | undefined {
  const globalObj = globalThis as unknown as {
    [COORDINATION_SYMBOL]?: OpenCodeCoordinationRegistry;
  };
  return globalObj[COORDINATION_SYMBOL]?.smartQuestions;
}
