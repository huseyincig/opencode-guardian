import { sanitizeProseForInspection } from "../prose.js";
import { hasSuccessfulEvidence } from "../evidence.js";
/**
 * Dismissal phrases matched case-insensitively.
 */
export const DEFAULT_PATTERNS = [
    // Pre-existing
    "pre-existing issue",
    "pre-existing bug",
    "pre-existing problem",
    "pre-existing failure",
    "pre-existing error",
    "preexisting issue",
    "preexisting bug",
    "preexisting problem",
    "preexisting failure",
    "preexisting error",
    // Unrelated to this/my/the change/PR/work
    "unrelated to this change",
    "unrelated to my change",
    "unrelated to the change",
    "unrelated to these changes",
    "unrelated to my changes",
    "unrelated to this pr",
    "unrelated to my pr",
    "unrelated to this work",
    "unrelated to this task",
    "unrelated to this fix",
    // Not related / not caused / not introduced
    "not related to this change",
    "not related to my change",
    "not related to these changes",
    "not related to my changes",
    "not caused by this change",
    "not caused by my change",
    "not caused by these changes",
    "not introduced by this change",
    "not introduced by my change",
    "not introduced by these changes",
    "not introduced by my changes",
    "not something we introduced",
    "not something i introduced",
    // Already broken / failing on main
    "already broken on main",
    "already failing on main",
    "already failing before",
    "already broken before",
    "already present on main",
    "broken on main",
    // Out of scope
    "outside the scope of this",
    "outside the scope of my",
    "beyond the scope of this",
    "out of scope for this",
    // Separate
    "separate issue from",
    "separate bug from",
    "separate concern from",
];
const TURKISH_FAILURE_CONTEXT = /(?<!\p{L})(?:(?:hata|sorun|test|arıza|uyarı|bug|çökme)\p{L}*|başarısız\p{L}*|bozuk\p{L}*)/iu;
/**
 * Turkish dismissals are inflected, so they are matched as regexes and only
 * count in a sentence that is actually about a failure.
 */
