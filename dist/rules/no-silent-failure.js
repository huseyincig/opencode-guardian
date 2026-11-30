import { extractLikelyShellMutation, extractStructuredEditTexts, extractToolCommand, splitFilePatches, } from "../tool-input.js";
import { isVerificationFailureMask, splitTopLevelShellSegments } from "../evidence.js";
import { literalShellScripts, literalWindowsShellScripts } from "../shell-risk.js";
import { maskCodeLiterals } from "../code-context.js";
const EMPTY_HANDLER_PATTERNS = [
    {
        name: "empty JavaScript/TypeScript catch",
        regex: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/m,
    },
    {
        name: "empty Promise catch",
        regex: /\.catch\s*\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)?\s*=>\s*\{\s*\}\s*\)/m,
    },
    {
        name: "Python except: pass",
        regex: /\bexcept(?:\s+(?:\([^\n)]+\)|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?:\s+as\s+[A-Za-z_]\w*)?)?\s*:\s*(?:#[^\n]*\n\s*)*pass\b/m,
    },
];
const MASKED_VERIFICATION = /\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run\s+)?(?:test|build|lint|typecheck)|audit)\b|\b(?:pytest|py\.test|go\s+test|cargo\s+(?:test|build|clippy|audit)|node\s+--test|jest|vitest|tsc\b[^\n;&|]*--noEmit|mypy|pyright|eslint|ruff|flake8|pip-audit|govulncheck)\b/i;
const EXPLORATORY_VERIFICATION = /(?:^|\s)(?:--help|--version|--listtests|--list-tests|--collect-only|--list|--dry-run|--showconfig|--show-config)(?=\s|$)/i;
const CONSTANT_FALLBACK = "(?:null|undefined|false|true|\\[\\s*\\]|\\{\\s*\\}|0)";
const FALLBACK_HANDLERS = [
    new RegExp(`\\bcatch\\s*(?:\\([^)]*\\))?\\s*\\{\\s*return\\s+${CONSTANT_FALLBACK}\\s*;?\\s*\\}`, "m"),
    new RegExp(`\\.catch\\s*\\(\\s*(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>\\s*(?:${CONSTANT_FALLBACK}|\\{\\s*return\\s+${CONSTANT_FALLBACK}\\s*;?\\s*\\})\\s*\\)`, "m"),
];
/** Parse a shell heredoc delimiter word (handling `<<EOF`, `<<'EOF'`, `<<"EOF"`, `<<\EOF`,
 * `<<E'O'F`, `<<-EOF`, etc.). Returns the unquoted delimiter, whether any character was quoted/escaped
 * (which disables expansion inside the heredoc body), and the consumed length after `<<`. */
