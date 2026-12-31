/**
 * Standard environment/system keys that must NEVER be redacted as sensitive keys.
 */
export const SAFE_KEY_NAMES = new Set([
    'PATH',
    'HOME',
    'PORT',
    'NODE_ENV',
    'USER',
    'SHELL',
    'LANG',
    'PWD',
    'HOSTNAME',
    'TERM',
    'EDITOR',
    'DISPLAY',
    'LOGNAME',
    'SHLVL',
    'OLDPWD',
    'UID',
    'GID',
    'PUBLIC_KEY',
    'SSH_PUBLIC_KEY',
    'KEYBOARD',
    'KEYMAP',
    'KEY_CODE',
    'PRIMARY_KEY',
    'FOREIGN_KEY',
    'PARTITION_KEY',
    'SORT_KEY',
    'LC_ALL',
    'LC_CTYPE',
    'MANPATH',
    'INFOPATH',
    'XDG_DATA_DIRS',
    'XDG_CONFIG_DIRS',
    'DEBIAN_FRONTEND',
    'PYTHONPATH',
    'GOPATH',
    'CARGO_HOME',
    'RUSTUP_HOME',
    'TMPDIR',
    'TEMP',
    'TMP',
]);
/**
 * Non-secret code/metadata/package key suffixes that describe rules, policies,
 * schemas, counters, or tool names rather than holding actual secret values.
 */
const NON_SECRET_KEY_SUFFIX_REGEX = /[_-](?:PATTERNS?|REGEX(?:ES)?|GUARD|POLIC(?:Y|IES)|RULES?|CONFIG(?:URATION)?|SCHEMA|DOCS?|GUIDE|CHECK(?:ER|S)?|SCANNER|PLUGIN|HANDLER|FILTER|MANAGER|SERVICE|BUDGET|LIMIT|COUNT|LENGTH|SIZE|NAME|NAMES|TYPE|MODE|STATUS|LABEL|TITLE|CLASS|KIND|FORMAT|LEVEL|LIST|MAP|SET|ARRAY|TABLE|INDEX|IDS|ENV[_-]?VARS|HELPER|DETECTOR|VALIDATOR|ANALYZER|REPORTER|SUMMARY|REPORT|STATS|METRICS|OPTIONS|SETTINGS|ENABLED|DISABLED|TTL|TIMEOUT|INTERVAL|DELAY|RETRY|RETRIES|PREFIX|SUFFIX)$/i;
/**
 * Regex matching sensitive key names in key-value pairs (env, JSON, YAML).
 */
