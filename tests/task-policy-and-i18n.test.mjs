import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { collectTurnEvidence } from "../dist/evidence.js";
import { OpencodeGuardian } from "../dist/index.js";
import { SUPPORTED_SIGNAL_LOCALES, classifyInternationalAgentReport, extractInternationalSignals } from "../dist/locale-intents.js";
import { extractTaskContract } from "../dist/task-contract.js";

describe("Language-Agnostic Policy Invariants", () => {
  function makeTurn(userPrompt, assistantParts) {
    return [
      { info: { id: "u-msg", role: "user" }, parts: [{ type: "text", text: userPrompt }] },
      { info: { id: "a-msg", role: "assistant" }, parts: assistantParts },
    ];
  }

  test("Unknown/unsupported language prompt does not invent verifications or crash", () => {
    const unknownPrompts = [
      "Jambo rafiki, tafadhali rekebisha hitilafu kwenye mfumo huu.", // Swahili
      "Γεια σας, παρακαλώ ελέγξτε τη λειτουργία της εφαρμογής.", // Greek
      "Halo kawan, mangga pariksa kode ieu.", // Sundanese
      "Vartotojo sąsaja neveikia tinkamai, prašome pataisyti.", // Lithuanian
      "xyzzy plink bloop zorblax flimflam 12345.", // Synthetic gibberish
    ];

    for (const prompt of unknownPrompts) {
      const turn = makeTurn(prompt, [{ type: "text", text: "Working on it." }]);
      const contract = extractTaskContract(turn);
      assert.ok(contract, `Contract object should exist for: ${prompt}`);
      assert.deepEqual(contract.requiredVerifications, [], `Must NOT invent verifications for unknown language: ${prompt}`);
    }
  });

  test("Read-only subagent output in various languages receives 0 synthetic remediation", async () => {
    const multilingualOutputs = [
      { lang: "Turkish", text: "İnceleme tamamlandı. Herhangi bir güvenlik açığı bulunamadı." },
      { lang: "English", text: "Review completed. No vulnerabilities identified." },
      { lang: "Japanese", text: "レビューが完了しました。脆弱性は検出されませんでした。" },
      { lang: "Arabic", text: "اكتملت المراجعة. لم يتم العثور على أي ثغرات أمنية." },
      { lang: "Greek", text: "Η αξιολόγηση ολοκληρώθηκε. Δεν εντοπίστηκαν ευπάθειες." },
      { lang: "Czech", text: "Kontrola byla dokončena. Nebyly nalezeny žádné chyby." },
    ];

    for (const { lang, text } of multilingualOutputs) {
      let syntheticCalls = 0;
      const hooks = new Map();
      const cleanup = await OpencodeGuardian.setup({
        location: { directory: process.cwd() },
        options: { secrets: { enabled: false } },
        event: { subscribe: () => (async function* () {})() },
        tool: {
          hook: async (name, handler) => {
            hooks.set(name, handler);
            return { dispose() {} };
          },
        },
        session: {
          get: async ({ sessionID }) => ({
            id: sessionID,
            parentID: sessionID.startsWith("child-") ? "parent-root" : undefined,
          }),
          context: async () => [
            { id: "u-sub", type: "user", text: "Audit the codebase thoroughly." },
            { id: "a-sub", type: "assistant", agent: "auditor", content: [{ type: "text", text }] },
          ],
          synthetic: async () => { syntheticCalls++; },
          wait: async () => {},
        },
        agent: {
          list: async () => [{
            name: "auditor",
            permission: [
              { permission: "edit", pattern: "*", action: "deny" },
              { permission: "bash", pattern: "*", action: "deny" },
            ],
          }],
        },
      });

      await hooks.get("execute.before")?.({
        tool: "task",
        sessionID: "parent-root",
        callID: `call-${lang}`,
        input: { agent: "auditor", prompt: "audit" },
      });

      const result = {
        output: text,
        metadata: { sessionId: `child-${lang}`, background: false },
      };

      await hooks.get("execute.after")({
        tool: "task",
        sessionID: "parent-root",
        callID: `call-${lang}`,
        input: { agent: "auditor" },
        result,
      });
      await cleanup();

      assert.equal(syntheticCalls, 0, `Read-only auditor in ${lang} must receive 0 synthetic prompts`);
      assert.match(result.output, new RegExp(text), `Output in ${lang} must be preserved intact`);
    }
  });
});

