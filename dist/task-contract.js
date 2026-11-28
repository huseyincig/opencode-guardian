import { deniedVerification, extractAdvisoryTaskSignals, isExploratoryPrompt, sanitizeUserInstruction, } from "./locale-intents.js";
import { isTrustedMeshMessage } from "./bridge.js";
export { isExploratoryPrompt } from "./locale-intents.js";
function userText(message, sessionID) {
    if (isTrustedMeshMessage({ ...message, parts: undefined }, sessionID))
        return "";
    return message.parts
        .filter((part) => part.type === "text" &&
        typeof part.text === "string" &&
        part.synthetic !== true &&
        part.ignored !== true &&
        !isTrustedMeshMessage(part, sessionID))
        .map((part) => part.text ?? "")
        .join("\n");
}
export function currentHumanMessage(messages, sessionID) {
    return messages.findLast((message) => message.info.role === "user" &&
        userText(message, sessionID).trim().length > 0);
}
/** Only an exact first-line directive is accepted; examples in code do not count. */
export function parseExplicitTaskDirective(text) {
    const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const prefix = "@guardian-task ";
    if (!firstLine.startsWith(prefix) || firstLine.length > 800)
        return undefined;
    try {
        const value = JSON.parse(firstLine.slice(prefix.length));
        if (!value || typeof value !== "object" || Array.isArray(value))
            return undefined;
        const item = value;
        if (Object.keys(item).some((key) => !["mode", "review", "verify"].includes(key))) {
            return undefined;
        }
        if (item.mode !== "iterative-review" && item.mode !== "one-pass")
            return undefined;
        if (item.review !== "source" && item.review !== "checks")
            return undefined;
        if (!Array.isArray(item.verify) || item.verify.length > 5 ||
            item.verify.some((kind) => !["test", "build", "typecheck", "lint", "audit"].includes(kind))) {
            return undefined;
        }
        return {
            mode: item.mode,
            review: item.review,
            verify: [...new Set(item.verify)],
        };
    }
    catch {
        return undefined;
    }
}
export function extractTaskContract(messages, sessionID) {
    const human = currentHumanMessage(messages, sessionID);
    if (!human)
        return undefined;
    const text = userText(human, sessionID).trim();
    if (!text)
        return undefined;
    // 1. Explicit machine-readable directive takes highest precedence
    const directive = parseExplicitTaskDirective(text);
    const rawBody = directive
        ? text.slice(text.indexOf("\n") < 0 ? text.length : text.indexOf("\n") + 1).trim()
        : text;
    const body = sanitizeUserInstruction(rawBody);
    // 2. Advisory locale / semantic signals (compatibility layer)
    const advisory = extractAdvisoryTaskSignals(body);
    const exploratory = isExploratoryPrompt(body) || advisory.exploratory;
    const negatedLoop = advisory.negatedLoop;
    const iterativeReview = !exploratory &&
        !negatedLoop &&
        (directive
            ? directive.mode === "iterative-review"
            : advisory.iterativeReview);
    const requestedVerifications = exploratory
        ? []
        : directive
            ? directive.verify
            : advisory.requiredVerifications;
    // A natural-language prohibition (including inline backticked commands like
    // "Do NOT run `npm run check`") cannot be overridden by a machine-readable header.
    const allVerificationKinds = ["test", "build", "typecheck", "lint", "audit"];
    const prohibitedVerifications = allVerificationKinds.filter((kind) => deniedVerification(rawBody, kind));
    const requiredVerifications = requestedVerifications.filter((kind) => !prohibitedVerifications.includes(kind));
    const signalLocale = directive ? "structured" : advisory.signalLocale;
    return {
        turnKey: human.info.id ?? "no-human-user",
        explicitAction: Boolean(directive) ||
            ((!exploratory && advisory.explicitAction) || iterativeReview),
        iterativeReview,
        requiresSourceReview: iterativeReview &&
            (directive ? directive.review === "source" : advisory.requiresSourceReview),
        requiredVerifications,
        ...(prohibitedVerifications.length > 0 ? { prohibitedVerifications } : {}),
        requiresExplicitCompletion: iterativeReview || requiredVerifications.length > 0,
        ...(signalLocale ? { signalLocale } : {}),
    };
}
export function taskGuidance(contract) {
    if (!contract.explicitAction && !contract.requiresExplicitCompletion)
        return undefined;
    const instructions = [
        "[OpenCode Guardian task contract]",
        "Treat the latest explicit human instructions as the active task. Do not override them with earlier user decisions or assumptions.",
    ];
    if (contract.iterativeReview) {
        instructions.push("The user explicitly requested repeated review/debugging. After fixing a finding, perform another review pass of the requested scope; do not claim completion after the first fix. Stop when a subsequent full pass finds no new issues, or report a concrete blocker and remaining work. Do not repeat identical failed actions without progress.");
    }
    if (contract.requiresSourceReview) {
        instructions.push("This request calls for another source inspection after changes; a passing test command alone is not evidence of a new source review.");
    }
    if (contract.requiredVerifications.length > 0) {
        instructions.push(`The user explicitly requested verification: ${contract.requiredVerifications.join(", ")}. Run it after the last relevant change, or state clearly what could not be run and why. Do not claim a passing result without tool evidence.`);
    }
    return instructions.join("\n");
}
export function latestMutationSequence(evidence) {
    return evidence.fileMutations
        .filter((record) => record.status !== "failure")
        .reduce((latest, record) => Math.max(latest, record.sequence), -1);
}
export function isSourceReviewEvidence(record) {
    if (record.status !== "success" || record.kind !== "generic")
        return false;
    const output = record.output?.trim();
    if (!output)
        return false;
    const tool = record.toolName.toLowerCase();
    const command = record.command ?? "";
    // Read/view tools commonly use names such as read_file and file.view.
    // Reject obvious error envelopes even when a provider incorrectly reports
    // the outer tool invocation as successful.
    const directRead = /(?:^|[.:_-])(?:read|view)(?:$|[.:_-])/.test(tool);
    if (directRead) {
        return !/^\s*(?:error|failed|failure|exception)\b/i.test(output) &&
            !/^\s*\{\s*"error"\s*:/i.test(output) &&
            !/^\s*(?:ENOENT\b|not found\b|permission denied\b|no such file or directory\b)/i.test(output) &&
            !/^\s*Read directory\b/i.test(output) &&
            !/^\s*Read file\s+.+,\s*0 lines\s*$/i.test(output);
    }
    // Name-only searches, glob/find output and git diff --stat are not
    // evidence of inspecting file contents. Require an actual source snippet.
    const codeMatch = /^(?:(?:[A-Za-z]:)?[^\n:]+:)?\d+:(?!\d+:[ \t]*$)(?:\d+:)?\s*\S/m.test(output);
    const searchTool = /(?:^|[.:_-])(?:grep|search)(?:$|[.:_-])/.test(tool);
    // Recognize executed shell commands, not words inside echo arguments or
    // a pipeline into cat/head that might return only filenames or statistics.
    const shellSearch = /(?:^|(?:&&|\|\||;|\n)\s*)\s*(?:rg|grep)(?=\s|$)/m.test(command);
    if (searchTool || shellSearch)
        return codeMatch;
    const directShellRead = /(?:^|(?:&&|\|\||;|\n)\s*)\s*(?:cat|head|tail)(?=\s|$)/m.test(command) ||
        /(?:^|(?:&&|\|\||;|\n)\s*)\s*sed\s+-n(?=\s|$)/m.test(command) ||
        /(?:^|(?:&&|\|\||;|\n)\s*)\s*git\s+show\s+[^\s;&|]+:[^\s;&|]+(?=\s|$|[;&|])/m.test(command);
    if (directShellRead)
        return true;
    return /(?:^|(?:&&|\|\||;|\n)\s*)\s*git\s+(?:diff|show)(?=\s|$)/m.test(command) &&
        /^[+-](?![+-])\s*\S/m.test(output);
}
function normalizeReviewPath(target) {
    return target.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}
function isAbsoluteReviewPath(norm) {
    return norm.startsWith("/") || /^[a-z]:\//.test(norm);
}
function reviewPathMatchesMutated(reviewPath, mutatedFiles) {
    const normReview = normalizeReviewPath(reviewPath);
    const reviewAbs = isAbsoluteReviewPath(normReview);
    for (const mutated of mutatedFiles) {
        const normMutated = normalizeReviewPath(mutated);
        if (normReview === normMutated)
            return true;
        const mutatedAbs = isAbsoluteReviewPath(normMutated);
        if (reviewAbs !== mutatedAbs) {
            if ((reviewAbs && normReview.endsWith("/" + normMutated)) ||
                (mutatedAbs && normMutated.endsWith("/" + normReview))) {
                return true;
            }
        }
    }
    return false;
}
export function hasPostMutationReview(evidence, sourceReviewRequired = false) {
    const lastMutation = latestMutationSequence(evidence);
    if (lastMutation < 0)
        return false;
    return evidence.records.some((record) => {
        if (record.sequence <= lastMutation || record.status !== "success")
            return false;
        if (!sourceReviewRequired) {
            if (["test", "build", "typecheck", "lint", "audit"].includes(record.kind)) {
                return true;
            }
            if (record.command &&
                /(?:^|(?:&&|\|\||;|\n)\s*)(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:check|verify)(?::[a-z0-9_:-]+)?(?=\s|$)/im.test(record.command)) {
                return true;
            }
        }
        if (!isSourceReviewEvidence(record))
            return false;
        const isDirectFileRead = /(?:^|[.:_-])(?:read|view)(?:$|[.:_-])/.test(record.toolName.toLowerCase());
        if (isDirectFileRead && record.filePath && evidence.mutatedFiles && evidence.mutatedFiles.size > 0) {
            return reviewPathMatchesMutated(record.filePath, evidence.mutatedFiles);
        }
        return true;
    });
}
