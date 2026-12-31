import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { sanitizeMessages, sanitizeString, sanitizeToolResultWithMeta } from "../dist/index.js";
import { sanitizeObject } from "../dist/secrets/sanitizer.js";
import { findSecretInCode, noSecretsRule } from "../dist/rules/no-secrets.js";

const OPTIONS = { includeRuntimeEnv: false };
const tick = String.fromCharCode(96);

// Synthetic values assembled at runtime so no provider-shaped literal is stored in this file.
const OPENAI_KEY = "sk-" + "proj-K9qM2Lp7Wx4Rn8Zv3Yc6Tb1Fd5Hj0Ab";
const GITHUB_TOKEN = "ghp_" + "Q7xJ2mZp4Kd9Rt5Wn8Lc3Vb6Hs1Fy0Ga4Ue2";
const AWS_KEY = "AKIA" + "Q7XJ2MZP4KD9RT5W";
const STRIPE_KEY = "sk_" + "live_Q7xJ2mZp4Kd9Rt5Wn8Lc3Vb6";
const DB_PASSWORD = "R3alPr0dP4ss9xK2mQ";
const DB_URL = `postgres://admin:${DB_PASSWORD}@prod-db.internal:5432/app`;
const PEM = ["-----BEGIN " + "PRIVATE KEY-----", "Q7xJ2mZp4Kd9Rt5Wn8Lc3Vb6Hs1Fy0Ga4Ue2", "-----END PRIVATE KEY-----"].join("\n");

const AGENTS_MD = [
  "# AGENTS.md",
  "",
  "## Secret handling",
  "",
  "1. Secrets live in `.env`, which is never committed.",
  `2. **Code must ALWAYS reference credentials **indirectly**, by environment variable name** (${tick}process.env.OPENAI_API_KEY${tick} or ${tick}\${OPENAI_API_KEY}${tick}).`,
  "3. Never print the contents of `.env` files.",
  "4. **Never fabricate or guess a secret value.** If a task needs a value that is missing, stop and ask.",
  "",
].join("\n");

const SOURCE_LINES = [
  "export const KNOWN_CREDENTIAL_PATTERNS = [...]",
  "export const SECRET_PATTERNS = [...KNOWN_CREDENTIAL_PATTERNS]",
  "const apiKey = process.env.OPENAI_API_KEY;",
].join("\n");

const README_TOC = [
  "- [Multi-Layer Secret Protection & Post-Execution Redaction](#-multi-layer-secret-protection--post-execution-redaction)",
  "- [Secret Protection](#secret-protection)",
].join("\n");

function assertPreserved(text) {
  assert.equal(sanitizeString(text, OPTIONS).sanitized, text);

  const object = sanitizeObject({ output: text }, OPTIONS);
  assert.deepEqual(object.sanitized, { output: text });
  assert.equal(object.redactedCount, 0);

  const toolResult = sanitizeToolResultWithMeta({ content: [{ type: "text", text }] }, OPTIONS);
  assert.deepEqual(toolResult.sanitized, { content: [{ type: "text", text }] });
  assert.equal(toolResult.redactedCount, 0);

  const [message] = sanitizeMessages([{ info: { role: "assistant" }, parts: [{ type: "text", text }] }], OPTIONS);
  assert.equal(message.parts[0].text, text);
}

function inspectWrite(filePath, content) {
  return noSecretsRule.inspect({
    sessionID: "issue5",
    directory: "/workspace",
    messages: [],
    ruleConfig: {},
    currentTurn: [{ info: { id: "a1", role: "assistant" }, parts: [
      { type: "tool", tool: "write", state: { status: "completed", input: { path: filePath, content } } },
    ] }],
  });
}

