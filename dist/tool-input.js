/**
 * Canonical provider-agnostic shell tool action names shared across
 * preflight enforcement and turn evidence collection.
 */
export const KNOWN_SHELL_TOOLS = new Set([
    "bash", "sh", "zsh", "shell", "terminal", "exec", "shell_exec",
    "execute_command", "command", "run_command", "run_shell_command",
    "run_terminal_cmd", "powershell", "pwsh", "cmd", "privileged_shell_exec", "exec_command",
]);
/**
 * Canonical provider-agnostic read-only tool action names shared across
 * agent capability classification and turn evidence collection.
 */
export const KNOWN_READ_ONLY_TOOLS = new Set([
    "read_file", "view_file", "cat", "read", "file_read", "read_text_file",
    "glob", "list", "file_list", "dir", "ls", "directory_list", "list_files", "file_search",
    "grep", "search", "code_search", "find",
    "webfetch", "web_fetch", "websearch", "web_search", "read_url_content", "fetch",
    "ask_question", "question", "form", "form_create", "form_get", "form_reply", "form_list",
    "subagent", "task",
    "lsp", "definition", "hover", "references", "document_symbols",
    "status", "git_status", "vcs", "diff", "git_diff", "log", "git_log", "show", "git_show",
]);
export function isKnownReadOnlyTool(toolName) {
    const normalized = toolName.toLowerCase().trim();
    const last = extractToolAction(normalized);
    return KNOWN_READ_ONLY_TOOLS.has(normalized) || KNOWN_READ_ONLY_TOOLS.has(last);
}
/** Actions recognized behind an OpenCode V2 `<server>_<action>` MCP tool name, longest first. */
const SERVER_PREFIXED_ACTIONS = [
    "privileged_shell_exec", "replace_file_content", "str_replace_editor",
    "run_shell_command", "run_terminal_cmd", "execute_command", "exec_command",
    "process_start", "write_to_file", "run_command", "file_mutate", "file_editor",
    "replace_file", "create_file", "delete_file", "apply_patch", "shell_exec",
    "powershell", "write_file", "patch_file", "multi_edit", "file_write",
    "edit_file", "save_file", "file_edit", "multiedit", "terminal",
    "shell", "bash", "pwsh",
];
/** Short suffixes that are ordinary words; only the input shape shows they run code or write files. */
const AMBIGUOUS_SHELL_ACTIONS = ["command", "exec", "cmd", "zsh", "sh"];
const AMBIGUOUS_FILE_ACTIONS = ["write", "patch", "edit"];
const FILE_PREFIXED_ACTIONS = new Set([
    "replace_file_content", "str_replace_editor", "write_to_file", "file_mutate", "file_editor",
    "replace_file", "create_file", "delete_file", "apply_patch", "write_file", "patch_file",
    "multi_edit", "file_write", "edit_file", "save_file", "file_edit", "multiedit",
]);
/** `get_shell`, `kill_bash` and similar manage or inspect a shell; they take no command. */
const SHELL_MANAGEMENT_PREFIX = /^(?:get|list|read|kill|stop|check|show|search|find|describe|close|status|wait|view|log|is|has)(?:_|$)|_(?:get|list|read|kill|stop|check|show|search|find|describe|close|status|wait|view|log|is|has)$/;
const SHELL_INPUT_KEYS = ["command", "cmd", "script"];
function hasShellInput(input, keys) {
    if (!input || typeof input !== "object")
        return false;
    return keys.some((key) => input[key] !== undefined);
}
function hasFileMutationInput(input, action) {
    if (!input || typeof input !== "object")
        return false;
    const record = input;
    const isString = (key) => typeof record[key] === "string";
    if (action === "patch" && (isString("patch") || isString("patchText")))
        return true;
    return ["path", "filePath", "targetFile", "TargetFile", "file"].some(isString) &&
        (Array.isArray(record.edits) || [...FILE_WRITE_ALL_KEYS, "patch", "patchText"].some(isString));
}
function isCanonicalAction(name) {
    return KNOWN_SHELL_TOOLS.has(name) || SERVER_PREFIXED_ACTIONS.includes(name);
}
/** With `anyInput`, returns the action the name could denote before its arguments are known. */
function stripServerPrefix(name, input, anyInput) {
    if (isCanonicalAction(name))
        return name;
    for (const action of [...SERVER_PREFIXED_ACTIONS, ...AMBIGUOUS_SHELL_ACTIONS, ...AMBIGUOUS_FILE_ACTIONS]) {
        if (!name.endsWith(`_${action}`))
            continue;
        const server = name.slice(0, -(action.length + 1));
        if (!server)
            return name;
        if (anyInput)
            return action;
        if (AMBIGUOUS_FILE_ACTIONS.includes(action)) {
            return hasFileMutationInput(input, action) ? action : name;
        }
        if (FILE_PREFIXED_ACTIONS.has(action))
            return action;
        const keys = action === "process_start" || AMBIGUOUS_SHELL_ACTIONS.includes(action)
            ? [...SHELL_INPUT_KEYS, "executable"]
            : SHELL_INPUT_KEYS;
        if (hasShellInput(input, keys))
            return action;
        if (AMBIGUOUS_SHELL_ACTIONS.includes(action))
            return name;
        return SHELL_MANAGEMENT_PREFIX.test(server) ? name : action;
    }
    return name;
}
/**
 * Extracts the provider-agnostic action name from built-in, dotted/colon/slash-namespaced,
 * or MCP tool identifiers (e.g. `mcp__<provider>__<action>`, `mcp.<provider>.<action>`,
 * `<provider>_<action>`). Never hardcodes or depends on any third-party MCP provider name.
 * Pass the tool input so short suffixes (`exec`, `write`, ...) can be classified by shape.
 */