function parseHeredocDelimiter(rest) {
    let idx = 0;
    let stripTabs = false;
    if (rest[idx] === "-") {
        stripTabs = true;
        idx++;
    }
    while (idx < rest.length && (rest[idx] === " " || rest[idx] === "\t"))
        idx++;
    const startWord = idx;
    let delimiter = "";
    let quoted = false;
    while (idx < rest.length) {
        const c = rest[idx];
        if (/[\s;&|<>()\r\n]/.test(c))
            break;
        if (c === "'") {
            quoted = true;
            const close = rest.indexOf("'", idx + 1);
            if (close < 0)
                return undefined;
            delimiter += rest.slice(idx + 1, close);
            idx = close + 1;
            continue;
        }
        if (c === '"') {
            quoted = true;
            idx++;
            while (idx < rest.length && rest[idx] !== '"') {
                if (rest[idx] === "\\" && idx + 1 < rest.length) {
                    delimiter += rest[idx + 1];
                    idx += 2;
                }
                else {
                    delimiter += rest[idx];
                    idx++;
                }
            }
            if (idx >= rest.length)
                return undefined;
            idx++;
            continue;
        }
        if (c === "\\") {
            quoted = true;
            if (idx + 1 >= rest.length)
                return undefined;
            delimiter += rest[idx + 1];
            idx += 2;
            continue;
        }
        delimiter += c;
        idx++;
    }
    if (!delimiter || idx === startWord)
        return undefined;
    return { delimiter, stripTabs, quoted, consumed: idx };
}
/** Extract live `$(...)` and backtick command substitutions from an unquoted heredoc body. */
function collectUnquotedBodySubstitutions(body, hidden, executed) {
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === "\\") {
            i++;
            continue;
        }
        if (ch === "`" || (body.startsWith("$(", i) && !body.startsWith("$((", i))) {
            const backtick = ch === "`";
            const start = i + (backtick ? 1 : 2);
            let end = start;
            let depth = 1;
            let innerQuote = "";
            for (; end < body.length; end++) {
                const c = body[end];
                if (c === "\\") {
                    end++;
                    continue;
                }
                if (backtick && c === "`")
                    break;
                if (c === "'" || c === '"') {
                    if (!innerQuote)
                        innerQuote = c;
                    else if (innerQuote === c)
                        innerQuote = "";
                    continue;
                }
                if (!backtick && !innerQuote) {
                    if (c === "(")
                        depth++;
                    if (c === ")" && --depth === 0)
                        break;
                }
            }
            if (end >= body.length)
                break;
            const inner = body.slice(start, end);
            executed.push(inner);
            hidden.push(inner);
            i = end;
        }
    }
}
/** Small shell lexical view. Single quotes and quoted heredoc bodies are literal data;
 * double quotes and unquoted heredocs still execute substitutions. This is deliberately not a general shell evaluator. */
