import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { extractLikelyShellMutation, extractStructuredEditTexts, splitFilePatches } from "../tool-input.js";
const NODE_BUILTINS = new Set(builtinModules
    .filter((name) => !name.startsWith("node:"))
    .map((name) => name.split("/")[0]));
const PYTHON_STDLIB = new Set([
    "__future__", "_thread", "abc", "argparse", "array", "ast", "asyncio",
    "atexit", "base64", "bdb", "binascii", "bisect", "builtins", "bz2",
    "calendar", "cmath", "cmd", "code", "codecs", "collections", "colorsys",
    "compileall", "concurrent", "configparser", "contextlib", "contextvars",
    "copy", "copyreg", "csv", "ctypes", "curses", "dataclasses", "datetime",
    "dbm", "decimal", "difflib", "dis", "doctest", "email", "encodings",
    "ensurepip", "enum", "errno", "faulthandler", "fcntl", "filecmp",
    "fileinput", "fnmatch", "fractions", "ftplib", "functools", "gc",
    "genericpath", "getopt", "getpass", "gettext", "glob", "graphlib", "grp",
    "gzip", "hashlib", "heapq", "hmac", "html", "http", "imaplib", "importlib",
    "inspect", "io", "ipaddress", "itertools", "json", "keyword", "linecache",
    "locale", "logging", "lzma", "mailbox", "marshal", "math", "mimetypes",
    "mmap", "modulefinder", "multiprocessing", "netrc", "numbers", "operator",
    "optparse", "os", "pathlib", "pdb", "pickle", "pickletools", "pkgutil",
    "platform", "plistlib", "poplib", "posixpath", "pprint", "profile", "pstats",
    "pty", "pwd", "py_compile", "pydoc", "queue", "quopri", "random", "re",
    "readline", "reprlib", "resource", "runpy", "sched", "secrets", "select",
    "selectors", "shelve", "shlex", "shutil", "signal", "site", "smtplib",
    "socket", "socketserver", "sqlite3", "ssl", "stat", "statistics", "string",
    "stringprep", "struct", "subprocess", "sys", "sysconfig", "syslog",
    "tarfile", "tempfile", "termios", "textwrap", "threading", "time", "timeit",
    "tkinter", "token", "tokenize", "tomllib", "trace", "traceback",
    "tracemalloc", "tty", "types", "typing", "unicodedata", "unittest",
    "urllib", "uuid", "venv", "warnings", "wave", "weakref", "webbrowser",
    "winreg", "wsgiref", "xml", "xmlrpc", "zipapp", "zipfile", "zipimport",
    "zlib", "zoneinfo",
]);
const PYTHON_IMPORT_TO_PACKAGE = {
    yaml: "pyyaml",
    PIL: "pillow",
    cv2: "opencv-python",
    sklearn: "scikit-learn",
    bs4: "beautifulsoup4",
    Crypto: "pycryptodome",
    dateutil: "python-dateutil",
    dotenv: "python-dotenv",
    jwt: "pyjwt",
    attr: "attrs",
};
const AMBIGUOUS_PYTHON_NAMESPACES = new Set([
    "google",
    "azure",
    "zope",
    "pkg_resources",
]);
const DEPS_CACHE = new Map();
const CACHE_TTL_MS = 5000;
const MAX_DEPS_CACHE_ENTRIES = 128;
function setDepsCache(key, value) {
    if (DEPS_CACHE.has(key))
        DEPS_CACHE.delete(key);
    DEPS_CACHE.set(key, value);
    while (DEPS_CACHE.size > MAX_DEPS_CACHE_ENTRIES) {
        const oldest = DEPS_CACHE.keys().next().value;
        if (oldest === undefined)
            break;
        DEPS_CACHE.delete(oldest);
    }
}
/** Cache only while the actual manifest files have not changed. */
function filesRevision(files) {
    return files.map((file) => {
        try {
            const stat = fs.statSync(file, { bigint: true });
            return `${file}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
        }
        catch {
            return `${file}:missing`;
        }
    }).join("|");
}
export function clearDeclaredDepsCache() {
    DEPS_CACHE.clear();
}
function normalizePackageName(value) {
    return value.trim().toLowerCase().replace(/[_.]+/g, "-");
}
const MAX_MANIFEST_FILE_BYTES = 512 * 1024;
function readManifestBounded(filePath, stopRoot, maxBytes = MAX_MANIFEST_FILE_BYTES) {
    let realFile;
    try {
        realFile = fs.realpathSync(path.resolve(filePath));
    }
    catch {
        return null;
    }
    if (stopRoot) {
        try {
            const realStop = fs.realpathSync(path.resolve(stopRoot));
            const rel = path.relative(realStop, realFile);
            if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
                return { rejected: true };
            }
        }
        catch {
            return { rejected: true };
        }
    }
    let fd;
    try {
        fd = fs.openSync(realFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > maxBytes) {
            return { rejected: true };
        }
        const buf = Buffer.alloc(stat.size);
        const bytesRead = stat.size > 0 ? fs.readSync(fd, buf, 0, stat.size, 0) : 0;
        return { text: buf.toString("utf8", 0, bytesRead) };
    }
    catch {
        return null;
    }
    finally {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            }
            catch { }
        }
    }
}
function nearestFile(directory, names, dynamicName, stopRoot) {
    let current = path.resolve(directory);
    let resolvedStop;
    if (stopRoot) {
        resolvedStop = path.resolve(stopRoot);
        const rel = path.relative(resolvedStop, current);
        if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
            return null;
        }
    }
    while (true) {
        for (const name of names) {
            const candidate = path.join(current, name);
            if (fs.existsSync(candidate))
                return { path: candidate, root: current };
        }
        if (dynamicName) {
            try {
                const matching = fs
                    .readdirSync(current)
                    .filter((name) => dynamicName.test(name))
                    .sort()[0];
                dynamicName.lastIndex = 0;
                if (matching) {
                    return { path: path.join(current, matching), root: current };
                }
            }
            catch {
                // Fail open when a directory cannot be inspected.
            }
        }
        if (resolvedStop && current === resolvedStop)
            return null;
        const parent = path.dirname(current);
        if (parent === current)
            return null;
        current = parent;
    }
}
function dependenciesFromPackage(pkg, productionOnly = false) {
    const deps = new Set();
    if (typeof pkg.name === "string" && pkg.name.trim()) {
        deps.add(pkg.name.trim());
    }
    for (const section of [
        pkg.dependencies,
        productionOnly ? undefined : pkg.devDependencies,
        pkg.peerDependencies,
        pkg.optionalDependencies,
    ]) {
        if (!section || typeof section !== "object" || Array.isArray(section))
            continue;
        for (const key of Object.keys(section)) {
            deps.add(key);
        }
    }
    return deps;
}
function loadNodeDependencies(directory, productionOnly = false, stopRoot) {
    const resolvedDir = path.resolve(directory);
    const cacheKey = `node:${productionOnly ? "production:" : ""}${resolvedDir}:${stopRoot ? path.resolve(stopRoot) : ""}`;
    const manifest = nearestFile(resolvedDir, ["package.json"], undefined, stopRoot);
    if (!manifest)
        return null;
    const files = [manifest.path];
    const revision = filesRevision(files);
    const cached = DEPS_CACHE.get(cacheKey);
    const now = Date.now();
    if (cached && cached.manifestPath === manifest.path && cached.revision === revision &&
        now - cached.timestamp < CACHE_TTL_MS)
        return cached.deps;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const pkg = JSON.parse(read.text);
        const result = pkg && typeof pkg === "object" && !Array.isArray(pkg)
            ? dependenciesFromPackage(pkg, productionOnly) : null;
        setDepsCache(cacheKey, { timestamp: now, deps: result, manifestPath: manifest.path, revision, files });
        return result;
    }
    catch {
        DEPS_CACHE.delete(cacheKey);
        return null;
    }
}
function parseRequirementName(line) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#"))
        return "";
    const editable = /^(?:-e|--editable)(?:\s+|=)/i.exec(trimmed);
    if (editable)
        trimmed = trimmed.slice(editable[0].length).trim();
    if (!trimmed || trimmed.startsWith("-"))
        return "";
    if (/^(?:(?:git|hg|svn|bzr)\+|(?:https?|file|ssh):\/\/)/i.test(trimmed)) {
        // Legacy pip VCS requirements may declare the actual distribution with
        // #egg=package. A URL without a usable name must not invent a dependency
        // called "git", "file", "ssh", etc.
        const fragment = trimmed.split("#", 2)[1] ?? "";
        const egg = /(?:^|&)egg=([A-Za-z0-9_.-]+)(?=[&\s]|$)/i.exec(fragment)?.[1];
        return egg ? normalizePackageName(egg) : "";
    }
    if (editable)
        return "";
    const requirement = trimmed.split("#", 1)[0] ?? "";
    const match = /^([A-Za-z0-9_.-]+)/.exec(requirement.trim());
    const name = match?.[1];
    return name ? normalizePackageName(name) : "";
}
const MAX_REQUIREMENTS_FILE_BYTES = 256 * 1024;
const MAX_REQUIREMENTS_TOTAL_BYTES = 1024 * 1024;
const MAX_REQUIREMENTS_DEPTH = 8;
const MAX_REQUIREMENTS_FILES = 32;
function parseRequirementsFile(filePath, root, seen = new Set(), budget = {
    bytes: 0,
    files: 0,
    depth: 0,
    truncated: false,
}) {
    const deps = new Set();
    if (budget.depth > MAX_REQUIREMENTS_DEPTH || budget.files >= MAX_REQUIREMENTS_FILES) {
        budget.truncated = true;
        return deps;
    }
    let realRoot;
    let realFile;
    try {
        realRoot = fs.realpathSync(path.resolve(root));
        realFile = fs.realpathSync(path.resolve(filePath));
    }
    catch {
        return deps;
    }
    const relative = path.relative(realRoot, realFile);
    if (seen.has(realFile) ||
        relative === ".." ||
        relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative)) {
        return deps;
    }
    seen.add(realFile);
    let text = "";
    let fd;
    try {
        fd = fs.openSync(realFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() ||
            stat.size > MAX_REQUIREMENTS_FILE_BYTES ||
            budget.bytes + stat.size > MAX_REQUIREMENTS_TOTAL_BYTES) {
            budget.truncated = true;
            return deps;
        }
        const buffer = Buffer.alloc(stat.size);
        const bytesRead = stat.size > 0 ? fs.readSync(fd, buffer, 0, stat.size, 0) : 0;
        budget.bytes += bytesRead;
        budget.files += 1;
        text = buffer.toString("utf8", 0, bytesRead);
    }
    catch {
        return deps;
    }
    finally {
        if (fd !== undefined) {
            try {
                fs.closeSync(fd);
            }
            catch { }
        }
    }
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        const include = /^(?:-r|--requirement)\s+(.+)$/i.exec(line)?.[1]?.trim();
        if (include) {
            const nested = path.resolve(path.dirname(realFile), include);
            const childBudget = {
                bytes: budget.bytes,
                files: budget.files,
                depth: budget.depth + 1,
                truncated: budget.truncated,
            };
            for (const dep of parseRequirementsFile(nested, realRoot, seen, childBudget)) {
                deps.add(dep);
            }
            budget.bytes = childBudget.bytes;
            budget.files = childBudget.files;
            budget.truncated = childBudget.truncated;
            continue;
        }
        const name = parseRequirementName(line);
        if (name)
            deps.add(name);
    }
    return deps;
}
/**
 * Parse a TOML string array without confusing brackets in quoted PEP 508
 * extras (for example fastapi[all]) with the array's closing bracket.
 * An incomplete array provides no authoritative dependency evidence.
 */
function readTomlDependencyArray(text, start) {
    const entries = [];
    let quote = null;
    let value = "";
    for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (quote) {
            if (quote === '"' && char === "\\" && index + 1 < text.length) {
                value += text[++index];
            }
            else if (char === quote) {
                entries.push(value);
                value = "";
                quote = null;
            }
            else {
                value += char;
            }
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
        }
        else if (char === "#") {
            while (index < text.length && text[index] !== "\n")
                index++;
        }
        else if (char === "]") {
            return entries;
        }
    }
    return [];
}
function parsePythonManifest(text, fileName) {
    const deps = new Set();
    if (fileName.startsWith("requirements")) {
        for (const line of text.split(/\r?\n/)) {
            const name = parseRequirementName(line);
            if (name)
                deps.add(name);
        }
        return deps;
    }
    // PEP 621 / uv style arrays, including extras such as "fastapi[all]".
    for (const arrayMatch of text.matchAll(/(?:^|\n)\s*(?:dependencies|dev-dependencies)\s*=\s*\[/g)) {
        const start = (arrayMatch.index ?? 0) + arrayMatch[0].length;
        for (const requirement of readTomlDependencyArray(text, start)) {
            const name = parseRequirementName(requirement);
            if (name)
                deps.add(name);
        }
    }
    // Poetry dependency tables and PEP 621 optional-dependency groups.
    let table = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (/^\[tool\.poetry\.(?:group\.[^.]+\.)?dependencies\]$/.test(line)) {
            table = "poetry";
            continue;
        }
        if (/^\[project\.optional-dependencies\]$/.test(line)) {
            table = "optional";
            continue;
        }
        if (/^\[.*\]$/.test(line)) {
            table = null;
            continue;
        }
        if (table === "poetry") {
            const key = /^["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(line)?.[1];
            if (key && key.toLowerCase() !== "python") {
                deps.add(normalizePackageName(key));
            }
            continue;
        }
        if (table === "optional") {
            for (const quoteMatch of line.matchAll(/["']([^"']+)["']/g)) {
                const name = parseRequirementName(quoteMatch[1] ?? "");
                if (name)
                    deps.add(name);
            }
        }
    }
    return deps;
}
function loadPythonDependencies(directory, stopRoot) {
    const resolvedDir = path.resolve(directory);
    const manifest = nearestFile(resolvedDir, ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "requirements.in"], /^requirements(?:[-_.][A-Za-z0-9_-]+)?\.txt$/i, stopRoot);
    if (!manifest)
        return null;
    const cacheKey = `python:${manifest.root}:${stopRoot ? path.resolve(stopRoot) : ""}`;
    const cached = DEPS_CACHE.get(cacheKey);
    const now = Date.now();
    if (cached?.deps && cached.manifestPath === manifest.path &&
        cached.revision === filesRevision(cached.files) &&
        now - cached.timestamp < CACHE_TTL_MS) {
        return { deps: cached.deps, root: manifest.root };
    }
    try {
        const deps = new Set();
        const pyproject = path.join(manifest.root, "pyproject.toml");
        const files = [manifest.root, pyproject];
        if (fs.existsSync(pyproject)) {
            const pyRead = readManifestBounded(pyproject, stopRoot ?? manifest.root, MAX_REQUIREMENTS_FILE_BYTES);
            if (!pyRead || "rejected" in pyRead) {
                return null;
            }
            for (const dep of parsePythonManifest(pyRead.text, "pyproject.toml")) {
                deps.add(dep);
            }
        }
        const requirementFiles = fs.readdirSync(manifest.root)
            .filter((name) => /^requirements(?:[-_.][A-Za-z0-9_-]+)?\.txt$/i.test(name) ||
            name === "requirements.in").sort();
        const seen = new Set();
        const sharedBudget = { bytes: 0, files: 0, depth: 0, truncated: false };
        for (const name of requirementFiles) {
            for (const dep of parseRequirementsFile(path.join(manifest.root, name), manifest.root, seen, sharedBudget))
                deps.add(dep);
        }
        if (sharedBudget.truncated) {
            return null;
        }
        files.push(...seen);
        setDepsCache(cacheKey, {
            timestamp: now, deps, manifestPath: manifest.path,
            revision: filesRevision(files), files,
        });
        return { deps, root: manifest.root };
    }
    catch {
        DEPS_CACHE.delete(cacheKey);
        return null;
    }
}
function loadGoManifest(directory, stopRoot) {
    const manifest = nearestFile(directory, ["go.mod"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const ownModule = /^\s*module\s+([^\s]+)\s*$/m.exec(text)?.[1] ?? "";
        const modules = new Set();
        for (const match of text.matchAll(/^\s*require\s+([^\s()]+)\s+v?[^\s]+/gm)) {
            const moduleName = match[1];
            if (moduleName)
                modules.add(moduleName);
        }
        // go.mod commonly has separate direct and indirect require blocks.
        // Inspect every block, not only the first one.
        for (const block of text.matchAll(/(?:^|\n)\s*require\s*\(([\s\S]*?)\)/g)) {
            const body = block[1];
            if (body === undefined)
                continue;
            for (const line of body.split(/\r?\n/)) {
                const mod = /^\s*([^\s/][^\s]*)\s+v?[^\s]+/.exec(line)?.[1];
                if (mod)
                    modules.add(mod);
            }
        }
        return { modules, ownModule, root: manifest.root };
    }
    catch {
        return null;
    }
}
function loadRustDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, ["Cargo.toml"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const deps = new Set();
        let inDeps = false;
        let inPackage = false;
        let ownCrate = "";
        for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (line === "[package]") {
                inPackage = true;
                inDeps = false;
                continue;
            }
            if (/^\[(?:(?:dependencies|dev-dependencies|build-dependencies|workspace\.dependencies)|target\..+\.(?:dependencies|dev-dependencies|build-dependencies))\]$/.test(line)) {
                inPackage = false;
                inDeps = true;
                continue;
            }
            if (/^\[.*\]$/.test(line)) {
                inPackage = false;
                inDeps = false;
                continue;
            }
            if (!line || line.startsWith("#"))
                continue;
            if (inPackage && !ownCrate) {
                const packageName = /^name\s*=\s*["']([^"']+)["']\s*$/.exec(line)?.[1];
                if (packageName)
                    ownCrate = packageName.replace(/-/g, "_");
            }
            if (!inDeps)
                continue;
            const key = /^["']?([A-Za-z0-9_-]+)["']?\s*=/.exec(line)?.[1];
            if (key)
                deps.add(key.replace(/-/g, "_"));
        }
        return { deps, root: manifest.root, ownCrate };
    }
    catch {
        return null;
    }
}
const PHP_BUILTIN_NAMESPACES = new Set([
    "stdclass", "datetime", "datetimeimmutable", "datetimezone", "dateinterval", "dateperiod",
    "exception", "error", "typeerror", "parseerror", "argumentcounterror", "arithmeticerror", "divisionbyzeroerror",
    "throwable", "pdo", "pdostatement", "pdoexception", "mysqli", "curlhandle", "curlsharehandle",
    "splfileinfo", "splfileobject", "spltempfileobject", "arrayobject", "arrayiterator", "splstack", "splqueue",
    "generator", "closure", "fiber", "reflectionclass", "reflectionfunction", "reflectionmethod", "reflectionproperty",
    "domdocument", "simplexmlelement", "xmlreader", "xmlwriter", "ziparchive", "intlchar", "transliterator",
    "numberformatter", "collator", "intldateformatter", "soapclient", "soapserver", "soapfault"
]);
function loadComposerDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, ["composer.json"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const json = JSON.parse(text);
        const deps = new Set();
        const vendorRoots = new Set();
        for (const section of [json.require, json["require-dev"]]) {
            if (section && typeof section === "object" && !Array.isArray(section)) {
                for (const pkg of Object.keys(section)) {
                    const lower = pkg.toLowerCase();
                    deps.add(lower);
                    const vendor = lower.split("/")[0];
                    if (vendor)
                        vendorRoots.add(vendor);
                }
            }
        }
        const autoload = json.autoload;
        const autoloadDev = json["autoload-dev"];
        for (const al of [autoload, autoloadDev]) {
            if (al && typeof al === "object") {
                for (const psr of ["psr-4", "psr-0"]) {
                    const map = al[psr];
                    if (map && typeof map === "object") {
                        for (const ns of Object.keys(map)) {
                            const rootNs = ns.replace(/\\.*$/, "").toLowerCase();
                            if (rootNs)
                                vendorRoots.add(rootNs);
                        }
                    }
                }
            }
        }
        return { deps, vendorRoots, root: manifest.root };
    }
    catch {
        return null;
    }
}
function extractPhpImports(code) {
    const mask = buildJsCodeMask(code);
    const imports = [];
    const regex = /(?:^|\n)\s*use\s+(?:function\s+|const\s+)?([A-Za-z0-9_\\]+)/g;
    let match = regex.exec(code);
    while (match !== null) {
        if (mask[match.index] === 1 && match[1]) {
            const trimmed = match[1].trim().replace(/^\\+/, "");
            if (trimmed)
                imports.push(trimmed);
        }
        match = regex.exec(code);
    }
    return imports;
}
const CSHARP_BUILTIN_NAMESPACES = new Set([
    "system", "microsoft", "windows"
]);
function loadCSharpDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, [], /\.csproj$/i, stopRoot) ??
        nearestFile(directory, ["Directory.Packages.props"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const deps = new Set();
        for (const match of text.matchAll(/<PackageReference\s+[^>]*Include=["']([^"']+)["']/gi)) {
            if (match[1])
                deps.add(match[1].toLowerCase());
        }
        for (const match of text.matchAll(/<(?:RootNamespace|AssemblyName)>([^<]+)<\/(?:RootNamespace|AssemblyName)>/gi)) {
            const ownNs = match[1]?.trim().toLowerCase();
            if (ownNs)
                deps.add(ownNs);
        }
        if (/\.csproj$/i.test(manifest.path)) {
            const projectStem = path.basename(manifest.path).replace(/\.csproj$/i, "").toLowerCase();
            if (projectStem)
                deps.add(projectStem);
        }
        if (manifest.path.endsWith("Directory.Packages.props")) {
            for (const match of text.matchAll(/<PackageVersion\s+[^>]*Include=["']([^"']+)["']/gi)) {
                if (match[1])
                    deps.add(match[1].toLowerCase());
            }
        }
        return { deps, root: manifest.root };
    }
    catch {
        return null;
    }
}
function extractCSharpUsings(code) {
    const mask = buildJsCodeMask(code);
    const usings = [];
    const regex = /(?:^|\n)\s*using\s+(?:static\s+)?([A-Za-z0-9_.]+)\s*;/g;
    let match = regex.exec(code);
    while (match !== null) {
        if (mask[match.index] === 1 && match[1]) {
            const trimmed = match[1].trim();
            if (trimmed)
                usings.push(trimmed);
        }
        match = regex.exec(code);
    }
    return usings;
}
const JVM_BUILTIN_ROOTS = new Set([
    "java", "javax", "jakarta", "kotlin", "kotlinx", "android", "androidx", "sun", "com.sun", "org.w3c", "org.xml"
]);
function loadJvmDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, ["pom.xml", "build.gradle", "build.gradle.kts"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const deps = new Set();
        if (manifest.path.endsWith("pom.xml")) {
            for (const match of text.matchAll(/<groupId>([^<]+)<\/groupId>/g)) {
                if (match[1])
                    deps.add(match[1].trim().toLowerCase());
            }
            for (const match of text.matchAll(/<artifactId>([^<]+)<\/artifactId>/g)) {
                if (match[1])
                    deps.add(match[1].trim().toLowerCase());
            }
        }
        else {
            for (const match of text.matchAll(/^\s*group\s*(?:=\s*|\s+)["']([A-Za-z0-9_.-]+)["']/gm)) {
                if (match[1])
                    deps.add(match[1].toLowerCase());
            }
            for (const match of text.matchAll(/["']([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+)(?::[^"']*)?["']/g)) {
                if (match[1])
                    deps.add(match[1].toLowerCase());
                if (match[2])
                    deps.add(match[2].toLowerCase());
            }
        }
        return { deps, root: manifest.root };
    }
    catch {
        return null;
    }
}
function extractJvmImports(code) {
    const mask = buildJsCodeMask(code);
    const imports = [];
    const regex = /(?:^|\n)\s*import\s+(?:static\s+)?([A-Za-z0-9_.]+)\s*;?/g;
    let match = regex.exec(code);
    while (match !== null) {
        if (mask[match.index] === 1 && match[1]) {
            const trimmed = match[1].trim();
            if (trimmed)
                imports.push(trimmed);
        }
        match = regex.exec(code);
    }
    return imports;
}
const RUBY_STDLIB = new Set([
    "json", "net/http", "net/https", "uri", "fileutils", "pathname", "time", "date", "openssl", "yaml",
    "benchmark", "csv", "digest", "logger", "tempfile", "securerandom", "socket", "stringio", "optparse",
    "base64", "cgi", "erb", "forwardable", "ostruct", "set", "strscan", "timeout", "zlib", "delegate",
    "singleton", "observer", "prettyprint", "pp", "pstore", "resolv", "shellwords", "tsort", "weakref"
]);
function loadRubyDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, ["Gemfile"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const deps = new Set();
        for (const match of text.matchAll(/^\s*gem\s+["']([A-Za-z0-9_-]+)["']/gm)) {
            if (match[1])
                deps.add(match[1].toLowerCase());
        }
        return { deps, root: manifest.root };
    }
    catch {
        return null;
    }
}
function extractRubyRequires(code) {
    const requires = [];
    for (const rawLine of code.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, "").trim();
        const match = /^\s*(?:require|require_relative)\s+["']([^"']+)["']/.exec(line);
        if (match?.[1]) {
            requires.push(match[1].trim());
        }
    }
    return requires;
}
const DART_BUILTIN = new Set([
    "flutter", "flutter_test", "flutter_web_plugins"
]);
function loadDartDependencies(directory, stopRoot) {
    const manifest = nearestFile(directory, ["pubspec.yaml"], undefined, stopRoot);
    if (!manifest)
        return null;
    try {
        const read = readManifestBounded(manifest.path, stopRoot);
        if (!read || "rejected" in read)
            return null;
        const text = read.text;
        const deps = new Set();
        let ownPackage = "";
        let inDeps = false;
        for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (/^name:\s*([A-Za-z0-9_]+)/.test(line)) {
                ownPackage = RegExp.$1.toLowerCase();
                continue;
            }
            if (/^(?:dependencies|dev_dependencies):/.test(line)) {
                inDeps = true;
                continue;
            }
            if (/^[a-zA-Z0-9_-]+:/.test(line) && !rawLine.startsWith(" ") && !rawLine.startsWith("\t")) {
                inDeps = false;
                continue;
            }
            if (inDeps) {
                if (rawLine.startsWith("  ") && !rawLine.startsWith("    ")) {
                    const pkgMatch = /^\s*([A-Za-z0-9_]+)\s*:/.exec(rawLine);
                    if (pkgMatch?.[1])
                        deps.add(pkgMatch[1].toLowerCase());
                }
            }
        }
        return { deps, ownPackage, root: manifest.root };
    }
    catch {
        return null;
    }
}
function extractDartImports(code) {
    const mask = buildJsCodeMask(code);
    const imports = [];
    const regex = /(?:^|\n)\s*import\s+['"]package:([A-Za-z0-9_]+)\/[^'"]+['"]/g;
    let match = regex.exec(code);
    while (match !== null) {
        if (mask[match.index] === 1 && match[1]) {
            imports.push(match[1]);
        }
        match = regex.exec(code);
    }
    return imports;
}
export function isHallucinatedOrSuspiciousPackage(ecosystemOrName, name) {
    const ecosystem = name !== undefined ? ecosystemOrName.toLowerCase() : "npm";
    const packageName = name !== undefined ? name : ecosystemOrName;
    const trimmed = packageName.trim();
    if (!trimmed)
        return false;
    if (/(?:-official|-security-patch|-security-update|-fixed-version|-patched-release)$/i.test(trimmed)) {
        return true;
    }
    if (/\s/.test(trimmed))
        return true;
    if (ecosystem === "npm" && !trimmed.startsWith("@") && /[A-Z]/.test(trimmed)) {
        return true;
    }
    return false;
}
function getNodePackageName(importPath) {
    if (/^(?:node|bun|data|file|https?|blob|virtual):/i.test(importPath) ||
        importPath.startsWith("#")) {
        return "";
    }
    if (importPath.startsWith(".") ||
        importPath.startsWith("/") ||
        importPath.startsWith("~") ||
        importPath.startsWith("@/") ||
        importPath.startsWith("$")) {
        return "";
    }
    if (importPath.startsWith("@")) {
        return importPath.split("/").slice(0, 2).join("/");
    }
    return importPath.split("/")[0] ?? "";
}
const JS_IMPORT_REGEXES = [
    /\bimport\s+(?:[\w*$\s{},]+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+[\w*$\s{},]+from\s+["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];
function buildJsCodeMask(code, nestedBlockComments = false, rustRawStrings = false) {
    // 0 = comment, 1 = executable code, 2 = quoted string/template.
    // Import scanners use the match start to reject examples embedded in
    // comments/strings; Go import blocks additionally distinguish real quoted
    // import paths (2) from quoted text inside comments (0).
    const mask = new Uint8Array(code.length);
    mask.fill(1);
    let i = 0;
    while (i < code.length) {
        const ch = code[i];
        const next = code[i + 1];
        if (rustRawStrings) {
            const previous = code[i - 1];
            const tokenBoundary = i === 0 || !/[A-Za-z0-9_]/.test(previous ?? "");
            const prefixLength = tokenBoundary && ch === "r"
                ? 1
                : tokenBoundary && ch === "b" && next === "r"
                    ? 2
                    : 0;
            if (prefixLength > 0) {
                let cursor = i + prefixLength;
                let hashes = 0;
                while (code[cursor] === "#") {
                    hashes++;
                    cursor++;
                }
                if (code[cursor] === '"') {
                    const start = i;
                    const closing = '"' + "#".repeat(hashes);
                    const end = code.indexOf(closing, cursor + 1);
                    i = end === -1 ? code.length : end + closing.length;
                    mask.fill(2, start, i);
                    continue;
                }
            }
        }
        if (ch === "/" && next === "/") {
            const start = i;
            i += 2;
            while (i < code.length && code[i] !== "\n")
                i++;
            mask.fill(0, start, i);
            continue;
        }
        if (ch === "/" && next === "*") {
            const start = i;
            let depth = 1;
            i += 2;
            while (i < code.length && depth > 0) {
                if (nestedBlockComments &&
                    code[i] === "/" &&
                    code[i + 1] === "*") {
                    depth++;
                    i += 2;
                    continue;
                }
                if (code[i] === "*" && code[i + 1] === "/") {
                    depth--;
                    i += 2;
                    continue;
                }
                i++;
            }
            mask.fill(0, start, Math.min(i, code.length));
            continue;
        }
        if (!rustRawStrings &&
            ch === "/" &&
            next !== "/" &&
            next !== "*" &&
            /(?:^|[=(:,!&|?;{[\n]|\breturn|\bcase|\bthrow)\s*$/.test(code.slice(Math.max(0, i - 30), i))) {
            const start = i++;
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
            mask.fill(2, start, Math.min(i, code.length));
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            // Rust lifetimes ('a, 'static, '_) are NOT character/string literals.
            if (rustRawStrings && ch === "'") {
                const afterQuote = code.slice(i + 1);
                const lifetimeMatch = /^([A-Za-z_][A-Za-z0-9_]*)(?!')/.exec(afterQuote);
                if (lifetimeMatch) {
                    i += 1 + lifetimeMatch[1].length;
                    continue;
                }
            }
            const quote = ch;
            if (!rustRawStrings && quote === "`") {
                const scanTemplateLiteral = (nesting = 0) => {
                    let chunkStart = i;
                    i++;
                    while (i < code.length) {
                        if (code[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (code[i] === "`") {
                            i++;
                            mask.fill(2, chunkStart, Math.min(i, code.length));
                            return;
                        }
                        if (code[i] === "$" && code[i + 1] === "{") {
                            mask.fill(2, chunkStart, i + 2);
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
                                    if (depth === 0) {
                                        mask[i] = 2;
                                        i++;
                                        break;
                                    }
                                    i++;
                                }
                                else if (inner === "'" || inner === '"') {
                                    const innerQuote = inner;
                                    const strStart = i++;
                                    while (i < code.length) {
                                        if (code[i] === "\\") {
                                            i += 2;
                                            continue;
                                        }
                                        if (code[i] === innerQuote) {
                                            i++;
                                            break;
                                        }
                                        i++;
                                    }
                                    mask.fill(2, strStart, Math.min(i, code.length));
                                }
                                else if (inner === "/" && code[i + 1] === "/") {
                                    const cStart = i;
                                    i += 2;
                                    while (i < code.length && code[i] !== "\n")
                                        i++;
                                    mask.fill(0, cStart, i);
                                }
                                else if (inner === "/" && code[i + 1] === "*") {
                                    const cStart = i;
                                    i += 2;
                                    while (i < code.length && !(code[i] === "*" && code[i + 1] === "/"))
                                        i++;
                                    if (i < code.length)
                                        i += 2;
                                    mask.fill(0, cStart, Math.min(i, code.length));
                                }
                                else if (inner === "/" &&
                                    code[i + 1] !== "/" &&
                                    code[i + 1] !== "*" &&
                                    /(?:^|[=(:,!&|?;{[\n]|\breturn|\bcase|\bthrow)\s*$/.test(code.slice(Math.max(0, i - 30), i))) {
                                    const reStart = i++;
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
                                    mask.fill(2, reStart, Math.min(i, code.length));
                                }
                                else if (inner === "`" && nesting < 16) {
                                    scanTemplateLiteral(nesting + 1);
                                }
                                else {
                                    i++;
                                }
                            }
                            chunkStart = i;
                            continue;
                        }
                        i++;
                    }
                    mask.fill(2, chunkStart, code.length);
                };
                scanTemplateLiteral();
                continue;
            }
            const start = i;
            i++;
            while (i < code.length) {
                if (code[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (code[i] === quote) {
                    i++;
                    mask.fill(2, start, Math.min(i, code.length));
                    break;
                }
                i++;
            }
            if (i >= code.length && mask[start] === 1) {
                mask.fill(2, start, code.length);
            }
            continue;
        }
        i++;
    }
    return mask;
}
function extractJsImports(code) {
    const imports = [];
    const mask = buildJsCodeMask(code);
    // Preserve offsets and import strings while allowing comments between bindings.
    const executable = code.split("").map((char, index) => mask[index] === 0 ? " " : char).join("");
    for (const regex of JS_IMPORT_REGEXES) {
        regex.lastIndex = 0;
        let match = regex.exec(executable);
        while (match !== null) {
            if (mask[match.index] === 1 && match[1]) {
                const statement = match[0];
                const named = /^(?:import|export)\s*\{([^}]*)\}\s*from\b/.exec(statement)?.[1];
                const specifiers = named?.split(",").map((item) => item.trim()).filter(Boolean);
                const typeOnly = /^(?:import|export)\s+type\s+(?:[{*]|(?!from\b)[\w$]+\s+from\b)/.test(statement) ||
                    (specifiers !== undefined && specifiers.length > 0 &&
                        specifiers.every((item) => /^type\s+\w+(?:\s+as\s+\w+)?$/.test(item)));
                imports.push({ path: match[1], typeOnly });
            }
            match = regex.exec(executable);
        }
    }
    return imports;
}
function maskPythonNonCode(code) {
    const chars = [...code];
    let i = 0;
    const blank = (start, end) => {
        for (let j = start; j < end; j++) {
            if (chars[j] !== "\n" && chars[j] !== "\r")
                chars[j] = " ";
        }
    };
    while (i < chars.length) {
        const ch = chars[i];
        if (ch === "#") {
            const start = i;
            while (i < chars.length && chars[i] !== "\n")
                i++;
            blank(start, i);
            continue;
        }
        if (ch === "'" || ch === '"') {
            const quote = ch;
            const triple = chars[i + 1] === quote && chars[i + 2] === quote;
            const start = i;
            i += triple ? 3 : 1;
            while (i < chars.length) {
                if (chars[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (triple &&
                    chars[i] === quote &&
                    chars[i + 1] === quote &&
                    chars[i + 2] === quote) {
                    i += 3;
                    break;
                }
                if (!triple && chars[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            blank(start, Math.min(i, chars.length));
            continue;
        }
        i++;
    }
    return chars.join("");
}
function extractPythonImports(code) {
    const imports = [];
    const executable = maskPythonNonCode(code);
    for (const rawLine of executable.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line)
            continue;
        const from = /^from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line)?.[1];
        if (from && !from.startsWith(".")) {
            const moduleName = from.split(".")[0];
            if (moduleName)
                imports.push(moduleName);
            continue;
        }
        const direct = /^import\s+(.+)$/.exec(line)?.[1];
        if (!direct)
            continue;
        for (const item of direct.split(",")) {
            const importHead = item.trim().split(/\s+as\s+/i)[0] ?? "";
            const name = importHead.split(".")[0] ?? "";
            if (name && /^[A-Za-z_]\w*$/.test(name))
                imports.push(name);
        }
    }
    return imports;
}
function extractGoImports(code) {
    const imports = [];
    const mask = buildJsCodeMask(code);
    for (const match of code.matchAll(/\bimport\s+(?:(?:[A-Za-z_][\w]*|\.)\s+)?(?:"([^"]+)"|`([^`]+)`)/g)) {
        const start = match.index;
        if (start === undefined || mask[start] !== 1)
            continue;
        const importPath = match[1] ?? match[2];
        if (importPath)
            imports.push(importPath);
    }
    const blockPattern = /\bimport\s*\(/g;
    let block = blockPattern.exec(code);
    while (block !== null) {
        const blockStart = block.index;
        if (mask[blockStart] !== 1) {
            block = blockPattern.exec(code);
            continue;
        }
        const openParen = code.indexOf("(", blockStart);
        let closeParen = -1;
        for (let index = openParen + 1; index < code.length; index++) {
            if (code[index] === ")" && mask[index] === 1) {
                closeParen = index;
                break;
            }
        }
        if (closeParen === -1)
            break;
        const bodyStart = openParen + 1;
        const body = code.slice(bodyStart, closeParen);
        for (const match of body.matchAll(/(?:"([^"]+)"|`([^`]+)`)/g)) {
            const relative = match.index;
            if (relative === undefined || mask[bodyStart + relative] !== 2)
                continue;
            const importPath = match[1] ?? match[2];
            if (importPath)
                imports.push(importPath);
        }
        blockPattern.lastIndex = closeParen + 1;
        block = blockPattern.exec(code);
    }
    return imports;
}
function extractRustCrates(code) {
    const crates = new Set();
    const mask = buildJsCodeMask(code, true, true);
    for (const match of code.matchAll(/\bextern\s+crate\s+([A-Za-z_][\w]*)\s*;/g)) {
        const start = match.index;
        if (start === undefined || mask[start] !== 1)
            continue;
        const crate = match[1];
        if (crate)
            crates.add(crate);
    }
    for (const match of code.matchAll(/(?:^|[;\n{])\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+([A-Za-z_][\w]*)::/g)) {
        const matchStart = match.index;
        if (matchStart === undefined)
            continue;
        const useOffset = match[0].search(/\buse\b/);
        const start = useOffset < 0 ? -1 : matchStart + useOffset;
        if (start < 0 || mask[start] !== 1)
            continue;
        const crate = match[1];
        if (crate)
            crates.add(crate);
    }
    return [...crates];
}
function localPythonModuleExists(root, moduleName) {
    if ([
        path.join(root, `${moduleName}.py`),
        path.join(root, moduleName, "__init__.py"),
        path.join(root, "src", `${moduleName}.py`),
        path.join(root, "src", moduleName, "__init__.py"),
    ].some((candidate) => fs.existsSync(candidate))) {
        return true;
    }
    // PEP 420 namespace packages are importable without __init__.py.
    return [path.join(root, moduleName), path.join(root, "src", moduleName)]
        .some((candidate) => {
        try {
            return fs.statSync(candidate).isDirectory();
        }
        catch {
            return false;
        }
    });
}
function localRustModuleExists(root, crateName) {
    return [
        path.join(root, "src", `${crateName}.rs`),
        path.join(root, "src", crateName, "mod.rs"),
    ].some((candidate) => fs.existsSync(candidate));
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
function extractFilePathFromPatch(patch) {
    if (typeof patch !== "string")
        return undefined;
    const match = patch.match(/\+\+\+\s+(?:b\/)?([^\s\t\n]+)/);
    return match && match[1] !== "/dev/null" ? match[1] : undefined;
}
function resolveTargetFile(input) {
    const patch = input.patchText ?? input.patch;
    return (input.path ??
        input.targetFile ??
        input.TargetFile ??
        input.filePath ??
        input.file ??
        extractFilePathFromPatch(patch));
}
function targetDirectory(targetFile, sessionDirectory) {
    const root = path.resolve(sessionDirectory);
    const target = targetFile ? path.resolve(root, targetFile) : root;
    const scoped = path.relative(root, target);
    if (scoped === ".." ||
        scoped.startsWith(".." + path.sep) ||
        path.isAbsolute(scoped)) {
        return null;
    }
    let realRoot;
    try {
        realRoot = fs.realpathSync(root);
    }
    catch {
        return null;
    }
    const directory = targetFile ? path.dirname(target) : target;
    let probe = directory;
    while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe)
            return null;
        probe = parent;
    }
    try {
        const realProbe = fs.realpathSync(probe);
        const realRelative = path.relative(realRoot, realProbe);
        if (realRelative === ".." ||
            realRelative.startsWith(".." + path.sep) ||
            path.isAbsolute(realRelative)) {
            return null;
        }
    }
    catch {
        return null;
    }
    return directory;
}
function extensionOf(targetFile) {
    return targetFile ? path.extname(targetFile).toLowerCase() : "";
}
/** File role is a bounded convention check, not a bundler or reachability analysis. */
function isDevelopmentNodeFile(targetFile) {
    const normalized = targetFile.replace(/\\/g, "/");
    return /(?:^|\/)(?:tests?|__tests__|__mocks__|scripts|tools)(?:\/|$)/i.test(normalized) ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized) ||
        /\.d\.[cm]?ts$/i.test(normalized) ||
        /(?:^|\/)[^/]+\.config\.[cm]?[jt]s$/i.test(normalized);
}
export const noGhostDepsRule = {
    id: "manifest/no-ghost-deps",
    description: "Detects undeclared imports against the nearest Node, Python, Go, Rust, PHP, C#, JVM, Ruby, or Dart dependency manifest.",
    inspect: (context) => {
        const findings = [];
        const blocking = [];
        const seen = new Set();
        const blockPythonGhostDeps = context.ruleConfig.blockPythonGhostDeps === true;
        const addFinding = (ecosystem, packageName, importPath, source, manifestName, shouldBlock = true, description) => {
            const key = `${ecosystem}:${packageName}:${shouldBlock ? "block" : "advisory"}`;
            if (seen.has(key))
                return;
            seen.add(key);
            const finding = {
                ruleId: "manifest/no-ghost-deps",
                pattern: packageName,
                messageSnippet: importPath,
                description: description ?? `Undeclared ${ecosystem} dependency "${packageName}" imported in ${source} but missing from ${manifestName}`,
                confidence: shouldBlock ? "high" : "medium",
            };
            findings.push(finding);
            if (shouldBlock)
                blocking.push(finding);
        };
        const checkCode = (code, source, targetFile) => {
            const ext = extensionOf(targetFile);
            const dir = targetDirectory(targetFile, context.directory);
            if (!dir)
                return;
            if (targetFile) {
                const relNorm = path
                    .relative(context.directory, path.resolve(context.directory, targetFile))
                    .replace(/\\/g, "/");
                if (relNorm === ".tmp" || relNorm.startsWith(".tmp/") || relNorm.includes("/.tmp/")) {
                    return;
                }
            }
            if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(ext) || !ext) {
                const declared = loadNodeDependencies(dir, false, context.directory);
                const production = loadNodeDependencies(dir, true, context.directory);
                const productionFile = targetFile !== undefined &&
                    !isDevelopmentNodeFile(path.relative(context.directory, path.resolve(context.directory, targetFile)));
                if (declared) {
                    for (const imported of extractJsImports(code)) {
                        const importPath = imported.path;
                        const pkg = getNodePackageName(importPath);
                        if (!pkg ||
                            NODE_BUILTINS.has(pkg)) {
                            continue;
                        }
                        // Type-only imports are erased at build time, so they add no runtime dependency.
                        if (imported.typeOnly && !isHallucinatedOrSuspiciousPackage(pkg))
                            continue;
                        if (declared.has(pkg)) {
                            if (productionFile && !imported.typeOnly && production && !production.has(pkg)) {
                                addFinding("Node", pkg, importPath, source, "package.json", context.ruleConfig.productionOnly === true, `Runtime import "${importPath}" in ${targetFile} uses "${pkg}" declared only in devDependencies; verify bundling or declare it as a production dependency.`);
                            }
                            continue;
                        }
                        if (isHallucinatedOrSuspiciousPackage(pkg)) {
                            addFinding("Node", pkg, importPath, source, "package.json (suspicious typosquatting)");
                            continue;
                        }
                        addFinding("Node", pkg, importPath, source, "package.json");
                    }
                }
                if (ext)
                    return;
            }
            if (ext === ".py") {
                const manifest = loadPythonDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const moduleName of extractPythonImports(code)) {
                    if (PYTHON_STDLIB.has(moduleName))
                        continue;
                    if (localPythonModuleExists(manifest.root, moduleName))
                        continue;
                    if (AMBIGUOUS_PYTHON_NAMESPACES.has(moduleName))
                        continue;
                    const mapped = PYTHON_IMPORT_TO_PACKAGE[moduleName] ?? moduleName;
                    const pkg = normalizePackageName(mapped);
                    const declaredByName = manifest.deps.has(pkg) ||
                        manifest.deps.has(normalizePackageName(moduleName));
                    if (declaredByName)
                        continue;
                    addFinding("Python", pkg, moduleName, source, "pyproject/requirements", blockPythonGhostDeps);
                }
                return;
            }
            if (ext === ".go") {
                const manifest = loadGoManifest(dir, context.directory);
                if (!manifest)
                    return;
                for (const importPath of extractGoImports(code)) {
                    const first = importPath.split("/")[0] ?? "";
                    if (!first.includes("."))
                        continue;
                    if (manifest.ownModule &&
                        (importPath === manifest.ownModule ||
                            importPath.startsWith(`${manifest.ownModule}/`))) {
                        continue;
                    }
                    if ([...manifest.modules].some((mod) => importPath === mod || importPath.startsWith(`${mod}/`))) {
                        continue;
                    }
                    addFinding("Go", importPath, importPath, source, "go.mod");
                }
                return;
            }
            if (ext === ".rs") {
                const manifest = loadRustDependencies(dir, context.directory);
                if (!manifest)
                    return;
                const localMods = new Set([...code.matchAll(/(?:^|\n)\s*mod\s+([A-Za-z_][\w]*)\s*;/g)].map((match) => match[1]));
                for (const crateName of extractRustCrates(code)) {
                    if (["std", "core", "alloc", "proc_macro", "crate", "self", "super"].includes(crateName)) {
                        continue;
                    }
                    if (manifest.ownCrate && crateName === manifest.ownCrate)
                        continue;
                    if (localMods.has(crateName))
                        continue;
                    if (localRustModuleExists(manifest.root, crateName))
                        continue;
                    if (manifest.deps.has(crateName.replace(/-/g, "_")))
                        continue;
                    addFinding("Rust", crateName, crateName, source, "Cargo.toml");
                }
                return;
            }
            if (ext === ".php") {
                const manifest = loadComposerDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const importPath of extractPhpImports(code)) {
                    const parts = importPath.split("\\");
                    const rootNs = parts[0]?.toLowerCase() ?? "";
                    if (!rootNs || PHP_BUILTIN_NAMESPACES.has(rootNs))
                        continue;
                    if (manifest.vendorRoots.has(rootNs))
                        continue;
                    const fullLower = importPath.toLowerCase().replace(/\\/g, "/");
                    if ([...manifest.deps].some((dep) => fullLower === dep || fullLower.startsWith(dep + "/")))
                        continue;
                    if (fs.existsSync(path.join(manifest.root, "src", ...parts) + ".php") ||
                        fs.existsSync(path.join(manifest.root, ...parts) + ".php"))
                        continue;
                    const patternName = parts.length > 1 ? `${parts[0]}\\${parts[1]}` : (parts[0] ?? importPath);
                    addFinding("PHP", patternName, importPath, source, "composer.json");
                }
                return;
            }
            if (ext === ".cs") {
                const manifest = loadCSharpDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const usingPath of extractCSharpUsings(code)) {
                    const rootNs = usingPath.split(".")[0]?.toLowerCase() ?? "";
                    if (CSHARP_BUILTIN_NAMESPACES.has(rootNs))
                        continue;
                    const usingLower = usingPath.toLowerCase();
                    if (manifest.deps.has(usingLower) || manifest.deps.has(rootNs))
                        continue;
                    if ([...manifest.deps].some((dep) => usingLower === dep ||
                        usingLower.startsWith(`${dep}.`) ||
                        dep.startsWith(`${usingLower}.`)))
                        continue;
                    addFinding("C#", usingPath.split(".")[0] ?? usingPath, usingPath, source, "*.csproj");
                }
                return;
            }
            if (ext === ".java" || ext === ".kt") {
                const manifest = loadJvmDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const importPath of extractJvmImports(code)) {
                    const parts = importPath.split(".");
                    const rootNs = parts[0]?.toLowerCase() ?? "";
                    if (JVM_BUILTIN_ROOTS.has(rootNs))
                        continue;
                    const fullLower = importPath.toLowerCase();
                    const fullSegments = fullLower.split(".");
                    const artifactCandidate = parts.slice(0, 3).join(".");
                    const artifactCandidateLower = artifactCandidate.toLowerCase();
                    if (manifest.deps.has(rootNs) ||
                        manifest.deps.has(parts[1]?.toLowerCase() ?? "") ||
                        [...manifest.deps].some((dep) => fullLower === dep ||
                            fullLower.startsWith(`${dep}.`) ||
                            dep.startsWith(`${artifactCandidateLower}.`) ||
                            dep === artifactCandidateLower ||
                            (dep.length >= 4 && fullSegments.includes(dep)))) {
                        continue;
                    }
                    addFinding("JVM", artifactCandidate, importPath, source, "pom.xml / build.gradle");
                }
                return;
            }
            if (ext === ".rb") {
                const manifest = loadRubyDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const req of extractRubyRequires(code)) {
                    if (req.startsWith(".") || req.startsWith("/"))
                        continue;
                    const gemName = req.split("/")[0]?.toLowerCase() ?? "";
                    if (RUBY_STDLIB.has(gemName) || RUBY_STDLIB.has(req.toLowerCase()))
                        continue;
                    if (manifest.deps.has(gemName) || manifest.deps.has(req.toLowerCase()))
                        continue;
                    if (fs.existsSync(path.join(manifest.root, "lib", req + ".rb")) ||
                        fs.existsSync(path.join(manifest.root, req + ".rb")))
                        continue;
                    addFinding("Ruby", gemName, req, source, "Gemfile");
                }
                return;
            }
            if (ext === ".dart") {
                const manifest = loadDartDependencies(dir, context.directory);
                if (!manifest)
                    return;
                for (const pkg of extractDartImports(code)) {
                    const lower = pkg.toLowerCase();
                    if (DART_BUILTIN.has(lower))
                        continue;
                    if (manifest.ownPackage && lower === manifest.ownPackage)
                        continue;
                    if (manifest.deps.has(lower))
                        continue;
                    addFinding("Dart", pkg, `package:${pkg}`, source, "pubspec.yaml");
                }
                return;
            }
        };
        for (const msg of context.currentTurn) {
            if (msg.info.role !== "assistant")
                continue;
            for (const part of msg.parts) {
                if (part.type !== "tool" || !part.state?.input)
                    continue;
                const input = part.state.input;
                const targetFile = resolveTargetFile(input);
                for (const [key, label] of [
                    ["content", "file content"],
                    ["file_text", "file content"],
                    ["CodeContent", "file content"],
                    ["text", "file content"],
                    ["new_string", "file edit"],
                    ["newString", "file edit"],
                    ["new_str", "file edit"],
                    ["appendContent", "file edit"],
                    ["prependContent", "file edit"],
                    ["ReplacementContent", "file edit"],
                ]) {
                    if (typeof input[key] === "string") {
                        checkCode(input[key], label, targetFile);
                    }
                }
                for (const edit of extractStructuredEditTexts(input, targetFile)) {
                    checkCode(edit.text, "structured file edit", edit.filePath);
                }
                for (const section of splitFilePatches(input.patchText ?? input.patch)) {
                    const patchText = extractAddedLines(section.patch);
                    if (patchText)
                        checkCode(patchText, "patch added lines", section.filePath ?? targetFile);
                }
                const shellMutation = extractLikelyShellMutation(input);
                if (shellMutation) {
                    // Shell content cannot be reliably assigned to a language without a
                    // target path, so retain Node fallback only for path-less mutations.
                    checkCode(shellMutation, "shell file mutation", targetFile);
                }
            }
        }
        if (findings.length === 0) {
            return {
                ruleId: "manifest/no-ghost-deps",
                decision: "pass",
                findings: [],
            };
        }
        if (blocking.length === 0) {
            return {
                ruleId: "manifest/no-ghost-deps",
                decision: "pass",
                findings,
            };
        }
        const list = blocking
            .map((finding) => `  - "${finding.pattern}" (import: ${finding.messageSnippet})`)
            .join("\n");
        return {
            ruleId: "manifest/no-ghost-deps",
            decision: "block",
            findings,
            remediationPrompt: `Ghost/undeclared dependency detected in this turn:\n${list}\n\n` +
                `ACTION REQUIRED:\n` +
                `1. Add the package to dependencies in the project manifest (e.g. package.json, Cargo.toml, pyproject.toml, go.mod).\n` +
                `2. Alternatively, rewrite the import to use the language's standard library or an already-installed dependency.\n` +
                `3. Do not import third-party packages that are not formally declared in the manifest.`,
        };
    },
};
