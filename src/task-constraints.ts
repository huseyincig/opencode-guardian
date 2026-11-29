import type { SessionMessage, TurnInspectionContext } from "./types.js";
import { isTrustedMeshMessage } from "./bridge.js";
import { currentHumanMessage } from "./task-contract.js";
import { sanitizeUserInstruction } from "./locale-intents.js";

/** Human text only; generated reminders, mesh messages, and tool output cannot grant authority. */
export function humanInstructionText(
  message: SessionMessage | undefined,
  sessionID?: string
): string {
  return message?.parts
    .filter((part) => part.type === "text" && typeof part.text === "string" &&
      part.synthetic !== true && part.ignored !== true &&
      !isTrustedMeshMessage(part, sessionID))
    .map((part) => part.text ?? "").join("\n").slice(0, 64_000) ?? "";
}

export function latestHumanInstruction(context: TurnInspectionContext): string {
  return humanInstructionText(
    currentHumanMessage(context.currentTurn, context.sessionID),
    context.sessionID
  );
}

/** Strip examples/comments while preserving literal inline command targets. */
export function authorizationText(text: string): string {
  return text.slice(0, 64_000)
    .replace(/<lazy_bound_skill\b[\s\S]*?<\/lazy_bound_skill>/gi, " ")
    .replace(/<lazy_skill_suggestions\b[\s\S]*?<\/lazy_skill_suggestions>/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*(?:>|#|\/\/)[^\n]*$/gm, " ")
    .replace(/(?:^|[ \t])(?:#|\/\/)[^\n]*$/gm, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/(?:"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’)/g, " ")
    .replace(/(^|[\s(])'[^'\n]+'(?=$|[\s).,;!?])/gm, "$1 ")
    .replace(/`([^`\n]+)`/g, "$1");
}

/** Strip clauses that negate implementation/editing so positive write detection only sees real write imperatives. */
const NEGATED_WRITE_CLAUSE =
  /\b(?:do\s+not|don't|dont|never|must\s+not|mustn't|should\s+not|shouldn't|without|no)\s+(?:(?:implement|fix|edit|modify|change|write|create|add|refactor|update|touch|patch)\w*\b[^.!?\n;]*)/giu;

const POSITIVE_WRITE_IMPERATIVE =
  /(?:\b(?:implement|create|add|edit|modify|refactor|rewrite|patch|wire\s+in|build\s+and\s+wire|red\s*(?:->|→)\s*green)\b|\bfix\s+(?:the|all|both|\d+|this|these|residual|every|bug|issue|defect|error|test|failure)\b|\bnew\s+[`"]?[a-z0-9_./-]+\.[a-z0-9]+[`"]?|(?<!\p{L})(?:oluştur|düzenle|değiştir|uygula|düzelt|ekle|yaz)(?!\p{L}))/iu;

const SCOPED_RESTRICTION_FOLLOW =
  "\\s+(?:outside|beyond|except|other\\s+than|elsewhere|anywhere\\s+else|to|in|for|under|inside|within|from|at|on|are|were|have|has|had|been|made|needed|necessary|required|detected|found|broke|break|affect)\\b";

const RESEARCH_ONLY_CLAUSE = new RegExp(
  `\\b(?:(?:research|analysis|analy[sz]e|inspect|investigate)\\s+only|only\\s+(?:research|analy[sz]e|inspect|investigate)|(?<!\\b(?:shows?|showing|found|finds?|had|has|have|with|seeing|sees?|reports?|reporting|made)\\s+)no\\s+(?:edits|changes)(?!${SCOPED_RESTRICTION_FOLLOW})|(?:do\\s+not|don't|never)\\s+(?:edit|modify|change)\\s+(?:(?:any|the)\\s+)?files(?!\\s+(?:in|under|inside|within|from|at|outside|beyond|except|other\\s+than)\\b)|(?:do\\s+not|don't|never)\\s+make\\s+changes\\s+to\\s+(?:(?:any|the)\\s+)?files(?!\\s+(?:in|under|inside|within|from|at|outside|beyond|except|other\\s+than)\\b)|(?:do\\s+not|don't|never)\\s+(?:implement|fix|edit|modify|change)(?:\\s+(?:or|and)\\s+(?:implement|fix|edit|modify|change))*\\s+(?:anything|code|files)\\b)\\b`,
  "i"
);

/**
 * Whole-instruction research-only detector.
 * A coding task that includes scoped guardrails ("No changes outside declared scope",
 * "Do NOT edit docs/") is scoped-write, never research-only.
 */
export function hasResearchOnlyConstraint(instruction: string): boolean {
  const sanitized = sanitizeUserInstruction(instruction.slice(0, 64_000)
    .replace(/(^|[\s(])'[^'\n]+'(?=$|[\s).,;!?])/gm, "$1 "))
    .replace(/^\s*(?:#|\/\/)[^\n]*$/gm, " ");
  const text = sanitized.toLocaleLowerCase("en-US");
  const clauses = text.split(/[.!?;\n]+/);

  const hasReadOnlyClause = clauses.some((clause) => {
    if (/\b(?:do\s+not|don't|never)\s+(?:limit|restrict)\b/.test(clause) ||
        /(?:sınırlı\s+kalma|sınırlama)/u.test(clause)) return false;
    return RESEARCH_ONLY_CLAUSE.test(clause) ||
      /(?:^|\s)(?:sadece|yalnızca)\s+(?:araştır(?:ma\s+yap)?|incele(?:me\s+yap)?|analiz\s+et)(?:\s|$)/u.test(clause) ||
      /(?:dosyaları|dosyalarda|dosya|kod\s+değişikliği)\s+(?:değiştirme|düzenleme|değişiklik\s+yapma|yapma)(?:\s|$)/u.test(clause);
  });
  if (!hasReadOnlyClause) return false;

  // Whole-instruction consistency check: if the same instruction contains explicit
  // un-negated file-mutation / coding imperatives (e.g. "1. New src/foo.ts", "RED->GREEN",
  // "fix the 4 findings"), it is a scoped-write task rather than research-only.
  const positiveText = sanitized.replace(NEGATED_WRITE_CLAUSE, " ");
  const hasExplicitExplicitResearchBanner =
    /\b(?:research|analysis|analy[sz]e|inspect|investigate)\s+only\b|\bonly\s+(?:research|analy[sz]e|inspect|investigate)\b|(?:^|\s)(?:sadece|yalnızca)\s+(?:araştır(?:ma\s+yap)?|incele(?:me\s+yap)?|analiz\s+et)(?:\s|$)/iu.test(
      positiveText
    );
  if (!hasExplicitExplicitResearchBanner && POSITIVE_WRITE_IMPERATIVE.test(positiveText)) {
    return false;
  }
  return true;
}