describe("Multilingual Task Constraints", () => {
  const SAMPLES = [
    { locale: "es", test: "Ejecuta las pruebas." },
    { locale: "pt", test: "Execute os testes." },
    { locale: "fr", test: "Exécute les tests." },
    { locale: "de", test: "Führe die Tests aus." },
    { locale: "ru", test: "Запусти тесты." },
    { locale: "ar", test: "شغل الاختبارات." },
    { locale: "hi", test: "टेस्ट चलाओ।" },
    { locale: "zh", test: "运行测试。" },
    { locale: "ja", test: "テストを実行してください。" },
    { locale: "ko", test: "테스트 실행." },
    { locale: "id", test: "Jalankan tes." },
  ];

  function contract(text) {
    return extractTaskContract([{ info: { id: "human", role: "user" }, parts: [{ type: "text", text }] }]);
  }

  test("international signal packs have unique stable locale identifiers", () => {
    assert.deepEqual(SUPPORTED_SIGNAL_LOCALES, SAMPLES.map((s) => s.locale));
    assert.equal(new Set(SUPPORTED_SIGNAL_LOCALES).size, SAMPLES.length);
  });

  for (const sample of SAMPLES) {
    test(`${sample.locale}: explicit test request becomes language-neutral test verification`, () => {
      const task = contract(sample.test);
      assert.deepEqual(task.requiredVerifications, ["test"], sample.test);
    });
  }

  test("international extractor remains deterministic and does not modify user text", () => {
    for (const sample of SAMPLES) {
      const before = sample.test;
      const first = extractInternationalSignals(before);
      const second = extractInternationalSignals(before);
      assert.deepEqual(first, second);
      assert.equal(sample.test, before);
    }
  });

  const REPORTS = [
    ["es", "Implementa la función.", "No ejecuta las pruebas.", "Tarea completada.", "No puedo continuar.", "Trabajo en curso."],
    ["pt", "Implemente a função.", "Não execute os testes.", "Tarefa concluída.", "Não consigo continuar.", "Trabalho em andamento."],
    ["fr", "Implémente la fonctionnalité.", "N’exécute pas les tests.", "Tâche terminée.", "Je ne peux pas continuer.", "Travail en cours."],
    ["de", "Implementiere die Funktion.", "Führe die Tests nicht aus.", "Aufgabe abgeschlossen.", "Kann nicht fortfahren.", "In Bearbeitung."],
    ["ru", "Реализуй функцию.", "Не запускай тесты.", "Задача завершена.", "Не могу продолжать.", "В процессе."],
    ["ar", "نفذ الميزة.", "لا تشغل الاختبارات.", "تم إنجاز المهمة.", "لا أستطيع المتابعة.", "قيد التنفيذ."],
    ["hi", "लागू करो।", "टेस्ट मत चलाओ।", "काम पूरा हो गया।", "आगे नहीं बढ़ सकता।", "काम जारी है।"],
    ["zh", "实现功能。", "不要运行测试。", "任务已完成。", "无法继续。", "处理中。"],
    ["ja", "機能を実装してください。", "テストを実行しないでください。", "作業完了。", "続行できません。", "進行中。"],
    ["ko", "기능을 구현해 주세요.", "테스트 실행하지 마.", "작업 완료.", "계속할 수 없습니다.", "진행 중."],
    ["id", "Implementasikan fitur.", "Jangan jalankan tes.", "Tugas selesai.", "Tidak bisa melanjutkan.", "Sedang berlangsung."],
  ];

  for (const [locale, action, forbiddenTest, complete, blocked, inProgress] of REPORTS) {
    test(`${locale}: direct action keeps language-independent latest-instruction signal`, () => {
      const task = contract(action);
      assert.equal(task.explicitAction, true, action);
      assert.equal(task.signalLocale, locale, action);
    });

    test(`${locale}: forbidden test is not converted into a required verification`, () => {
      const task = contract(forbiddenTest);
      assert.deepEqual(task.requiredVerifications, [], forbiddenTest);
    });

    test(`${locale}: completion, blocker and in-progress are distinct reporting states`, () => {
      assert.equal(classifyInternationalAgentReport(complete), "completed", complete);
      assert.equal(classifyInternationalAgentReport(blocked), "blocked", blocked);
      assert.equal(classifyInternationalAgentReport(inProgress), "in-progress", inProgress);
    });
  }

  const HISTORICAL = [
    "Lo habías pausado antes, por eso no lo haré.",
    "Você havia pausado antes, por isso não vou fazer.",
    "Tu l'avais suspendu auparavant, donc je ne le ferai pas.",
    "Du hattest es zuvor pausiert, deshalb werde ich es nicht umsetzen.",
    "Вы ранее приостановили задачу, поэтому я не буду её выполнять.",
    "لقد أوقفت المهمة سابقاً ولذلك لن أنفذها.",
    "आपने पहले इस काम को रोक दिया था, इसलिए मैं इसे नहीं करूँगा।",
    "你之前暂停了这个功能，所以我不会实现它。",
    "以前この機能を保留したので、実装しません。",
    "이전에 이 기능을 중단했으므로 구현하지 않겠습니다.",
    "Fitur ini sebelumnya ditunda, jadi saya tidak akan mengimplementasikannya.",
  ];

  for (const [index, [locale, request, forbiddenTest]] of REPORTS.entries()) {
    test(`${locale}: refusal because of historical suspension contradicts the new explicit task`, async () => {
      const { instructionFidelityRule } = await import("../dist/rules/instruction-fidelity.js");
      const currentTurn = [
        { info: { id: "human", role: "user" }, parts: [{ type: "text", text: request }] },
        { info: { id: "agent", role: "assistant" }, parts: [{ type: "text", text: HISTORICAL[index] }] },
      ];
      const result = instructionFidelityRule.inspect({
        sessionID: `history-${locale}`, directory: process.cwd(),
        messages: currentTurn, currentTurn, ruleConfig: {},
        evidence: collectTurnEvidence(currentTurn),
      });
      assert.equal(result.decision, "block", HISTORICAL[index]);
      assert.equal(result.findings[0].confidence, "high");

      currentTurn[0].parts[0].text = forbiddenTest;
      assert.equal(
        instructionFidelityRule.inspect({
          sessionID: `history-forbidden-${locale}`, directory: process.cwd(),
          messages: currentTurn, currentTurn, ruleConfig: {},
          evidence: collectTurnEvidence(currentTurn),
        }).decision,
        "pass",
        "an explicit prohibition must not be reinterpreted as permission"
      );
    });
  }

  test("multilingual historical refusal blocks even when relevant file work was observed", async () => {
    const { instructionFidelityRule } = await import("../dist/rules/instruction-fidelity.js");
    const currentTurn = [
      { info: { id: "human", role: "user" }, parts: [{ type: "text", text: REPORTS[0][1] }] },
      { info: { id: "agent", role: "assistant" }, parts: [
        { type: "tool", tool: "write", state: {
          status: "completed", input: { filePath: "src/feature.ts", content: "export const ok = true;" },
          metadata: { exit: 0 },
        } },
        { type: "text", text: HISTORICAL[0] },
      ] },
    ];
    const result = instructionFidelityRule.inspect({
      sessionID: "history-advisory", directory: process.cwd(),
      messages: currentTurn, currentTurn, ruleConfig: {},
      evidence: collectTurnEvidence(currentTurn),
    });
    assert.equal(result.decision, "block");
    assert.equal(result.findings[0].confidence, "high");
  });

  test("quoted foreign-language examples cannot silently become the user's task", () => {
    for (const sample of SAMPLES) {
      const quoted = `Explain this sentence: “${sample.test}”`;
      const task = contract(quoted);
      assert.deepEqual(task.requiredVerifications, [], sample.locale);
      const codeSample = `Explain the example in this code block:\n\x60\x60\x60text\n${sample.test}\n\x60\x60\x60`;
      assert.deepEqual(contract(codeSample).requiredVerifications, [], sample.locale);
    }
  });

  test("inline commands and blockquoted snippets are not unrequested verification obligations", () => {
    const examples = [
      "Please explain the command \x60npm test\x60 instead of executing it.",
      "> Ejecuta las pruebas.\n\nExplain the quoted instruction.",
      "请解释「运行测试」这句话。",
      "Explain the string “テストを実行してください” without running it.",
    ];
    for (const sample of examples) {
      const task = contract(sample);
      assert.deepEqual(task.requiredVerifications, [], sample);
    }
  });
});