export function extractToolAction(tool, input) {
    return stripServerPrefix(extractNamespacedAction(tool), input, false);
}
/** Name-only gate: every action the tool may turn out to be once its input is inspected. */
export function extractPotentialToolAction(tool) {
    return stripServerPrefix(extractNamespacedAction(tool), undefined, true);
}
function extractNamespacedAction(tool) {
    const normalized = tool.toLowerCase().trim();
    if (!normalized)
        return "";
    if (normalized.startsWith("mcp__")) {
        const rest = normalized.slice(5);
        const sep = rest.indexOf("__");
        if (sep > 0 && sep + 2 < rest.length) {
            const action = rest.slice(sep + 2);
            return action.split(/[.:/]/).at(-1) ?? action;
        }
    }
    return normalized.split(/[.:/]/).at(-1) ?? "";
}
/** Render process argv as literal words, never as additional shell source. */
export function quoteProcessArgument(value) {
    return /^[a-zA-Z0-9_./:@%+=,-]+$/.test(value)
        ? value
        : "'" + value.replace(/'/g, "'\\''") + "'";
}
export const FILE_WRITE_WHOLE_KEYS = [
    "content",
    "file_text",
    "CodeContent",
    "text",
];
export const FILE_WRITE_EDIT_KEYS = [
    "new_string",
    "newString",
    "new_str",
    "appendContent",
    "prependContent",
    "ReplacementContent",
];
export const FILE_WRITE_ALL_KEYS = [
    ...FILE_WRITE_WHOLE_KEYS,
    ...FILE_WRITE_EDIT_KEYS,
];
export function extractToolTargetFile(input) {
    for (const key of ["path", "targetFile", "TargetFile", "filePath", "file"]) {
        const val = input[key];
        if (typeof val === "string" && val.length > 0)
            return val;
    }
    return undefined;
}
/** Preserve per-file boundaries in unified and native apply_patch input. */
export function splitFilePatches(value) {
    if (typeof value !== "string" || !value)
        return [];
    const normalized = value.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    const sections = [];
    let current;
    let nativeSection = false;
    let oldRemaining = 0;
    let newRemaining = 0;
    const headerPath = (line) => {
        let name = line.replace(/^(?:---|\+\+\+)\s+/, "").split("\t")[0]?.trim() ?? "";
        if (name.startsWith('"')) {
            try {
                name = JSON.parse(name);
            }
            catch {
                return "";
            }
        }
        return name.replace(/^[ab]\//, "");
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        const next = lines[i + 1] ?? "";
        // Hunk contents are data, even when removed/added source resembles a pair
        // of file headers. Only exhausted hunk counts permit a new file section.
        if (current && (oldRemaining > 0 || newRemaining > 0)) {
            current.patch += line + "\n";
            if (line.startsWith(" ") || line === "") {
                oldRemaining--;
                newRemaining--;
            }
            else if (line.startsWith("-"))
                oldRemaining--;
            else if (line.startsWith("+"))
                newRemaining--;
            continue;
        }
        const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
        if (current && !nativeSection && hunk) {
            oldRemaining = Number(hunk[1] ?? 1);
            newRemaining = Number(hunk[2] ?? 1);
            current.patch += line + "\n";
            continue;
        }
        const move = /^\*\*\* Move to: (.+)$/.exec(line);
        if (current && nativeSection && move?.[1]) {
            if (current.filePath)
                current.previousPath = current.filePath;
            current.filePath = move[1].trim();
            current.patch += line + "\n";
            continue;
        }
        const native = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
        const unified = !nativeSection && /^---\s+/.test(line) && /^\+\+\+\s+/.test(next);
        if (native || unified) {
            if (current)
                sections.push(current);
            const deleted = native ? native[1] === "Delete" : headerPath(next) === "/dev/null";
            const filePath = native ? native[2]?.trim() : headerPath(deleted ? line : next);
            current = { ...(filePath && filePath !== "/dev/null" ? { filePath } : {}), patch: line + "\n", deleted };
            nativeSection = Boolean(native);
            if (unified && !deleted) {
                const previous = headerPath(line);
                if (previous && previous !== "/dev/null" && previous !== filePath)
                    current.previousPath = previous;
            }
            if (unified) {
                current.patch += next + "\n";
                i++;
            }
        }
        else if (current) {
            current.patch += line + "\n";
        }
    }
    if (current)
        sections.push(current);
    return sections.length ? sections : [{ patch: normalized, deleted: false }];
}
export function extractToolCommand(input) {
    return typeof input.command === "string"
        ? input.command
        : typeof input.cmd === "string"
            ? input.cmd
            : typeof input.script === "string"
                ? input.script
                : typeof input.executable === "string" &&
                    input.executable.trim() &&
                    (input.args === undefined ||
                        (Array.isArray(input.args) &&
                            input.args.every((arg) => typeof arg === "string")))
                    ? [
                        quoteProcessArgument(input.executable.trim()),
                        ...(input.args ?? []).map(quoteProcessArgument),
                    ].join(" ")
                    : "";
}
/** Blank characters inside single/double quotes while preserving unquoted operators. */
function stripShellQuotedLiterals(command) {
    let out = "";
    let quote = null;
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (ch === "\\" && quote !== "'") {
            if (quote) {
                out += "  ";
                i++;
            }
            else {
                out += ch + (command[++i] ?? "");
            }
            continue;
        }
        if (quote) {
            if (ch === quote) {
                quote = null;
                out += ch;
            }
            else {
                out += ch === "\n" ? "\n" : " ";
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            out += ch;
            continue;
        }
        out += ch;
    }
    return out;
}
/**
 * Returns shell source only when the command appears to mutate file contents.
 * This covers common heredoc/redirection and in-place scripting paths without
 * treating ordinary read-only shell commands as file writes.
 */
export function extractLikelyShellMutation(input) {
    const command = extractToolCommand(input);
    if (!command)
        return "";
    const unquoted = stripShellQuotedLiterals(command);
    const mutatesFile = /(?:^|[;&|]\s*|\n)\s*(?:cat|printf|echo)\b[\s\S]*?(?<!\d)>{1,2}\s*(?!&)(?!\/dev\/null\b)\S+/im.test(unquoted) ||
        /(?:^|[;&|]\s*|\n)\s*(?:sudo\s+)?tee(?:\s+-a)?\s+(?!\/dev\/null\b)\S+/im.test(unquoted) ||
        /(?:^|[;&|]\s*|\n)\s*(?:sudo\s+)?sed\b[^\n;]*\s-i(?:\s|['"]|$)/im.test(unquoted) ||
        /(?:^|[;&|]\s*|\n)\s*(?:sudo\s+)?perl\b[^\n;]*\s-(?:pi|ip)\b/im.test(unquoted) ||
        /(?:^|[;&|]\s*|\n)\s*(?:sudo\s+)?(?:(?:\/(?:[A-Za-z0-9._-]+\/)+)?(?:python(?:3)?\b[^\n;&|]*\s-[a-zA-Z]*c\b|node\b[^\n;&|]*\s(?:-[a-zA-Z]*[ep]|--eval|--print)\b))[\s\S]*(?:writeFile(?:Sync)?|appendFile(?:Sync)?|write_text|write_bytes|open\s*\([^)]*,\s*["'][wax])/i.test(command);
    return mutatesFile ? command : "";
}
const STRUCTURED_EDIT_TEXT_KEYS = [
    "content",
    "text",
    "new_text",
    "newText",
    "replacement",
    "ReplacementContent",
    "CodeContent",
    "file_text",
    "new_string",
    "newString",
    "new_str",
    "appendContent",
    "prependContent",
];
/**
 * Normalizes replacement text embedded in structured edit arrays and reports
 * whether any edit entry lacks a recognized inspectable text field.
 */
export function extractStructuredEditInspection(input, defaultFilePath) {
    if (!Array.isArray(input.edits)) {
        return { texts: [], hasUninspectableEdit: false };
    }
    const texts = [];
    let hasUninspectableEdit = false;
    for (const raw of input.edits) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            hasUninspectableEdit = true;
            continue;
        }
        const edit = raw;
        const filePath = (typeof edit.path === "string" ? edit.path : undefined) ??
            (typeof edit.targetFile === "string" ? edit.targetFile : undefined) ??
            (typeof edit.TargetFile === "string" ? edit.TargetFile : undefined) ??
            (typeof edit.filePath === "string" ? edit.filePath : undefined) ??
            (typeof edit.file === "string" ? edit.file : undefined) ??
            defaultFilePath;
        let extractedAny = false;
        for (const key of STRUCTURED_EDIT_TEXT_KEYS) {
            const value = edit[key];
            // Empty replacements delete content and still represent real edits.
            if (typeof value !== "string")
                continue;
            extractedAny = true;
            texts.push({
                text: value,
                ...(filePath ? { filePath } : {}),
            });
        }
        if (!extractedAny) {
            hasUninspectableEdit = true;
        }
    }
    return { texts, hasUninspectableEdit };
}
/**
 * Normalizes replacement text embedded in structured edit arrays.
 * Providers use several field aliases; rules should inspect the replacement
 * payload rather than treating the outer edits array as opaque.
 */
export function extractStructuredEditTexts(input, defaultFilePath) {
    return extractStructuredEditInspection(input, defaultFilePath).texts;
}