describe("Issue #5A: output redaction precision", () => {
  test("5A-1: AGENTS.md security policy is preserved byte-for-byte", () => {
    assertPreserved(AGENTS_MD);
  });

  test("5A-2: source lines referencing credential patterns and env vars are preserved", () => {
    assertPreserved(SOURCE_LINES);
    for (const line of SOURCE_LINES.split("\n")) assertPreserved(line);
  });

  test("5A-3: README table-of-contents links are preserved", () => {
    assertPreserved(README_TOC);
  });

  test("5A-4: opencode-token-guard description is preserved", () => {
    const payload = { "opencode-token-guard": "A token budget guard plugin for OpenCode" };
    assertPreserved(JSON.stringify(payload));
    assert.deepEqual(sanitizeObject(payload, OPTIONS).sanitized, payload);
    assert.deepEqual(sanitizeToolResultWithMeta(payload, OPTIONS).sanitized, payload);
  });

  test("5A-4: a real key under opencode-token-guard is still redacted", () => {
    const payload = { "opencode-token-guard": `leaked ${OPENAI_KEY}` };
    for (const sanitized of [
      sanitizeString(JSON.stringify(payload), OPTIONS).sanitized,
      JSON.stringify(sanitizeObject(payload, OPTIONS).sanitized),
      JSON.stringify(sanitizeToolResultWithMeta(payload, OPTIONS).sanitized),
      JSON.stringify(sanitizeMessages([{ info: { role: "assistant" }, parts: [{ type: "text", text: JSON.stringify(payload) }] }], OPTIONS)),
    ]) {
      assert.equal(sanitized.includes(OPENAI_KEY), false);
      assert.match(sanitized, /\[REDACTED/);
    }
  });

  test("5A-5: appending env references never changes preceding prose", () => {
    const prose = [
      "4. **Never fabricate or guess a secret value.**",
      "Rotate any token: see the policy.",
      "- [Secret Protection](#secret-protection)",
    ].join("\n");
    for (const suffix of ["", "\nSee .env", "\nUse ${OPENAI_API_KEY}", "\n.env ${OPENAI_API_KEY}"]) {
      assertPreserved(prose + suffix);
    }
  });
});

describe("Issue #5B: write-scan precision", () => {
  test("benign words and hostnames containing sk- produce no findings", () => {
    for (const value of [
      "Flask-SQLAlchemy",
      "task-list",
      "Disk-Backed",
      "Risk-Based",
      "d1234abcdef.cloudfront.net",
      "foo-sk-tracking-service-abcdef",
      "sk-task-tracking-list-abcdef",
    ]) {
      for (const filePath of ["README.md", "src/config.ts"]) {
        const content = `Uses ${value} here.`;
        assert.equal(findSecretInCode(content, filePath), undefined, `${filePath}: ${value}`);
        assert.equal(inspectWrite(filePath, content).findings.length, 0, `${filePath}: ${value}`);
      }
    }
  });

  test("synthetic Markdown placeholders pass in docs but not in source", () => {
    const sample = "sk-" + "test-1234567890abcdef";
    for (const filePath of ["README.md", "docs/setup.mdx"]) {
      assert.equal(findSecretInCode(`OPENAI_API_KEY=${sample}`, filePath), undefined, filePath);
      assert.equal(inspectWrite(filePath, `OPENAI_API_KEY=${sample}`).decision, "pass", filePath);
    }
    for (const filePath of ["src/config.ts", "docs/../src/config.md"]) {
      assert.equal(inspectWrite(filePath, `const k = "${sample}";`).decision, "block", filePath);
    }
  });

  test("markers and filler do not exempt a padded high-entropy token", () => {
    for (const content of [
      "_auth" + "Token=RealHighEntropyToken9xQ2mLp7.EXAMPLE123456",
      "sk-" + "test-K9qM2Lp7Wx4Rn8Zv3Yc6Tb1here",
    ]) {
      for (const filePath of ["README.md", "tests/foo.test.mjs"]) {
        assert.ok(findSecretInCode(content, filePath), `${filePath}: ${content.slice(0, 12)}`);
        assert.equal(inspectWrite(filePath, content).decision, "block", filePath);
      }
    }
  });

  test("placeholders made only of markers and filler still pass in docs", () => {
    for (const sample of [
      "sk-" + "test-1234567890abcdef",
      "sk-" + "proj-your-api-key-here",
      "sk-" + "proj-FAKE_DUMMY_12345678901234567890",
    ]) {
      assert.equal(findSecretInCode(`OPENAI_API_KEY=${sample}`, "README.md"), undefined, sample);
    }
  });

  const providers = [
    ["OpenAI", OPENAI_KEY],
    ["GitHub", GITHUB_TOKEN],
    ["AWS", AWS_KEY],
    ["Stripe", STRIPE_KEY],
    ["database URL", DB_URL, DB_PASSWORD],
    ["PEM", PEM, "Q7xJ2mZp4Kd9Rt5Wn8Lc3Vb6Hs1Fy0Ga4Ue2"],
  ];

  for (const [name, value, secret = value] of providers) {
    test(`real ${name} secret is detected, redacted and blocked in source and Markdown`, () => {
      for (const filePath of ["src/config.ts", "README.md"]) {
        const content = `value = "${value}"`;
        assert.ok(findSecretInCode(content, filePath), filePath);
        const result = inspectWrite(filePath, content);
        assert.equal(result.decision, "block", filePath);
        assert.equal(JSON.stringify(result).includes(secret), false, filePath);
      }
      const { sanitized } = sanitizeString(`Observed ${value} in output`, OPTIONS);
      assert.equal(sanitized.includes(secret), false);
      assert.match(sanitized, /\[REDACTED/);
    });
  }

  test("real OpenAI key is caught after common delimiters", () => {
    for (const content of [
      `key=${OPENAI_KEY}`,
      `"${OPENAI_KEY}"`,
      `"line\\n${OPENAI_KEY}"`,
      `q=key%3D${OPENAI_KEY}`,
    ]) {
      assert.ok(findSecretInCode(content, "src/config.ts"), content.slice(0, 10));
      assert.equal(inspectWrite("src/config.ts", content).decision, "block");
      assert.equal(sanitizeString(content, OPTIONS).sanitized.includes(OPENAI_KEY), false);
    }
  });

  test("inline credentials, Basic auth and password flags are still redacted", () => {
    for (const [content, secret] of [
      ["credentials=admin_super_secret_blob_999", "admin_super_secret_blob_999"],
      ["Authorization: Basic YWRtaW46UTd4SjJtWnA0S2Q5", "YWRtaW46UTd4SjJtWnA0S2Q5"],
      ["login --password mysecret123", "mysecret123"],
    ]) {
      const { sanitized } = sanitizeString(content, OPTIONS);
      assert.equal(sanitized.includes(secret), false, sanitized);
      assert.match(sanitized, /\[REDACTED/);
    }
  });
});