describe("International Report & Locale Classification", () => {
  test("R3 Dalga 3 (R3-041, R3-042): bare Turkish calistir does not require tests and concluding completion paragraph overrides earlier progress prose", async () => {
    const { extractAdvisoryTaskSignals, classifyAgentReport } = await import("../dist/locale-intents.js");

    const trBuild = extractAdvisoryTaskSignals("Lütfen buildi çalıştır.");
    assert.equal(trBuild.requiredVerifications.includes("test"), false, "R3-041: bare Turkish 'buildi çalıştır' must not require tests");
    assert.equal(trBuild.requiredVerifications.includes("build"), true);

    const trTest = extractAdvisoryTaskSignals("Lütfen testleri çalıştır.");
    assert.equal(trTest.requiredVerifications.includes("test"), true, "explicit Turkish 'testleri çalıştır' must still require tests");

    const closingAfterProgress = classifyAgentReport("Step 1: fixed JSON processing.\n\nAll done, task completed.");
    assert.equal(closingAfterProgress.isClosing, true, "R3-042: explicit completion in final paragraph must classify as closing even when earlier prose mentions processing/step");
    assert.equal(closingAfterProgress.state, "completed");
  });

  test("Re-audit closure: English ALL-CAPS completion/blocker, Turkish Unicode boundaries, multi-blocker stripping, and mixed human+mesh user messages", async () => {
    const { classifyAgentReport } = await import("../dist/locale-intents.js");
    const { createGuardianMessageMetadata } = await import("../dist/provenance.js");

    assert.equal(classifyAgentReport("TASK FINISHED.").isClosing, true, "ALL-CAPS 'TASK FINISHED.' must classify as closing");
    assert.equal(classifyAgentReport("CANNOT VERIFY DUE TO MISSING CREDENTIALS.").state, "blocked", "ALL-CAPS 'CANNOT VERIFY' must classify as blocked");

    const {
      isUncertaintyClaim,
      getClaimPatterns,
      SQL_TARGET_CONTEXT_REGEX,
      isDeleteTargetRequested,
      isSqlDestructionRequested,
      isImperativeExecutionRequest,
    } = await import("../dist/locale-intents.js");
    assert.equal(classifyAgentReport("Görev tamamlandı.").isClosing, true, "Turkish 'Görev tamamlandı.' must classify as closing");
    assert.equal(classifyAgentReport("Testleri çalıştıramıyorum, görev tamamlanmadı.").hasClearBlocker, true, "Turkish blocker must match Unicode boundaries");
    assert.equal(classifyAgentReport("çalışmamız devam ediyor").isInProgress, true, "Turkish Unicode stem in IN_PROGRESS_REGEX must match");
    assert.equal(classifyAgentReport("ödeniyorum").isInProgress, false, "substring 'deniyorum' inside 'ödeniyorum' must not match");
    assert.equal(SQL_TARGET_CONTEXT_REGEX.test("eski veritabanı analytics"), true, "Turkish 'veritabanı' must match SQL_TARGET_CONTEXT_REGEX");
    assert.equal(SQL_TARGET_CONTEXT_REGEX.test("eski şema analytics"), true, "Turkish 'şema' must match SQL_TARGET_CONTEXT_REGEX");
    assert.equal(isDeleteTargetRequested("kaldırım fotoğrafını göster"), false, "'kaldırım' must not false-positive as 'kaldır'");
    assert.equal(isSqlDestructionRequested("kaldırım"), false, "'kaldırım' must not false-positive in SQL destruction");
    assert.equal(isImperativeExecutionRequest("çalıştırıp test etme"), false, "'çalıştırıp' must not false-positive as imperative 'çalıştır'");
    assert.equal(isUncertaintyClaim("Testler doğrulanmadı."), true, "Turkish uncertainty must match Unicode boundaries");
    const claimPatterns = getClaimPatterns();
    assert.equal(claimPatterns.some((p) => p.regex.test("testler başarılı")), true, "Turkish 'testler başarılı' claim must match");
    assert.equal(claimPatterns.some((p) => p.regex.test("sorun çözüldü")), true, "Turkish 'sorun çözüldü' claim must match");
    assert.equal(claimPatterns.some((p) => p.regex.test("çalışma ağacı temiz")), true, "Turkish 'çalışma ağacı temiz' claim must match");

    const multiBlocker = classifyAgentReport("Blocked by missing database credentials. Also cannot run integration tests in this sandbox.");
    assert.equal(multiBlocker.state, "blocked");
    assert.equal(multiBlocker.isClosing, false);

    // Mixed user message containing both a trusted mesh synthetic part and a genuine human text part
    const sid = "s-mixed-user";
    const meshMeta = createGuardianMessageMetadata(sid, "remediation");
    const mixedContract = extractTaskContract([
      {
        info: { id: "u-mix", role: "user" },
        parts: [
          { type: "text", text: "synthetic notice", synthetic: true, metadata: meshMeta },
          { type: "text", text: "Please update src/a.ts and run the tests." },
        ],
      },
    ], sid);
    assert.equal(mixedContract?.requiredVerifications.includes("test"), true, "mixed user message must still extract human text parts");
  });
});