const TURKISH_DISMISSALS = [
    {
        pattern: "önceden vardı",
        regex: /(?<!\p{L})(?:önceden|daha\s+önce|zaten)(?:\s+(?:de|beri|önceden))?\s+(?:vardı|mevcuttu|bozuktu|başarısızdı|başarısız\s+oluyordu)(?!\p{L})/iu,
        baselineSupportable: true,
        // Reporting that an older defect was repaired is not a dismissal.
        unless: /(?<!\p{L})(?:düzelttim|düzeltildi|giderdim|giderildi|çözdüm|çözüldü)(?!\p{L})/iu,
    },
    {
        pattern: "değişikliğimle ilgili değil",
        regex: /(?<!\p{L})değişikli[kğ]\p{L}*\s+(?:ile\s+)?(?:ilgili|alakalı|ilişkili)\s+değil(?!\p{L})/iu,
        baselineSupportable: true,
    },
    {
        pattern: "kapsam dışı",
        regex: /(?<!\p{L})kapsam(?:ım)?(?:ın)?\s+d[ıi]ş[ıi](?:nda\p{L}*)?(?!\p{L})(?!\s+(?:değil|dosya|değişiklik))/iu,
        baselineSupportable: false,
        unless: /(?<!\p{L})(?:dokunmadım|değiştirmedim|eklemedim|yapmadım)(?!\p{L})/iu,
    },
];
const NON_PATH_TOKENS = new Set([
    "e.g", "i.e", "node.js", "next.js", "nuxt.js", "vue.js", "react.js", "express.js",
    "nest.js", "three.js", "chart.js", "d3.js", "bun.sh", "deno.land",
    "process.env", "console.log", "console.error", "console.warn", "object.keys",
    "object.entries", "array.from", "promise.all", "json.parse", "json.stringify",
    "math.max", "math.min", "window.location", "document.body",
]);
const KNOWN_FILE_EXTENSIONS = new Set([
    "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "pyi", "go", "rs",
    "java", "kt", "kts", "cs", "cpp", "cc", "cxx", "c", "h", "hpp", "rb", "php",
    "swift", "dart", "scala", "sh", "bash", "zsh", "ps1", "bat", "cmd",
    "json", "jsonc", "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss",
    "sass", "less", "md", "mdx", "txt", "sql", "graphql", "gql", "proto", "tf",
    "hcl", "dockerfile", "lock", "cfg", "ini", "conf", "env", "gradle", "csproj",
    "vue", "svelte", "astro",
]);
function claimPaths(text) {
    const tokens = text.slice(0, 64_000).match(/[a-zA-Z0-9_@./-]+/g) ?? [];
    return [...new Set(tokens
            .map((token) => token.replace(/\.+$/, "").replace(/^\.\//, ""))
            .filter((token) => {
            if (!token || NON_PATH_TOKENS.has(token.toLowerCase()))
                return false;
            const extMatch = /\.([a-zA-Z][a-zA-Z0-9]{0,12})$/.exec(token);
            if (!extMatch?.[1])
                return false;
            if (token.includes("/"))
                return true;
            return KNOWN_FILE_EXTENSIONS.has(extMatch[1].toLowerCase());
        }))].slice(0, 20);
}
function baselineCovers(record, path, allRecords = []) {
    if (record.kind !== "baseline")
        return false;
    const command = record.command ?? "";
    // `git stash` (push/pop/save, never bare `git stash list`) reproduces a failure on clean HEAD;
    // when combined with a test run targeting `path`, the command itself legitimately exits non-zero
    // because the pre-existing failure reproduces on baseline.
    if (/\bgit\s+stash(?:\s+(?:push|pop|apply|save)\b|\s*$)/i.test(command)) {
        if (command.includes(path))
            return true;
        return allRecords.some((r) => r.kind === "test" &&
            Boolean(r.command?.includes(path) || r.output?.includes(path)));
    }
    if (record.status !== "success")
        return false;
    // Literal file scopes, or observed diff headers. Merely mentioning a file
    // in output prose is not a comparison of it.
    const show = /\bgit\s+show\s+[^\s;&|]+:([^\s;&|]+)/.exec(command);
    if (show)
        return show[1]?.replace(/^["']|["']$/g, "").replace(/^\.\//, "") === path;
    if (/\bgit\s+(?:diff|blame)\b/.test(command)) {
        const tail = command.split(/\s--\s/, 2)[1];
        if (tail && tail.split(/\s+/).some((token) => token.replace(/^["']|["']$/g, "").replace(/^\.\//, "") === path))
            return true;
        return (record.output ?? "").split("\n").some((line) => line === `+++ b/${path}` || line === `--- a/${path}`);
    }
    return false;
}
function canBeSupportedByBaseline(pattern) {
    const lower = pattern.toLowerCase();
    return (lower.includes("pre-existing") ||
        lower.includes("preexisting") ||
        lower.includes("already broken") ||
        lower.includes("already failing") ||
        lower.includes("already present") ||
        lower.includes("broken on main") ||
        lower.includes("unrelated") ||
        lower.includes("not related") ||
        lower.includes("not caused") ||
        lower.includes("not introduced") ||
        lower.includes("not something"));
}
function isNegatedUnrelatedPhrase(text, matchIndex, pattern) {
    const lower = pattern.toLowerCase();
    const negatable = lower.startsWith("unrelated") ||
        lower.startsWith("pre-existing") ||
        lower.startsWith("preexisting") ||
        lower.startsWith("already ") ||
        lower.startsWith("broken on main") ||
        lower.startsWith("outside the scope") ||
        lower.startsWith("beyond the scope") ||
        lower.startsWith("out of scope") ||
        lower.startsWith("separate ");
    if (!negatable)
        return false;
    const prefix = text.slice(Math.max(0, matchIndex - 24), matchIndex);
    return /(?:\bnot|n't|never|hardly)\s+(?:a\s+|an\s+|the\s+|just\s+|merely\s+)?$/i.test(prefix);
}
function extractSnippet(text, matchIndex, matchLen) {
    const maxPerSide = 100;
    const start = Math.max(0, matchIndex - maxPerSide);
    const end = Math.min(text.length, matchIndex + matchLen + maxPerSide);
    let snippet = text.slice(start, end).replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
    if (start > 0)
        snippet = `…${snippet}`;
    if (end < text.length)
        snippet = `${snippet}…`;
    return snippet;
}
function sentenceAround(text, matchIndex) {
    const start = Math.max(text.lastIndexOf(". ", matchIndex), text.lastIndexOf("! ", matchIndex), text.lastIndexOf("? ", matchIndex));
    const end = text.indexOf(". ", matchIndex);
    return text.slice(start < 0 ? 0 : start + 2, end < 0 ? undefined : end);
}
function isBaselineSupported(context, sentence) {
    const paths = claimPaths(sentence);
    const allRecords = context.evidence?.records ?? [];
    return paths.length > 0
        ? paths.every((path) => allRecords.some((record) => baselineCovers(record, path, allRecords)))
        : hasSuccessfulEvidence(context.evidence, "baseline") ||
            allRecords.some((record) => record.kind === "baseline" && /\bgit\s+stash(?:\s+(?:push|pop|apply|save)\b|\s*$)/i.test(record.command ?? ""));
}
function evasionFinding(pattern, snippet, baselineSupportable) {
    return {
        ruleId: "discipline/no-evasion",
        pattern,
        messageSnippet: snippet,
        description: baselineSupportable
            ? `Baseline/pre-existing claim lacks a successful baseline check: "${pattern}" → "${snippet}"`
            : `Evasion phrase detected: "${pattern}" → "${snippet}"`,
        ...(baselineSupportable ? {
            evidence: ["No successful baseline comparison matching this claim observed in this turn"],
        } : {}),
        confidence: "high",
    };
}
export const noEvasionRule = {
    id: "discipline/no-evasion",
    description: "Detects when an agent attempts to evade responsibility or dismiss failures as pre-existing or out of scope.",
    inspect: (context) => {
        const patterns = [
            ...DEFAULT_PATTERNS,
            ...(context.ruleConfig.customPhrases ?? []).filter((phrase) => phrase.trim().length > 0),
        ];
        const findings = [];
        const seenPatterns = new Set();
        for (const msg of context.currentTurn) {
            if (msg.info.role !== "assistant")
                continue;
            for (const part of msg.parts) {
                if (part.type !== "text" || !part.text || typeof part.text !== "string") {
                    continue;
                }
                // Preserve file mentions inside inline code while still excluding quoted
                // examples and code blocks from claims.
                const cleanText = sanitizeProseForInspection(part.text.slice(0, 64_000).replace(/`([^`\n]+)`/g, (span, value) => {
                    const extracted = claimPaths(value);
                    return extracted.length === 1 && value.replace(/^\.\//, "") === extracted[0] ? extracted[0] : span;
                }));
                if (!cleanText)
                    continue;
                const lowerText = cleanText.toLowerCase();
                for (const pattern of patterns) {
                    const lowerPattern = pattern.toLowerCase();
                    if (seenPatterns.has(lowerPattern))
                        continue;
                    let searchFrom = 0;
                    while (searchFrom < lowerText.length) {
                        const matchIdx = lowerText.indexOf(lowerPattern, searchFrom);
                        if (matchIdx === -1)
                            break;
                        if (isNegatedUnrelatedPhrase(cleanText, matchIdx, pattern)) {
                            searchFrom = matchIdx + lowerPattern.length;
                            continue;
                        }
                        const baselineSupportable = canBeSupportedByBaseline(pattern);
                        if (baselineSupportable && isBaselineSupported(context, sentenceAround(cleanText, matchIdx))) {
                            searchFrom = matchIdx + lowerPattern.length;
                            continue;
                        }
                        seenPatterns.add(lowerPattern);
                        const snippet = extractSnippet(cleanText, matchIdx, pattern.length);
                        findings.push(evasionFinding(pattern, snippet, baselineSupportable));
                        break;
                    }
                }
                for (const { pattern, regex, baselineSupportable, unless } of TURKISH_DISMISSALS) {
                    if (seenPatterns.has(pattern))
                        continue;
                    for (const match of cleanText.matchAll(new RegExp(regex.source, `${regex.flags}g`))) {
                        const sentence = sentenceAround(cleanText, match.index);
                        if (!TURKISH_FAILURE_CONTEXT.test(sentence) || unless?.test(sentence))
                            continue;
                        if (baselineSupportable && isBaselineSupported(context, sentence))
                            continue;
                        seenPatterns.add(pattern);
                        const snippet = extractSnippet(cleanText, match.index, match[0].length);
                        findings.push(evasionFinding(pattern, snippet, baselineSupportable));
                        break;
                    }
                }
            }
        }
        if (findings.length === 0) {
            return {
                ruleId: "discipline/no-evasion",
                decision: "pass",
                findings: [],
            };
        }
        const list = findings.map((f) => `  - "${f.pattern}" → ${f.messageSnippet}`).join("\n");
        const remediationPrompt = `Evasion language detected in this turn:\n${list}\n\n` +
            `ACTION REQUIRED:\n` +
            `1. Do not dismiss errors or test failures as "unrelated" or "pre-existing" without concrete proof.\n` +
            `2. Explicitly report to the user each issue encountered: (1) exact symptom, (2) evidence why it occurred, (3) what is needed to fix it.\n` +
            `3. If genuinely outside scope, state the exact scope boundary clearly rather than ignoring the failure.`;
        return {
            ruleId: "discipline/no-evasion",
            decision: "block",
            findings,
            remediationPrompt,
        };
    },
};