export const SENSITIVE_KEY_REGEX = /^(?:.*[_-])?(?:AUTHORIZATION|PROXY[_-]AUTHORIZATION|COOKIE|SET[_-]COOKIE|API[_-]?KEY|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|BEARER[_-]?TOKEN|SECRET[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|PASSWORD[_-]?HASH|PASS(?:WORD|WD|PHRASE|CODE)|PIN[_-]?CODE|SECRET|TOKEN|CREDENTIALS?|DATABASE_URL|CONN(?:ECTION)?[_-]?STR(?:ING)?)(?:[_-].*)?$/i;
/**
 * Checks whether a key name represents a sensitive credential name.
 */
export function isSensitiveKey(key, customKeys, safeKeyNames) {
    if (!key || typeof key !== 'string')
        return false;
    const trimmed = key.trim();
    const upper = trimmed.toUpperCase();
    // Caller-provided safe names are explicit exceptions and win over every
    // key-name detector. Built-in safe names remain overridable by an explicit
    // custom sensitive rule.
    if (safeKeyNames?.some((safe) => safe.trim().toUpperCase() === upper)) {
        return false;
    }
    if (customKeys) {
        for (const pattern of customKeys) {
            if (typeof pattern === 'string' && upper === pattern.trim().toUpperCase()) {
                return true;
            }
            if (pattern instanceof RegExp) {
                pattern.lastIndex = 0;
                const matched = pattern.test(key);
                pattern.lastIndex = 0;
                if (matched)
                    return true;
            }
        }
    }
    if (SAFE_KEY_NAMES.has(upper))
        return false;
    // Runtime RegExp/object metadata properties (e.g. `PEM_PRIVATE_KEY_REGEX.lastIndex = 0`) are never secrets.
    if (/\.(?:lastIndex|source|flags|length|prototype|name|message|stack)$/i.test(trimmed)) {
        return false;
    }
    // Non-secret code identifiers, package names, and policy/pattern descriptors
    // (e.g. `KNOWN_CREDENTIAL_PATTERNS`, `SECRET_PATTERNS`, `opencode-token-guard`, `token_budget`).
    if (NON_SECRET_KEY_SUFFIX_REGEX.test(trimmed)) {
        return false;
    }
    SENSITIVE_KEY_REGEX.lastIndex = 0;
    return SENSITIVE_KEY_REGEX.test(trimmed);
}
/**
 * Distinguishes pure lowercase/TitleCase multi-hyphen prose/slug chains with zero digits
 * (e.g. `sk-task-tracking-list-abcdef`) from real high-entropy OpenAI API keys.
 */
export function isBenignKebabWordChain(candidate) {
    if (/\d/.test(candidate))
        return false;
    const body = candidate.replace(/^sk-(?:proj-|svcacct-|admin-)?/i, '');
    const segments = body.split('-');
    if (segments.length < 3)
        return false;
    return segments.every((s) => /^[a-z]{2,18}$/.test(s) || /^[A-Z][a-z]{1,17}$/.test(s));
}
/**
 * Known autonomous credential format patterns (can match value even without key name).
 */
export const KNOWN_CREDENTIAL_PATTERNS = [
    { name: 'OpenAI API Key', regex: /(?:(?<![a-zA-Z0-9_-])|(?<=\\[ntr])|(?<=%3[Dd]))(?:sk-proj-|sk-)[a-zA-Z0-9_-]{20,}(?![a-zA-Z0-9_-])/g },
    { name: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{36}\b/g },
    { name: 'GitHub Fine-Grained Token', regex: /\bgithub_pat_[a-zA-Z0-9_]{50,}\b/g },
    { name: 'Slack Token', regex: /\bxox[baprs]-[0-9]{10,13}-[0-9]{10,13}-[a-zA-Z0-9]{24,32}\b/g },
    { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/g },
    { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g },
    { name: 'npm Access Token', regex: /\bnpm_[a-zA-Z0-9]{32,}\b/g },
    { name: 'GitLab Token', regex: /\bglpat-[a-zA-Z0-9_-]{20,}(?![a-zA-Z0-9_-])/g },
    { name: 'Stripe Live Secret Key', regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/g },
    { name: 'JSON Web Token (JWT)', regex: /\beyJ[a-zA-Z0-9_-]{15,}\.eyJ[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}(?![a-zA-Z0-9_-])/g },
];
/**
 * PEM Private Key Block Regex (matches entire multi-line block).
 */
export const PEM_PRIVATE_KEY_REGEX = /-----BEGIN(?:\s+[A-Z0-9_-]+)?\s+PRIVATE\s+KEY-----[\s\S]*?-----END(?:\s+[A-Z0-9_-]+)?\s+PRIVATE\s+KEY-----/g;
/**
 * Connection string with embedded password (Postgres, MySQL, Mongo, Redis, AMQP, MSSQL).
 */
export const CONNECTION_STRING_PASSWORD_REGEX = /\b((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|rediss?|amqps?|mssql|https?|ftps?|sftp|ldaps?):\/\/[^:@\s'"\\/?#]*:)([^@\s'"\\/?#]+)(@(?:\[[0-9a-f:.%]+\]|[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)(?::[0-9]+)?)/gi;
/**
 * Password hash patterns (bcrypt, argon2, sha512crypt, scrypt).
 */
export const PASSWORD_HASH_PATTERNS = [
    { name: 'bcrypt hash', regex: /\$2[aby]\$[0-9]{2}\$[A-Za-z0-9./]{53}/g },
    {
        name: 'argon2 hash',
        regex: /\$argon2(?:id|[di])\$v=[0-9]+\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+/g,
    },
    {
        name: 'sha512-crypt hash',
        regex: /\$6\$(?:rounds=[0-9]+\$)?[A-Za-z0-9./]{1,16}\$[A-Za-z0-9./]{86}/g,
    },
    {
        name: 'scrypt hash',
        regex: /\$scrypt\$ln=[0-9]+,r=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/=,]+\$[A-Za-z0-9+/=]+/g,
    },
];
