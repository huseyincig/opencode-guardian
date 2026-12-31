import { sanitizeProseForInspection } from "../prose.js";
import { extractLikelyShellMutation, extractStructuredEditTexts, extractToolCommand, splitFilePatches, } from "../tool-input.js";
import { extractGitCommitMessage } from "../preflight.js";
import { extractFilePathFromPatch } from "./no-secrets.js";
import { isAuthorizedStubOrPlaceholder, isCodePlaceholderRequested, isPlaceholderProhibited, } from "../locale-intents.js";
import { currentHumanMessage } from "../task-contract.js";
export const DEFAULT_HEDGING_PATTERNS = [
    // Deferred work
    "for now",
    "revisit later",
    "revisit this",
    "come back to this",
    "should be replaced",
    "should be updated",
    "should be revisited",
    "will need to be",
    // Quality shortcuts
    "good enough",
    "acceptable solution",
    "simple enough",
    "simple approach",
    "basic implementation",
    "simplified version",
    "quick and dirty",
    "not ideal",
    // Version hedging
    "first version",
    "initial version",
    // Placeholder/mock
    "placeholder",
    "hardcoded",
    "hard-coded",
    "workaround",
    "temporary fix",
    "temporary solution",
    "temporary",
];
const HIGH_CONFIDENCE_HEDGING_PATTERNS = new Set([
    "for now",
    "revisit later",
    "revisit this",
    "come back to this",
    "should be replaced",
    "should be updated",
    "should be revisited",
    "will need to be",
    "good enough",
    "quick and dirty",
    "temporary fix",
    "temporary solution",
]);
/** Turkish deferrals need a shortcut object or a promised later fix; "şimdilik" alone is ordinary scoping. */
const TURKISH_SHORTCUTS = [
    {
        pattern: "geçici çözüm",
        regex: /(?<!\p{L})geçici\s+(?:bir\s+)?(?:çözüm|düzeltme|yama|çare)(?:\s+olarak)?[^.!?\n]{0,40}?(?<!\p{L})(?:ekledim|uyguladım|yaptım|koydum|bıraktım|kullandım|yazdım)(?!\p{L})/iu,
    },
    {
        pattern: "şimdilik",
        regex: /(?<!\p{L})şimdilik(?!\p{L})[^.!?\n]{0,60}?(?<!\p{L})(?:geçici|idare\s+eder|sabit\s+kodla\p{L}*)(?!\p{L})/iu,
    },
    {
        pattern: "sonra düzeltiriz",
        regex: /(?<!\p{L})sonra(?:dan)?\s+(?:düzelt(?:irim|iriz|ilecek|ilir|eceğim|eceğiz)|hallede(?:rim|riz|ceğim|ceğiz)|tamamla(?:rım|rız|yacağım|yacağız))(?!\p{L})/iu,
    },
];
export const DEFAULT_CODE_MARKERS = ["TODO", "FIXME", "HACK", "XXX"];
export const DEFAULT_CODE_MARKER_REGEXES = DEFAULT_CODE_MARKERS.map((marker) => ({
    marker,
    // Marker words are only meaningful as comments. Do not flag identifiers,
    // string literals, fixture data, or documentation examples.
    regex: new RegExp(`(?:\\/\\/|#|\\/\\*+|\\*|<!--|--)\\s*${marker}\\b`),
}));
export const DEFAULT_EXCEPTIONS = [
    "temporarydirectory",
    "tempdirectory",
    "tempdir",
    "tmpdir",
];
function extractAddedPatchLines(patch) {
    if (typeof patch !== "string")
        return "";
    return patch
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .map((line) => line.slice(1))
        .join("\n");
}
function extractSnippet(text, matchIndex, matchLen) {
    const maxPerSide = 80;
    const start = Math.max(0, matchIndex - maxPerSide);
    const end = Math.min(text.length, matchIndex + matchLen + maxPerSide);
    let snippet = text.slice(start, end).replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
    if (start > 0)
        snippet = `…${snippet}`;
    if (end < text.length)
        snippet = `${snippet}…`;
    return snippet;
}
function hasLexicalBoundaries(text, start, length) {
    const word = /[\p{L}\p{N}_]/u;
    const before = start > 0 ? text[start - 1] : "";
    const after = start + length < text.length ? text[start + length] : "";
    return (!before || !word.test(before)) && (!after || !word.test(after));
}
function extractCodeComments(code, filePath) {
    const comments = [];
    const isJsTs = /\.[cm]?[jt]sx?$/i.test(filePath ?? "");
    const isRust = /\.rs$/i.test(filePath ?? "");
    const isHashCommentLang = /\.(?:py[wi]?|rb|sh|bash|zsh|ya?ml|toml|pl|r|conf|ini|env)$/i.test(filePath ?? "");
    let i = 0;
    const readUntil = (endToken) => {
        const start = i;
        const end = code.indexOf(endToken, i);
        i = end === -1 ? code.length : end + endToken.length;
        return code.slice(start, i);
    };
    while (i < code.length) {
        const ch = code[i];
        // Skip JS/TS regex literals so `/'/` or `/https?:\/\//` do not confuse quote/comment scanning.
        if (isJsTs &&
            ch === "/" &&
            code[i + 1] !== "/" &&
            code[i + 1] !== "*" &&
            /(?:^|[=(:,!&|?;{[\n]|\breturn|\bcase|\bthrow)\s*$/.test(code.slice(Math.max(0, i - 30), i))) {
            i++;
            let inClass = false;
            while (i < code.length && code[i] !== "\n") {
                if (code[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (code[i] === "[")
                    inClass = true;
                else if (code[i] === "]")
                    inClass = false;
                else if (code[i] === "/" && !inClass) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        if (ch === "'" && isRust && /^'[A-Za-z_][A-Za-z0-9_]*(?!')/.test(code.slice(i))) {
            i++;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            const quote = ch;
            if (isJsTs && quote === "`") {
                const skipTemplate = (nesting = 0) => {
                    i++;
                    while (i < code.length) {
                        if (code[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (code[i] === "`") {
                            i++;
                            return;
                        }
                        if (code[i] === "$" && code[i + 1] === "{") {
                            i += 2;
                            let depth = 1;
                            while (i < code.length && depth > 0) {
                                const inner = code[i];
                                if (inner === "{") {
                                    depth++;
                                    i++;
                                }
                                else if (inner === "}") {
                                    depth--;
                                    i++;
                                }
                                else if (inner === "'" || inner === '"') {
                                    const iq = inner;
                                    i++;
                                    while (i < code.length) {
                                        if (code[i] === "\\") {
                                            i += 2;
                                            continue;
                                        }
                                        if (code[i] === iq) {
                                            i++;
                                            break;
                                        }
                                        i++;
                                    }
                                }
                                else if (inner === "/" && code[i + 1] === "/") {
                                    const cStart = i;
                                    i += 2;
                                    while (i < code.length && code[i] !== "\n")
                                        i++;
                                    comments.push(code.slice(cStart, i));
                                }
                                else if (inner === "/" && code[i + 1] === "*") {
                                    const cStart = i;
                                    i += 2;
                                    while (i < code.length && !(code[i] === "*" && code[i + 1] === "/"))
                                        i++;
                                    if (i < code.length)
                                        i += 2;
                                    comments.push(code.slice(cStart, Math.min(i, code.length)));
                                }
                                else if (inner === "/" &&
                                    code[i + 1] !== "/" &&
                                    code[i + 1] !== "*" &&
                                    /(?:^|[=(:,!&|?;{[\n]|\breturn|\bcase|\bthrow)\s*$/.test(code.slice(Math.max(0, i - 30), i))) {
                                    i++;
                                    let inClass = false;
                                    while (i < code.length && code[i] !== "\n") {
                                        if (code[i] === "\\") {
                                            i += 2;
                                            continue;
                                        }
                                        if (code[i] === "[")
                                            inClass = true;
                                        else if (code[i] === "]")
                                            inClass = false;
                                        else if (code[i] === "/" && !inClass) {
                                            i++;
                                            break;
                                        }
                                        i++;
                                    }
                                }
                                else if (inner === "`" && nesting < 16) {
                                    skipTemplate(nesting + 1);
                                }
                                else {
                                    i++;
                                }
                            }
                            continue;
                        }
                        i++;
                    }
                };
                skipTemplate();
                continue;
            }
            const triple = quote !== "`" && code[i + 1] === quote && code[i + 2] === quote;
            i += triple ? 3 : 1;
            while (i < code.length) {
                if (code[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (triple &&
                    code[i] === quote &&
                    code[i + 1] === quote &&
                    code[i + 2] === quote) {
                    i += 3;
                    break;
                }
                if (!triple && code[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        if (code.startsWith("<!--", i)) {
            i += 4;
            comments.push(`<!--${readUntil("-->")}`);
            continue;
        }
        if (!isHashCommentLang && code.startsWith("/*", i)) {
            i += 2;
            comments.push(`/*${readUntil("*/")}`);
            continue;
        }
        if ((!isHashCommentLang && code.startsWith("//", i)) ||
            (ch === "#" &&
                !(isJsTs && /^#[A-Za-z_$][\w$]*/.test(code.slice(i))) &&
                !(isRust && (code[i + 1] === "[" || (code[i + 1] === "!" && code[i + 2] === "["))))) {
            const start = i;
            const end = code.indexOf("\n", i);
            i = end === -1 ? code.length : end;
            comments.push(code.slice(start, i));
            continue;
        }
        const isCStyleDecrementLang = isJsTs || /\.(?:c|cc|cpp|cxx|h|hpp|java|kt|cs|go|rs|swift|php)$/i.test(filePath ?? "");
        if (!isCStyleDecrementLang &&
            code.startsWith("--", i) &&
            (i === 0 || /\s/.test(code[i - 1] ?? ""))) {
            const start = i;
            const end = code.indexOf("\n", i);
            i = end === -1 ? code.length : end;
            comments.push(code.slice(start, i));
            continue;
        }
        i++;
    }
    return comments.join("\n");
}
/**
 * Checks if match at [pos, pos + len) is enclosed within any known exception substring.
 */
function isWithinException(text, pos, len, exceptions) {
    const lowerText = text.toLowerCase();
    for (const exc of exceptions) {
        if (!exc)
            continue;
        let fromIdx = 0;
        while (true) {
            const excIdx = lowerText.indexOf(exc, fromIdx);
            if (excIdx === -1)
                break;
            const excEnd = excIdx + exc.length;
            if (excIdx <= pos && pos + len <= excEnd) {
                return true;
            }
            fromIdx = excIdx + 1;
        }
    }
    return false;
}
export function explicitlyAuthorizedStubOrPlaceholder(text) {
    return isAuthorizedStubOrPlaceholder(text);
}
function extractUserInstruction(context) {
    const messages = context.messages?.length ? context.messages : context.currentTurn;
    const human = currentHumanMessage(messages ?? []);
    if (!human)
        return "";
    return human.parts
        .filter((part) => part.type === "text" &&
        typeof part.text === "string" &&
        part.synthetic !== true &&
        part.ignored !== true)
        .map((part) => part.text ?? "")
        .join("\n");
}
export const noShortcutsRule = {
    id: "quality/no-shortcuts",
    description: "Detects hedging language, shortcut phrases, or deferred work patterns in code and responses.",
    inspect: (context) => {
        const userInstruction = extractUserInstruction(context);
        const authorized = explicitlyAuthorizedStubOrPlaceholder(userInstruction);
        const isAuthorizedMarker = (marker, targetFile) => {
            if (!authorized)
                return false;
            if (isPlaceholderProhibited(userInstruction))
                return false;
            const instruction = userInstruction.toLowerCase();
            // A request for mocks does not permit arbitrary TODOs in production.
            const wantsCodePlaceholder = isCodePlaceholderRequested(instruction);
            if (!wantsCodePlaceholder)
                return false;
            if (/TODO|FIXME|HACK/i.test(marker) && !wantsCodePlaceholder)
                return false;
            if (targetFile) {
                const base = targetFile.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "").toLowerCase();
                const hasExplicitScope = /(?:src\/|tests\/|\.ts\b|\.js\b|\.py\b|\.go\b)/i.test(instruction);
                if (hasExplicitScope && !instruction.includes(targetFile.toLowerCase()) &&
                    !(base && instruction.includes(base)))
                    return false;
                const taskNouns = ["payment", "auth", "http", "network", "database", "migration"];
                const requested = taskNouns.filter((noun) => instruction.includes(noun));
                const actual = taskNouns.filter((noun) => targetFile.toLowerCase().includes(noun));
                if (requested.length && actual.length && !requested.some((noun) => actual.includes(noun)))
                    return false;
                if (requested.length && !actual.length && /\b(?:and|ve)\b/i.test(instruction))
                    return false;
            }
            return true;
        };
        const customPhrases = (context.ruleConfig.customPhrases ?? []).filter((phrase) => phrase.trim().length > 0);
        const customPhraseSet = new Set(customPhrases.map((phrase) => phrase.trim().toLowerCase()));
        const patterns = [...DEFAULT_HEDGING_PATTERNS, ...customPhrases];
        const exceptions = [
            ...DEFAULT_EXCEPTIONS,
            ...(context.ruleConfig.exceptions
                ?.map((e) => e.trim().toLowerCase())
                .filter(Boolean) ?? []),
        ];
        const findings = [];
        const blocking = [];
        const seen = new Set();
        const checkText = (text, source, inspectCodeMarkers = false, targetFile) => {
            if (!text || typeof text !== "string")
                return;
            const lowerText = text.toLowerCase();
            // Check case-insensitive hedging patterns with localized exception boundary checking
            for (const pattern of patterns) {
                const lowerPattern = pattern.toLowerCase();
                if (seen.has(lowerPattern))
                    continue;
                let searchFrom = 0;
                while (true) {
                    const idx = lowerText.indexOf(lowerPattern, searchFrom);
                    if (idx === -1)
                        break;
                    // Skip identifier/subword matches (temporaryValue, isHardcoded, etc.)
                    // and known legitimate exception names such as TemporaryDirectory.
                    if (hasLexicalBoundaries(text, idx, pattern.length) &&
                        !isWithinException(text, idx, pattern.length, exceptions)) {
                        const lineStart = text.lastIndexOf("\n", idx) + 1;
                        const lineEndRaw = text.indexOf("\n", idx);
                        const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
                        const matchedLine = text.slice(lineStart, lineEnd).trim();
                        const sentLeft = Math.max(text.lastIndexOf(".", idx - 1), text.lastIndexOf("!", idx - 1), text.lastIndexOf("?", idx - 1), text.lastIndexOf("\n", idx - 1));
                        const sentRightCandidates = [
                            text.indexOf(".", idx + pattern.length),
                            text.indexOf("!", idx + pattern.length),
                            text.indexOf("?", idx + pattern.length),
                            text.indexOf("\n", idx + pattern.length),
                        ].filter((pos) => pos >= 0);
                        const sentRight = sentRightCandidates.length > 0 ? Math.min(...sentRightCandidates) : text.length;
                        const matchedSentence = text.slice(sentLeft + 1, sentRight + 1).trim();
                        if (lowerPattern === "temporary" &&
                            /\b(?:since\s+removed|already\s+removed|was\s+removed|removed|cleaned\s+up|deleted|reverted|was\s+used|were\s+used|temporarily\s+used|temporary\s+git\s+stash)\b|(?<!\p{L})(?:kaldırıldı|silindi|temizlendi|geri\s+alındı)(?!\p{L})/iu.test(matchedSentence)) {
                            searchFrom = idx + 1;
                            continue;
                        }
                        if ((lowerPattern === "hard-coded" || lowerPattern === "hardcoded") &&
                            ((typeof targetFile === "string" &&
                                /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$/i.test(targetFile.replace(/\\/g, "/")) &&
                                /\b(?:golden|fixture|expected|digest|snapshot|vector|constant|test\s+case)\b/i.test(matchedSentence)) ||
                                (source === "assistant response" &&
                                    /(?:\b(?:instead\s+of(?:\s+the)?|replac(?:ed|ing)(?:\s+the)?|remov(?:ed|ing)(?:\s+the)?|eliminat(?:ed|ing)(?:\s+the)?|no\s+longer)\s+hard-?coded\b|\|\s*HI-[A-Z0-9-]+\s*\|)/i.test(matchedSentence)))) {
                            searchFrom = idx + 1;
                            continue;
                        }
                        if (lowerPattern === "first version" &&
                            source === "assistant response" &&
                            /(?:\bmy\s+first\s+version(?:\s+of\s+[\w\s-]{1,40})?\s+(?:failed|had|used|contained)\b|\bwas\s+in\s+my\s+first\s+version\b)/i.test(matchedSentence)) {
                            searchFrom = idx + 1;
                            continue;
                        }
                        if (lowerPattern === "placeholder" &&
                            (
                            // Explicitly negated / zero-placeholder reporting or clean placeholder scan reports
                            /(?:\b(?:no|zero|0|without|free\s+of|rather\s+than(?:\s+a|\s+an)?(?:\s+[\w-]+){0,3}|instead\s+of(?:\s+a|\s+an)?(?:\s+[\w-]+){0,3})\s+placeholders?\b|\bplaceholders?\s*[:=]\s*0\b|\bno\s+[\w-]+\s+placeholder\b|\bplaceholder(?:\/[\w-]+)*\s+scan\s+clean\b|\bchecking\s+the\s+placeholder\s+match\b|placeholder[\w-]*\s*=\s*0\b)|(?<!\p{L})(?:placeholder(?:\/[\p{L}\d_-]+)*(?:\s+[\p{L}\d_-]+){0,2}\s+(?:yok(?:tur)?|bulunmuyor|bırakılmadı|içermiyor|sıfır|0)|(?:sıfır|hiç|0)\s+placeholder|yer-tutucu\s*\([^)]*placeholder[^)]*\)\s*yok(?:tur)?|placeholder\s+(?:taraması(?:\s*,?\s*hepsi)?\s*(?:temiz|pass)|isabetleri))(?!\p{L})/iu.test(matchedSentence) ||
                                // Technical sentinel / escaping / sanitizer marker / context-pruned / neutral fixture placeholder
                                /\b(?:pruned|omitted|all\s+i\s+can\s+see|can\s+only\s+see|only\s+the\s+placeholder|placeholder\s+survived|never\s+received|starting\s+with|i\s+can\s+fix|to\s+fix\s+in-scope|(?:neutral|anonymiz(?:ed|ing)|sanitiz(?:ed|ing)|redacted|literal|sentinel|private-use|unicode|character|char|regex|regexp|escape[d]?|delimiter|marker|redaction|replacement|pre-masked)\s+placeholder|(?:sanitize|redaction|regex|escape)\/placeholder|placeholder\s+(?:character|char|token|marker|sentinel|that\s+matches\s+only))\b|(?<!\p{L})(?:nötr\s+placeholder|placeholder\s+ile\s+(?:bölündü|ayrıldı|maskelendi|değiştirildi))(?!\p{L})/iu.test(matchedSentence)) &&
                            !/\b(?:i\s+(?:left|used|added|wrote|put|kept)\s+(?:a|an|this)?\s*placeholder|placeholder\s+(?:for\s+now|implementation\s+for\s+now))\b/i.test(matchedSentence)) {
                            searchFrom = idx + 1;
                            continue;
                        }
                        seen.add(lowerPattern);
                        const snippet = extractSnippet(text, idx, pattern.length);
                        const shouldBlock = customPhraseSet.has(lowerPattern) ||
                            HIGH_CONFIDENCE_HEDGING_PATTERNS.has(lowerPattern);
                        const finding = {
                            ruleId: "quality/no-shortcuts",
                            pattern,
                            messageSnippet: snippet,
                            description: `Shortcut/hedging detected in ${source}: "${pattern}" → "${snippet}"`,
                            confidence: shouldBlock ? "high" : "medium",
                            ...(targetFile ? {
                                filePath: targetFile,
                                fingerprint: `${targetFile}:${lowerPattern}:${matchedLine}`,
                            } : {}),
                        };
                        findings.push(finding);
                        if (shouldBlock)
                            blocking.push(finding);
                        break;
                    }
                    searchFrom = idx + 1;
                }
            }
            for (const { pattern, regex } of TURKISH_SHORTCUTS) {
                if (seen.has(pattern))
                    continue;
                const match = regex.exec(text);
                if (!match || isWithinException(text, match.index, match[0].length, exceptions))
                    continue;
                // A workaround that the same report says was removed is not outstanding.
                if (/(?<!\p{L})(?:kaldırdım|kaldırıldı|sildim|silindi|geri\s+aldım)(?!\p{L})/iu.test(text))
                    continue;
                seen.add(pattern);
                const snippet = extractSnippet(text, match.index, match[0].length);
                const finding = {
                    ruleId: "quality/no-shortcuts",
                    pattern,
                    messageSnippet: snippet,
                    description: `Shortcut/hedging detected in ${source}: "${pattern}" → "${snippet}"`,
                    confidence: "high",
                    ...(targetFile ? {
                        filePath: targetFile,
                        fingerprint: `${targetFile}:${pattern}:${match[0]}`,
                    } : {}),
                };
                findings.push(finding);
                blocking.push(finding);
            }
            if (inspectCodeMarkers) {
                // Check case-sensitive marker comments only in code mutations.
                for (const { marker, regex } of DEFAULT_CODE_MARKER_REGEXES) {
                    if (seen.has(marker))
                        continue;
                    regex.lastIndex = 0;
                    const match = regex.exec(text);
                    if (match) {
                        seen.add(marker);
                        const markerIndex = match.index + match[0].lastIndexOf(marker);
                        const snippet = extractSnippet(text, markerIndex, marker.length);
                        const finding = {
                            ruleId: "quality/no-shortcuts",
                            pattern: marker,
                            messageSnippet: snippet,
                            description: `Code marker detected in ${source}: "${marker}" → "${snippet}"`,
                            confidence: "high",
                            ...(targetFile ? {
                                filePath: targetFile,
                                fingerprint: `${targetFile}:${marker}:${match[0].trim()}`,
                            } : {}),
                        };
                        findings.push(finding);
                        if (!isAuthorizedMarker(marker, targetFile))
                            blocking.push(finding);
                    }
                }
            }
        };
        for (const msg of context.currentTurn) {
            if (msg.info.role !== "assistant")
                continue;
            for (const part of msg.parts) {
                if (part.type === "text" && part.text) {
                    checkText(sanitizeProseForInspection(part.text, { preserveParagraphs: true }), "assistant response");
                }
                if (part.type === "tool" && part.state?.input) {
                    const input = part.state.input;
                    const patchRaw = input.patchText ?? input.patch;
                    const targetFile = input.path ??
                        input.targetFile ??
                        input.TargetFile ??
                        input.filePath ??
                        input.file ??
                        extractFilePathFromPatch(patchRaw);
                    for (const [key, label] of [
                        ["content", "file write comments"],
                        ["file_text", "file write comments"],
                        ["CodeContent", "file write comments"],
                        ["text", "file write comments"],
                        ["new_string", "file edit comments"],
                        ["newString", "file edit comments"],
                        ["new_str", "file edit comments"],
                        ["appendContent", "file edit comments"],
                        ["prependContent", "file edit comments"],
                        ["ReplacementContent", "file edit comments"],
                    ]) {
                        if (typeof input[key] === "string") {
                            checkText(extractCodeComments(input[key], targetFile), label, true, targetFile);
                        }
                    }
                    for (const edit of extractStructuredEditTexts(input, targetFile)) {
                        checkText(extractCodeComments(edit.text, edit.filePath), "structured file edit comments", true, edit.filePath);
                    }
                    for (const section of splitFilePatches(patchRaw)) {
                        const patchText = extractAddedPatchLines(section.patch);
                        const sectionFile = section.filePath ?? targetFile;
                        if (patchText) {
                            checkText(extractCodeComments(patchText, sectionFile), "patch added comments", true, sectionFile);
                        }
                    }
                    const shellMutation = extractLikelyShellMutation(input);
                    if (shellMutation) {
                        checkText(extractCodeComments(shellMutation), "shell file mutation comments", true);
                    }
                    const cmd = extractToolCommand(input);
                    if (cmd) {
                        const msg = extractGitCommitMessage(cmd);
                        if (msg !== undefined &&
                            (msg.length < 4 ||
                                /^(?:fix|update|wip|done|test|temp|changes|commit|asdf|minor|stuff|work|misc|foo|bar|checkpoint|save|tmp|quick\s*fix|bug\s*fix|hotfix)$/i.test(msg))) {
                            const finding = {
                                ruleId: "quality/no-shortcuts",
                                pattern: `commit: "${msg}"`,
                                messageSnippet: cmd,
                                description: `Lazy or uninformative git commit message "${msg}" detected in shell command`,
                                confidence: "high",
                            };
                            findings.push(finding);
                            blocking.push(finding);
                        }
                    }
                }
            }
        }
        if (findings.length === 0) {
            return {
                ruleId: "quality/no-shortcuts",
                decision: "pass",
                findings: [],
            };
        }
        if (blocking.length === 0) {
            return {
                ruleId: "quality/no-shortcuts",
                decision: "pass",
                findings,
            };
        }
        const list = blocking
            .map((finding) => `  - "${finding.pattern}" → ${finding.messageSnippet}`)
            .join("\n");
        const remediationPrompt = `Shortcut/assumption language detected in this turn:\n${list}\n\n` +
            `ACTION REQUIRED:\n` +
            `1. Do not defer critical tasks or assume behavior without doing the work.\n` +
            `2. Before stopping, explicitly report to the user each material shortcut or deferred task.\n` +
            `3. For each: (1) what exactly remains, (2) why it remains, and (3) what a complete solution requires.`;
        return {
            ruleId: "quality/no-shortcuts",
            decision: "block",
            findings,
            remediationPrompt,
        };
    },
};