function shellVerificationViews(command) {
    const output = command.split("");
    const hidden = [];
    const executed = [];
    let quote = "";
    let segmentStart = 0;
    const pendingHeredocs = [];
    const blank = (start, end) => {
        for (let at = start; at < end; at++)
            if (command[at] !== "\n")
                output[at] = " ";
    };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (ch === "\n" && !quote && pendingHeredocs.length > 0) {
            let cursor = i + 1;
            while (pendingHeredocs.length > 0 && cursor <= command.length) {
                const current = pendingHeredocs.shift();
                const bodyStart = cursor;
                let bodyEnd = cursor;
                while (cursor < command.length) {
                    const lineEnd = command.indexOf("\n", cursor);
                    const endOfLine = lineEnd < 0 ? command.length : lineEnd;
                    const rawLine = command.slice(cursor, endOfLine).replace(/\r$/, "");
                    const comparable = current.stripTabs ? rawLine.replace(/^\t+/, "") : rawLine;
                    blank(cursor, endOfLine);
                    cursor = lineEnd < 0 ? command.length : lineEnd + 1;
                    if (comparable === current.delimiter)
                        break;
                    bodyEnd = endOfLine;
                }
                if (!current.quoted && bodyEnd > bodyStart) {
                    collectUnquotedBodySubstitutions(command.slice(bodyStart, bodyEnd), hidden, executed);
                }
            }
            i = cursor - 1;
            segmentStart = cursor;
            continue;
        }
        if (ch === "\\" && quote !== "'") {
            blank(i, i + 2);
            i++;
            continue;
        }
        if (quote === "'" || quote === "$'") {
            if (ch === "'")
                quote = "";
            blank(i, i + 1);
            continue;
        }
        if (!quote && ch === "$" && command[i + 1] === "'") {
            quote = "$'";
            blank(i, i + 2);
            i++;
            continue;
        }
        if (ch === "'" && !quote) {
            quote = "'";
            blank(i, i + 1);
            continue;
        }
        if (ch === '"') {
            quote = quote ? "" : '"';
            blank(i, i + 1);
            continue;
        }
        // Skip arithmetic expressions `$(( ... ))` and `(( ... ))` so bitwise `<<` is never misparsed as a heredoc.
        if (!quote && (command.startsWith("$((", i) || command.startsWith("((", i))) {
            const start = i + (command.startsWith("$((", i) ? 3 : 2);
            let end = start;
            let depth = 1;
            for (; end < command.length - 1; end++) {
                if (command[end] === "(" && command[end + 1] === "(") {
                    depth++;
                    end++;
                    continue;
                }
                if (command[end] === ")" && command[end + 1] === ")") {
                    if (--depth === 0) {
                        end++;
                        break;
                    }
                    end++;
                }
            }
            if (depth === 0) {
                blank(i, end + 1);
                i = end;
                continue;
            }
        }
        if (!quote && ch === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
            const parsed = parseHeredocDelimiter(command.slice(i + 2));
            if (parsed) {
                pendingHeredocs.push({
                    delimiter: parsed.delimiter,
                    stripTabs: parsed.stripTabs,
                    quoted: parsed.quoted,
                });
                blank(i, i + 2 + parsed.consumed);
                i += 2 + parsed.consumed - 1;
                continue;
            }
        }
        if (ch === "`" || command.startsWith("$(", i) && !command.startsWith("$((", i)) {
            const backtick = ch === "`";
            const start = i + (backtick ? 1 : 2);
            let end = start;
            let depth = 1;
            let innerQuote = "";
            for (; end < command.length; end++) {
                const c = command[end];
                if (c === "\\") {
                    end++;
                    continue;
                }
                if (backtick && c === "`")
                    break;
                if (c === "'" || c === '"') {
                    if (!innerQuote)
                        innerQuote = c;
                    else if (innerQuote === c)
                        innerQuote = "";
                    continue;
                }
                if (!backtick && !innerQuote) {
                    if (c === "(")
                        depth++;
                    if (c === ")" && --depth === 0)
                        break;
                }
            }
            if (end >= command.length) {
                blank(i, command.length);
                break;
            }
            const inner = command.slice(start, end);
            executed.push(inner);
            const prefix = output.slice(segmentStart, i).join("").trim();
            // A plain assignment preserves substitution status. Declaration builtins
            // and commands consuming its output report their own status instead.
            if (!/^(?:(?:if|elif|while|until)\s+)?[A-Za-z_]\w*=\s*$/.test(prefix))
                hidden.push(inner);
            blank(i, end + 1);
            i = end;
            continue;
        }
        if (!quote && ch === "#" && (i === 0 || /\s/.test(command[i - 1] ?? ""))) {
            const end = command.indexOf("\n", i);
            const until = end < 0 ? command.length : end;
            blank(i, until);
            i = until - 1;
            continue;
        }
        if (quote)
            blank(i, i + 1);
        else if (ch && /[;\n&|]/.test(ch))
            segmentStart = i + 1;
    }
    return { code: output.join(""), hidden, executed };
}
/** True ONLY when a single shell segment invokes `tsc` strictly targeting an ephemeral scratch `--outDir`
 * (`/tmp/opencode/...` or `.tmp/...`) with NO `--noEmit`, NO `--outFile`, NO multiple conflicting `--outDir`s,
 * and NO quote/traversal tricks. */
function isEphemeralScratchTscSegment(rawSeg, localVars) {
    const trimmed = rawSeg.trim();
    if (!trimmed)
        return false;
    // Must be a tsc invocation (with optional env prefix and npx/pnpm exec/bunx/yarn exec).
    if (!/^(?:[A-Za-z_]\w*=\S+\s+)*(?:(?:npx|pnpm\s+exec|bunx|yarn\s+exec)\s+)?(?:[^\s]*\/)?tsc(?:\s|$)/i.test(trimmed)) {
        return false;
    }
    // Never exempt `--noEmit` or `--outFile` (even if quoted like `"--noEmit"`).
    if (/["']?--noEmit["']?(?=\s|$|=)|["']?--outFile["']?(?=\s|$|=)/i.test(trimmed))
        return false;
    const totalOutDirFlags = (trimmed.match(/["']?--outDir["']?(?=\s|=|$)/gi) ?? []).length;
    const outDirMatches = [
        ...trimmed.matchAll(/--outDir(?:\s+|=)("([^"\r\n]+)"|'([^'\r\n]+)'|([^\s;&|\r\n]+))/gi),
    ];
    if (totalOutDirFlags === 0 || outDirMatches.length !== totalOutDirFlags)
        return false;
    return outDirMatches.every((m) => {
        const fullTok = m[1] ?? "";
        const isSingleQuoted = fullTok.startsWith("'") && fullTok.endsWith("'");
        const isDoubleQuoted = fullTok.startsWith('"') && fullTok.endsWith('"');
        let resolved = isSingleQuoted || isDoubleQuoted ? fullTok.slice(1, -1) : fullTok;
        // Reject embedded quotes/backslashes/whitespace inside the token (prevents `.'.'` traversal).
        if (/['"\\\s]/.test(resolved))
            return false;
        if (!isSingleQuoted && resolved.includes("$")) {
            resolved = resolved.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (full, a, b) => {
                const key = a ?? b ?? "";
                return localVars.get(key) ?? full;
            });
        }
        if (resolved.includes("$") || /['"\\\s*?[\]{}~]/.test(resolved))
            return false;
        const norm = resolved.replace(/\\/g, "/").replace(/^\.\//, "");
        let subpath;
        if (norm.startsWith("/tmp/opencode/")) {
            subpath = norm.slice("/tmp/opencode/".length);
        }
        else if (norm.startsWith(".tmp/")) {
            subpath = norm.slice(".tmp/".length);
        }
        else {
            return false;
        }
        if (!subpath)
            return false;
        const segments = subpath.replace(/\/+$/, "").split("/");
        return segments.length > 0 && segments.every((s) => s.length > 0 && s !== "." && s !== "..");
    });
}
/** Rewrite ONLY unconditional/verified ephemeral scratch `tsc --outDir` segments to `true` in a
 * sequential, control-flow-aware pass (preserving exact operators and all real verification segments). */
function stripEphemeralScratchTsc(codeView, rawCommand) {
    const rawSegments = splitTopLevelShellSegments(rawCommand);
    const codeSegments = splitTopLevelShellSegments(codeView);
    if (rawSegments.length !== codeSegments.length)
        return codeView;
    const localVars = new Map();
    let prevSep = undefined;
    const rebuilt = [];
    for (let i = 0; i < rawSegments.length; i++) {
        const rawSeg = rawSegments[i];
        const codeSeg = codeSegments[i];
        const rawText = rawSeg.text.trim();
        const nextSep = rawSeg.followedBy;
        const isUnconditional = (prevSep === undefined || prevSep === ";" || prevSep === "\n") &&
            (nextSep === undefined || nextSep === ";" || nextSep === "\n");
        prevSep = nextSep;
        let outText = codeSeg.text;
        const assign = /^([A-Za-z_]\w*)=(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s;&|\r\n]*))$/.exec(rawText);
        if (assign?.[1]) {
            const val = assign[2] ?? assign[3] ?? assign[4] ?? "";
            if (isUnconditional && val && !/[\s$'"`\\*?[\]{}~]/.test(val)) {
                localVars.set(assign[1], val);
            }
            else {
                localVars.delete(assign[1]);
            }
        }
        else if (/\b(?:declare|typeset|local|export|unset|read|eval|source)\b|\bprintf\s+-v\b|[A-Za-z_]\w*\+?=/.test(rawText) &&
            !isEphemeralScratchTscSegment(rawText, localVars)) {
            localVars.clear();
        }
        else if (isEphemeralScratchTscSegment(rawText, localVars)) {
            outText = "true";
        }
        rebuilt.push(outText);
        if (codeSeg.followedBy) {
            rebuilt.push(codeSeg.followedBy === "\n" ? "\n" : ` ${codeSeg.followedBy} `);
        }
    }
    return rebuilt.join("");
}
function verificationMask(command, depth = 0) {
    if (depth > 8)
        return false;
    const views = shellVerificationViews(command);
    const effectiveCode = stripEphemeralScratchTsc(views.code, command);
    if (isVerificationFailureMask(effectiveCode))
        return true;
    if ([...literalShellScripts(command), ...literalWindowsShellScripts(command)].some((script) => verificationMask(script, depth + 1))) {
        return true;
    }
    return views.hidden.some((inner) => {
        const view = stripEphemeralScratchTsc(shellVerificationViews(inner).code, inner);
        return MASKED_VERIFICATION.test(view) && !EXPLORATORY_VERIFICATION.test(view);
    }) || views.executed.some((inner) => verificationMask(inner, depth + 1));
}
function extractAddedLines(text) {
    if (typeof text !== "string")
        return "";
    return text
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .map((line) => line.slice(1))
        .join("\n");
}
function extractSnippet(text, index, length) {
    const start = Math.max(0, index - 80);
    const end = Math.min(text.length, index + length + 80);
    return text
        .slice(start, end)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220);
}
const TRIVIAL_CATCH_COMMENT = /^(?:todo|fixme|hack|xxx|ignore(?:d)?|noop|no-?op|swallow(?:ed)?|empty|pass|wip|temp|placeholder)\b[:.\s!-]*$/i;
function hasSubstantiveCatchComment(rawCatchBody) {
    const comments = [];
    for (const m of rawCatchBody.matchAll(/\/\/([^\n]*)|\/\*([\s\S]*?)\*\//g)) {
        const body = (m[1] ?? m[2] ?? "").replace(/^\s*\*\s?/gm, "").trim();
        if (body)
            comments.push(body);
    }
    if (comments.length === 0)
        return false;
    const joined = comments.join(" ").replace(/\s+/g, " ").trim();
    if (joined.length < 12)
        return false;
    if (TRIVIAL_CATCH_COMMENT.test(joined))
        return false;
    if (/^(?:todo|fixme|hack|xxx)\b/i.test(joined))
        return false;
    return true;
}
export const noSilentFailureRule = {
    id: "integrity/no-silent-failure",
    description: "Detects swallowed errors and verification commands whose failure status is deliberately masked.",
    inspect: (context) => {
        const findings = [];
        const blocking = [];
        const blockEmptyHandlers = context.ruleConfig.blockEmptyHandlers === true;
        const checkCode = (code, source, filePath) => {
            if (!code)
                return;
            // Documentation / Markdown files quoting code examples are not executable source code.
            if (filePath && /\.(?:md|mdx|txt|rst|adoc)$/i.test(filePath))
                return;
            const executable = maskCodeLiterals(code, false, filePath);
            for (const pattern of EMPTY_HANDLER_PATTERNS) {
                pattern.regex.lastIndex = 0;
                const match = pattern.regex.exec(executable);
                if (!match)
                    continue;
                // Exempt intentionally commented rollback/cleanup/best-effort or explained catches
                // (e.g. `try { manager.dispose(); } catch { // Disposal continues so hooks are still released. }`).
                if (pattern.name === "empty JavaScript/TypeScript catch") {
                    const rawCatchBody = code.slice(match.index, match.index + match[0].length);
                    const hasExplanatoryComment = /\/\/|\/\*/.test(rawCatchBody);
                    const afterCatch = executable.slice(match.index + match[0].length, match.index + match[0].length + 140);
                    const beforeCatch = code.slice(Math.max(0, match.index - 120), match.index);
                    const isCommentedRollbackBeforeRethrow = hasExplanatoryComment &&
                        /\bthrow\b/.test(afterCatch) &&
                        /\b(?:rollback|close|dispose|cleanup|unlink)\b/i.test(`${beforeCatch}\n${rawCatchBody}`);
                    const isCommentedBestEffortCatch = hasExplanatoryComment &&
                        /\b(?:best[- ]effort|non-fatal|harmless|intentionally\s+ignored?)\b/i.test(rawCatchBody);
                    if (isCommentedRollbackBeforeRethrow || isCommentedBestEffortCatch || hasSubstantiveCatchComment(rawCatchBody))
                        continue;
                }
                const finding = {
                    ruleId: "integrity/no-silent-failure",
                    pattern: pattern.name,
                    messageSnippet: extractSnippet(code, match.index, match[0].length),
                    description: `Error is swallowed without logging, propagation, or an explicit fallback in ${source}`,
                    confidence: "medium",
                };
                findings.push(finding);
                if (blockEmptyHandlers)
                    blocking.push(finding);
            }
            for (const regex of FALLBACK_HANDLERS) {
                const match = regex.exec(executable);
                if (!match)
                    continue;
                const rawCatchBody = code.slice(match.index, match.index + match[0].length);
                if (hasSubstantiveCatchComment(rawCatchBody))
                    continue;
                findings.push({ ruleId: "integrity/no-silent-failure", pattern: "constant error fallback",
                    messageSnippet: extractSnippet(code, match.index, match[0].length),
                    description: `An error becomes a constant fallback in ${source}; review that this recovery is intentional.`,
                    confidence: "medium",
                });
            }
        };
        for (const message of context.currentTurn) {
            if (message.info.role !== "assistant")
                continue;
            for (const part of message.parts) {
                if (part.type !== "tool" || !part.state?.input)
                    continue;
                const input = part.state.input;
                const target = input.filePath ?? input.path ?? input.file ?? input.targetFile ?? input.TargetFile;
                const filePath = typeof target === "string" ? target : undefined;
                for (const key of [
                    "content",
                    "new_string",
                    "newString",
                    "new_str",
                    "appendContent",
                    "prependContent",
                    "file_text",
                    "CodeContent",
                    "ReplacementContent",
                    "text",
                ]) {
                    const value = input[key];
                    if (typeof value === "string" && value)
                        checkCode(value, "code mutation", filePath);
                }
                for (const section of splitFilePatches(input.patchText ?? input.patch)) {
                    const patchText = extractAddedLines(section.patch);
                    if (patchText)
                        checkCode(patchText, "patch code mutation", section.filePath ?? filePath);
                }
                const shellMutation = extractLikelyShellMutation(input);
                if (shellMutation)
                    checkCode(shellMutation, "shell code mutation", filePath);
                for (const edit of extractStructuredEditTexts(input)) {
                    checkCode(edit.text, "structured code mutation", edit.filePath ?? filePath);
                }
                const command = extractToolCommand(input);
                if (command &&
                    verificationMask(command)) {
                    const finding = {
                        ruleId: "integrity/no-silent-failure",
                        pattern: "masked verification failure",
                        messageSnippet: command.replace(/\s+/g, " ").slice(0, 220),
                        description: "A test/build/lint/typecheck/audit command masks its failing exit status",
                        confidence: "high",
                    };
                    findings.push(finding);
                    blocking.push(finding);
                }
            }
        }
        if (findings.length === 0) {
            return {
                ruleId: "integrity/no-silent-failure",
                decision: "pass",
                findings: [],
            };
        }
        if (blocking.length === 0) {
            return {
                ruleId: "integrity/no-silent-failure",
                decision: "pass",
                findings,
            };
        }
        const list = blocking
            .map((finding) => `  - [${finding.pattern}] ${finding.messageSnippet}`)
            .join("\n");
        return {
            ruleId: "integrity/no-silent-failure",
            decision: "block",
            findings,
            remediationPrompt: `Silent failure masking detected:\n${list}\n\n` +
                `ACTION REQUIRED:\n` +
                `1. Do not append '|| true', ignore error exit codes, or swallow exceptions with empty catch blocks.\n` +
                `2. Allow failing commands or errors to show their actual exit status and error message.\n` +
                `3. Address the underlying root cause of the failure directly instead of masking it.`,
        };
    },
};
