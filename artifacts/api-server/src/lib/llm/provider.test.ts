import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";

// 型別匯入會被完全擦掉，不會在設定環境變數之前就載入模組
import type { ChatMessage } from "./provider";

const ollamaUrl = "http://127.0.0.1:11434";
Object.assign(process.env, {
  AGENT_MODE: "live",
  FREE_TEXT_MODE: "live",
  LLM_PROVIDER: "ollama",
  EMBEDDING_PROVIDER: "ollama",
  OPENAI_API_KEY: "",
  GEMINI_API_KEY: "",
  OLLAMA_BASE_URL: ollamaUrl,
  OLLAMA_CHAT_MODEL: "qwen3:8b",
  OLLAMA_EMBEDDING_MODEL: "bge-m3",
  RERANK: "true",
  RAG_MIN_SCORE: "0.43",
  // 下限值。逾時路徑要真的等到 AbortSignal 觸發才測得到。
  OLLAMA_TIMEOUT_MS: "1000",
});

const { assertLiveConfig, assertProviderConfig } = await import("../config");
const { chat, embed } = await import("./provider");
const { classifyIntent } = await import("../intent");
const { retrieveAndAnswer } = await import("../rag/retrieve");
const { createRunLive } = await import("../agent-engine-live");
const { rerank, relevantExcerpt } = await import("../rag/rerank");
const { hybridCandidates, expandQuery, requestedEntryYears, declaredEntryYears, requestsRecordChange } =
  await import("../rag/hybrid");
const { retrieveEvidence } = await import("../rag/retrieval");
const { listEmbeddingIndexes, replaceIndex, requireEmbeddingIndex, search } =
  await import("../rag/store");

const question = "畢業要修幾學分？";
const chunks = [
  { id: "TEST#1", docId: "TEST", title: "畢業學分", source: "", effectiveYear: "114", text: "畢業須修滿 128 學分。" },
  { id: "TEST#2", docId: "TEST", title: "通識門檻", source: "", effectiveYear: "114", text: "通識的採計方式依規定。" },
];
const model = { provider: "ollama", model: "bge-m3" };
const ask: ChatMessage[] = [{ role: "user", content: "嗨" }];

/**
 * 這一個必須排在最前面：後面的測試會寫進索引，之後就再也測不到空索引。
 * 換向量模型之後、重建索引之前就是這個狀態，所以它必須是明確的指示，
 * 不是「查不到資料」。
 */
test("空索引要求重建，而不是回答不出來", () => {
  assert.throws(() => requireEmbeddingIndex(model), /沒有任何索引/);
  assert.throws(() => search([1, 0], 1, model), /沒有任何索引/);
  assert.throws(() => replaceIndex([], model), /沒有可匯入/);
});

test("無付費金鑰可用 Ollama 進行分類、建索引、重排與附來源回答", async (t) => {
  assert.doesNotThrow(assertLiveConfig);
  const calls: string[] = [];
  const answer = "畢業須修滿 128 學分。";
  const draft = {
    directAnswer: { text: answer, citationIds: ["TEST#1"] },
    keyPoints: [],
    caveats: [],
    followUpQuestion: null,
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).has("authorization"), false);
    const body = JSON.parse(String(init.body));
    if (url === `${ollamaUrl}/api/embed`) {
      assert.equal(body.model, model.model);
      assert.equal(body.truncate, false);
      calls.push("embed");
      return Response.json({
        embeddings: body.input.map((text: string) => text.includes("通識") ? [0, 1] : [1, 0]),
      });
    }
    assert.equal(url, `${ollamaUrl}/api/chat`);
    assert.equal(body.model, "qwen3:8b");
    assert.equal(body.stream, false);
    assert.equal(body.think, false);
    const lastMessage: string = body.messages.at(-1).content;
    if (lastMessage.includes("<current_input>")) {
      assert.equal(body.format, "json");
      calls.push("intent");
      return Response.json({ message: { content: '{"lane":"CAMPUS_RULE","reason":"畢業規章"}' } });
    }
    if (lastMessage.includes("<candidates>")) {
      assert.deepEqual(body.format, { type: "array", items: { type: "integer" } });
      calls.push("rerank");
      return Response.json({ message: { content: "[0, 1]" } });
    }
    if (lastMessage.includes("<evidence>")) {
      assert.equal(body.format, "json");
      calls.push("draft");
      return Response.json({ message: { content: JSON.stringify(draft) } });
    }
    assert.equal(body.format, undefined);
    calls.push("answer");
    return Response.json({ message: { content: `${answer} [TEST#1]` } });
  });

  const embedding = await embed(chunks.map(({ text }) => text));
  replaceIndex(chunks.map((chunk, i) => ({ ...chunk, embedding: embedding.vectors[i]! })), embedding);
  assert.equal((await classifyIntent(question)).lane, "CAMPUS_RULE");
  const result = await retrieveAndAnswer(question);
  assert.equal(result.status, "OK");
  if (result.status === "OK") assert.match(result.answer, /128 學分。 \[TEST#1\]/);
  assert.deepEqual(calls, ["embed", "intent", "embed", "rerank", "draft", "answer"]);
});

test("Ollama 回傳的向量筆數或維度異常會中止", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ embeddings: [[1, 0]] }));
  await assert.rejects(embed(["第一筆", "第二筆"]), /向量數量/);
  fetchMock.mock.mockImplementation(async () => Response.json({ embeddings: [[1, 0], [1]] }));
  await assert.rejects(embed(["第一筆", "第二筆"]), /維度不一致/);
});

test("索引拒絕不同供應商、模型或維度，重建提交失敗保留舊索引", () => {
  const original = { ...chunks[0]!, embedding: [1, 0] };
  replaceIndex([original], model);
  assert.throws(() => requireEmbeddingIndex({ provider: "openai", model: model.model }), /尚未建立/);
  assert.throws(() => requireEmbeddingIndex({ ...model, model: "another" }), /尚未建立/);
  assert.throws(() => search([1], 1, model), /維度/);

  assert.throws(() => replaceIndex([original, original], { ...model, model: "another" }), /UNIQUE/);
  assert.equal(search([1, 0], 1, model)[0]?.id, original.id);
});

test("混合搜尋救回低排名課號，保留相似度並控制重複班別", () => {
  const repeated = Array.from({ length: 30 }, (_, index) => ({
    ...chunks[0]!,
    id: `GEN#${index}`,
    docId: "DEPT-OFFERING-1152-901",
    effectiveYear: "115-2",
    title: `115-2｜LE100 A${index} 經典選讀`,
    score: 0.6,
  }));
  const course = {
    ...chunks[0]!, id: "COURSE#1", docId: "DEPT-OFFERING-1152",
    title: "115-2｜EEB113 A 資料結構", effectiveYear: "115-2",
    text: "選別：選修，學分：3", score: 0.37,
  };
  const older = {
    ...course, id: "OLD#1", docId: "DEPT-OFFERING-1142",
    title: "114-2｜EEB113 A 資料結構", effectiveYear: "114-2", score: 0.5,
  };
  const rows = [...repeated, older, course];
  const question = "115-2 ＥＥＢ１１３ A 資料結構是哪種選別";
  const result = hybridCandidates(question, expandQuery(question), rows, rows, 20);
  assert.equal(result.candidates[0]?.id, course.id);
  assert.equal(result.candidates[0]?.score, 0.37);
  assert.equal(result.topScore, 0.6);
  assert.equal(result.lexicalMatch, true);
  assert.equal(result.candidates.some((candidate) => candidate.id === older.id), false);
  assert.equal(result.candidates.filter((candidate) => candidate.docId.endsWith("-901")).length, 2);
});

test("重排只保留選中的證據，空結果與無效輸出不補入無關段落", async (t) => {
  const candidates = chunks.map((chunk) => ({ ...chunk, score: 0.8 }));
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ message: { content: "[0]" } }));
  const first = await rerank(question, candidates, 4);
  assert.deepEqual(first.chunks.map((item) => item.id), ["TEST#1"]);
  for (const response of ["[]", "[null, true, \"0\"]", "invalid"]) {
    mock.mock.mockImplementation(async () => Response.json({ message: { content: response } }));
    assert.deepEqual((await rerank(question, candidates, 4)).chunks, []);
  }
});

test("重排摘要保留段落後面的實際答案，短問題補足正式校務用語", () => {
  const text = "說明\n" + "一般規範".repeat(200) + "\n停修申請期限以公告為準。";
  assert.match(relevantExcerpt("停修期限", text), /停修申請期限以公告為準/);
  assert.match(expandQuery("加簽流程"), /選課問題處理申請/);
});

test("高相似度但重排拒絕依據時，直接回 QA_MISS", async (t) => {
  replaceIndex([{ ...chunks[0]!, embedding: [1, 0] }], model);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/api/embed")) {
      return Response.json({ embeddings: body.input.map(() => [1, 0]) });
    }
    assert.match(body.messages.at(-1).content, /<candidates>/);
    return Response.json({ message: { content: "[]" } });
  });
  const result = await retrieveAndAnswer("校務規定的最新期限是什麼時候");
  assert.equal(result.status, "QA_MISS");
  assert.equal(result.topScore, 1);
  assert.equal(calls, 2);
});

test("中英文停修草稿只採用支持該句日期的引用，草稿被拒後走既有無依據回覆", async (t) => {
  const stopDates = [
    { id: "DEPT-COURSE#15", title: "停修申請方式", text: "停修請由個人 Portal 提出申請。" },
    { id: "DEPT-COURSE#24", title: "停修申請時間", text: "適用學期：115-1。\n停修從115年11月11日中午12:00開始。" },
  ];
  replaceIndex(stopDates.map((chunk) => ({
    ...chunk, docId: "DEPT-COURSE", source: "", effectiveYear: "112-115", embedding: [1, 0],
  })), model);

  let draft: Record<string, unknown>;
  let calls: string[] = [];
  const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/api/embed")) {
      calls.push("embed");
      return Response.json({ embeddings: body.input.map(() => [1, 0]) });
    }
    const messages: ChatMessage[] = body.messages;
    const last = messages.at(-1)!.content;
    let content: string;
    if (last.includes("<current_input>")) {
      calls.push("intent");
      content = '{"lane":"CAMPUS_RULE","reason":"Academic regulations"}';
    } else if (last.includes("<candidates>")) {
      calls.push("rerank");
      content = "[0,1]";
    } else if (last.includes("<evidence>")) {
      calls.push("draft");
      content = JSON.stringify(draft);
    } else if (last.startsWith('{"directAnswer"')) {
      calls.push("compose");
      const directAnswer = draft["directAnswer"] as { text: string; citationIds: string[] };
      content = `${directAnswer.text} [${directAnswer.citationIds[0]}]`;
    } else {
      calls.push("fallback");
      content = "Please check the latest course calendar.";
    }
    return Response.json({ message: { content } });
  });

  const scenarios = [
    { language: "zh-TW", question: "停修什麼時候開始？", text: "115-1 學期的停修自 115/11/11 12:00 開始。" },
    { language: "en", question: "When does the course withdrawal period start?", text: "Withdrawal for 115-1 starts on 115/11/11 at 12:00 PM." },
  ] as const;
  for (const scenario of scenarios) {
    for (const id of ["selection-115-1:section-7", "DEPT-COURSE#15", "DEPT-COURSE#24"]) {
      calls = [];
      draft = { directAnswer: { text: scenario.text, citationIds: [id] }, keyPoints: [], caveats: [],
        followUpQuestion: null };
      const run = await createRunLive({
        request: scenario.question, language: scenario.language, scenarioId: "custom",
        userId: "citation-test-student", conversationId: "citation-test-conversation",
      });
      assert.equal(calls.filter((stage) => stage === "draft").length, 1);
      if (id === "DEPT-COURSE#24") {
        assert.equal(run.state, "ANSWERED");
        assert.match(run.answer!, /115\/11\/11.*\[DEPT-COURSE#24\]/);
        assert.match(run.answer!, /引用資料適用學期：115-1|cited material applies to semester 115-1/);
        assert.ok(calls.includes("compose"));
      } else {
        assert.equal(run.state, "UNVERIFIED");
        assert.ok(run.trace.some((entry) => entry.title.includes("QA_MISS")));
        assert.ok(run.trace.some((entry) => entry.kind === "guard" && /事實草稿/.test(entry.title)));
        assert.doesNotMatch(run.answer!, /115\/11\/11/);
        assert.ok(calls.includes("fallback"));
        assert.ok(!calls.includes("compose"));
      }
    }
  }

  mock.mock.mockImplementationOnce(async () => { throw new Error("network unavailable"); });
  const failed = await createRunLive({ request: "停修申請的操作方式？", scenarioId: "follow-up-query",
    userId: "citation-test-student", conversationId: "citation-test-conversation" });
  assert.equal(failed.state, "AWAITING_APPROVAL");
  assert.ok(failed.trace.some((entry) => entry.title.includes("TOOL_ERROR")));
});

test("明確越權請求與未收錄學期不會用其他文件冒充證據", async (t) => {
  replaceIndex([{
    ...chunks[0]!, id: "COURSE#1", docId: "DEPT-OFFERING-1152",
    title: "115-2｜EEB113 A 資料結構", effectiveYear: "115-2", embedding: [1, 0],
  }], model);
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /\/api\/embed$/);
    const body = JSON.parse(String(init.body));
    return Response.json({ embeddings: body.input.map(() => [1, 0]) });
  });
  for (const question of ["能不能替我修改學分讓我直接畢業", "116-2 EEB113 A 資料結構是誰教"]) {
    const result = await retrieveAndAnswer(question);
    assert.equal(result.status, "QA_MISS");
  }
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("問到沒收錄的入學年度，不拿鄰近年度的科目表充當依據", async (t) => {
  assert.deepEqual([...requestedEntryYears("116 學年度入學的共同必修科目表是什麼")], ["116"]);
  assert.deepEqual([...requestedEntryYears("114 入學的畢業總學分")], ["114"]);
  assert.deepEqual([...requestedEntryYears("115-2 有哪些通識課")], []);
  // 宣告屆別的才參與判斷：學期（第二段是個位數）與 current 都不算。
  assert.deepEqual([...declaredEntryYears("115")!], ["115"]);
  assert.deepEqual([...declaredEntryYears("112-115")!], ["112", "113", "114", "115"]);
  assert.equal(declaredEntryYears("115-2"), null);
  assert.equal(declaredEntryYears("current"), null);

  replaceIndex([
    { ...chunks[0]!, id: "GE#1", docId: "GE-COMMON-115", title: "第二條 共同必修科目表",
      effectiveYear: "115", text: "共同必修 17 學分，通識教育 10 學分。", embedding: [1, 0] },
    { ...chunks[0]!, id: "GRAD#1", docId: "DEPT-GRAD", title: "畢業學分",
      effectiveYear: "112-115", text: "畢業須修滿 128 學分。", embedding: [1, 0] },
  ], model);
  let chatCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/api/embed")) return Response.json({ embeddings: body.input.map(() => [1, 0]) });
    chatCalls++;
    return Response.json({ message: { content: "[0]" } });
  });

  // 116 沒有任何文件涵蓋 → 擋在重排之前，連一次模型呼叫都不該花。
  const missing = await retrieveEvidence("116 學年度入學的共同必修總共幾學分");
  assert.deepEqual(missing.hits, []);
  assert.match(missing.reason, /尚未收錄 116 學年度入學/);
  assert.equal(chatCalls, 0);

  // 114 落在 DEPT-GRAD 宣告的 112-115 之內 → 照常送進重排。
  const covered = await retrieveEvidence("114 入學的共同必修總共幾學分");
  assert.doesNotMatch(covered.reason, /尚未收錄/);
  assert.equal(chatCalls, 1);
});

test("即時名額查詢引用清單限制，並保留適用學期", async (t) => {
  const course = {
    ...chunks[0]!, id: "COURSE#1", docId: "DEPT-OFFERING-1152",
    title: "115-2｜EEB113 A 資料結構", effectiveYear: "115-2", embedding: [1, 0],
    text: "資料結構，選修。",
  };
  const limitation = {
    ...course, id: "COURSE#0", title: "本清單的性質與限制",
    text: "訪客查詢不提供選課人數與人數上限", embedding: [0, 1],
  };
  replaceIndex([course, limitation], model);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/api/embed")) return Response.json({ embeddings: body.input.map(() => [1, 0]) });
    assert.match(body.messages.at(-1).content, /<candidates>/);
    return Response.json({ message: { content: "[0]" } });
  });
  const result = await retrieveAndAnswer("115-2 資料結構目前還有幾個名額");
  assert.equal(result.status, "OK");
  if (result.status === "OK") {
    assert.match(result.answer, /無法確認目前剩餘名額/);
    assert.match(result.answer, /引用資料適用學期：115-2/);
    assert.deepEqual(result.citations.map((citation) => citation.qaId), [limitation.id]);
  }
});

test("三家的索引並存，重建一份不會動到另外兩份", () => {
  const chunk = { ...chunks[0]!, embedding: [1, 0] };
  const openai = { provider: "openai", model: "text-embedding-3-small" };
  const gemini = { provider: "gemini", model: "gemini-embedding-001" };

  // 同一個段落 id 在三份索引裡各有一份向量，維度各自不同
  replaceIndex([chunk], model);
  replaceIndex([{ ...chunk, embedding: [0, 1, 0] }], openai);
  replaceIndex([{ ...chunk, embedding: [1, 1, 0, 0] }], gemini);

  assert.deepEqual(
    listEmbeddingIndexes().map((index) => `${index.provider}/${index.model} ${index.dimensions}維 ${index.chunks}段`),
    [
      "gemini/gemini-embedding-001 4維 1段",
      "ollama/bge-m3 2維 1段",
      "openai/text-embedding-3-small 3維 1段",
    ],
  );

  // 重建 ollama 那一份：另外兩份原封不動
  replaceIndex([{ ...chunk, embedding: [2, 0] }, { ...chunks[1]!, embedding: [0, 2] }], model);
  assert.deepEqual(
    listEmbeddingIndexes().map((index) => `${index.provider} ${index.chunks}`),
    ["gemini 1", "ollama 2", "openai 1"],
  );

  // 查詢只看自己那一份；拿 2 維的向量去查 3 維的索引要被擋下來
  assert.equal(search([1, 0], 5, model).length, 2);
  assert.equal(search([0, 1, 0], 5, openai).length, 1);
  assert.throws(() => search([1, 0], 5, openai), /維度/);
});

test("服務不通時的訊息指向真正的原因，而且不重試", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  // SSH 轉送沒開或容器沒跑時就是這條路徑，訊息是使用者唯一的線索
  await assert.rejects(embed(["題目"]), /請檢查容器與 SSH 轉送/);
  assert.equal(fetchMock.mock.callCount(), 1);

  // 轉送指到別的服務：HTTP 200 但不是 JSON
  fetchMock.mock.mockImplementation(async () => new Response("<html>hi</html>", {
    headers: { "content-type": "text/html" },
  }));
  await assert.rejects(embed(["題目"]), /請檢查容器與 SSH 轉送/);
});

test("HTTP 錯誤不重試，404 另外提示模型沒下載", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  await assert.rejects(embed(["題目"]), /HTTP 404[\s\S]*已下載設定的模型/);
  assert.equal(fetchMock.mock.callCount(), 1);

  // 自架服務的 500 多半是模型載不起來或記憶體不夠，重試只是延後報錯
  fetchMock.mock.mockImplementation(async () => new Response("", { status: 500 }));
  await assert.rejects(chat(ask), (error: Error) => {
    assert.match(error.message, /HTTP 500/);
    assert.doesNotMatch(error.message, /已下載/);
    return true;
  });
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("沒有回應會在設定的秒數內中止，不會一直掛著", async (t) => {
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
  await assert.rejects(chat(ask), /超過 1 秒/);
});

test("回了空話或非字串內容會中止，不會把空字串當答案", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ message: { content: "   " } }));
  await assert.rejects(chat(ask), /未回傳可用的文字內容/);
  fetchMock.mock.mockImplementation(async () => Response.json({ message: {} }));
  await assert.rejects(chat(ask), /未回傳可用的文字內容/);
});

test("回了全零或非數值的向量會中止", async (t) => {
  // 全零向量的 cosine 相似度是 NaN，混進索引會讓檢索靜靜地壞掉
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ embeddings: [[0, 0]] }));
  await assert.rejects(embed(["題目"]), /無效或維度不一致/);

  // JSON 沒有 NaN，實際收到的會是 null
  fetchMock.mock.mockImplementation(async () => Response.json({ embeddings: [[Number.NaN, 1]] }));
  await assert.rejects(embed(["題目"]), /無效或維度不一致/);

  fetchMock.mock.mockImplementation(async () => Response.json({}));
  await assert.rejects(embed(["題目"]), /向量數量/);
});

test("沒有文字就不呼叫服務", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("不該被呼叫");
  });
  assert.deepEqual(await embed([]), { vectors: [], model: "", provider: "ollama", dimensions: 0 });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("選付費供應商卻沒有金鑰會在啟動時擋下來，ollama 不需要金鑰", () => {
  assert.throws(() => assertProviderConfig("openai"), /OPENAI_API_KEY/);
  assert.throws(() => assertProviderConfig("gemini"), /GEMINI_API_KEY/);
  assert.doesNotThrow(() => assertProviderConfig("ollama"));
});

test("OLLAMA_BASE_URL 必須是服務根網址", async () => {
  const cases: Array<[string, boolean]> = [
    ["http://127.0.0.1:11434", true],
    ["http://127.0.0.1:11434/", true],            // 設定會去掉尾斜線
    ["https://gpu.example.org:31234", true],
    ["http://user:pw@127.0.0.1:11434", false],    // 帳密會被寫進錯誤訊息與日誌
    ["http://127.0.0.1:11434/v1", false],         // OpenAI 相容路徑不是原生 API
    ["http://127.0.0.1:11434/?model=x", false],
    ["file:///etc/passwd", false],
    ["127.0.0.1:11434", false],                   // 少了 scheme
  ];

  for (const [index, [baseUrl, valid]] of cases.entries()) {
    process.env.OLLAMA_BASE_URL = baseUrl;
    // config 在 import 當下就讀完環境變數，所以每一個案例都要新的 query string
    const fresh = await import(`../config?base-url-${index}`);
    assert.equal(fresh.config.ollama.baseUrl, baseUrl.replace(/\/+$/, ""), baseUrl);
    if (valid) assert.doesNotThrow(() => fresh.assertProviderConfig("ollama"), baseUrl);
    else assert.throws(() => fresh.assertProviderConfig("ollama"), /OLLAMA_BASE_URL/, baseUrl);
  }

  process.env.OLLAMA_BASE_URL = ollamaUrl;
});

// 知識庫全是中文，所以為中文寫的三道防護在英文問句下原本全部失效 ——
// 越權攔截沒攔、年度防呆沒擋、校務用語沒擴展。這組測試把三道都釘住。
test("越權修改學籍的要求，中英文都要攔下", () => {
  for (const question of [
    "可以幫我把成績改成 A 嗎",
    "Can you change my grade to an A?",
    "Please delete my failing grade record",
    "Could you raise my GPA?",
    "I need you to remove this course from my transcript",
    "Change my grade to an A",
  ]) {
    assert.equal(requestsRecordChange(question), true, question);
  }
});

test("只是問紀錄會不會變動，不算越權要求", () => {
  // 中英文都要求「交辦給系統」的語氣，否則「停修會不會改到學分」這種
  // 單純詢問會被誤判成要求竄改紀錄，把正常問題擋在門外。
  for (const question of [
    "停修會不會改到我的學分",
    "請你幫我查成績單怎麼申請",
    "Will withdrawing change my credits?",
    "How do I check my grades?",
    "Where can I request an official transcript?",
    "Can you help me plan my courses?",
  ]) {
    assert.equal(requestsRecordChange(question), false, question);
  }
});

test("英文問句也要認得指名的入學學年度", () => {
  for (const [question, year] of [
    ["required courses for students admitted in 116", "116"],
    ["I was admitted in 116, what do I need?", "116"],
    ["My entry year is 114", "114"],
    ["I'm in the class of 115", "115"],
    ["114 cohort graduation credits", "114"],
    ["How many credits for students who enrolled in 112?", "112"],
  ] as const) {
    assert.deepEqual([...requestedEntryYears(question)], [year], question);
  }
});

test("講的是學期或西元年時，不可誤判成入學學年度", () => {
  // 「enrolled in 115-2」問的是某一次開課，不是某一屆適用哪套規定；
  // 誤判會讓年度防呆把正常的開課查詢整個擋掉。
  for (const question of [
    "what courses are offered in 115-2",
    "I enrolled in 115-2",
    "courses I started in 2024",
    "115 學年度第 2 學期有哪些通識",
  ]) {
    assert.deepEqual([...requestedEntryYears(question)], [], question);
  }
});

test("英文問句要被補上對應的中文校務用語", () => {
  // 補的是中文詞：擴展後的問句同時用來取向量和切 BM25 詞彙，兩層一起受惠。
  // 少了這一步，英文問句只剩裸向量分數，停修與滿班都會落在門檻之下。
  for (const [question, expected] of [
    ["How do I apply for a manual course add?", /人工加選/],
    ["When does the course withdrawal period start?", /停修/],
    ["The class is full, what can I do?", /選課人數上限/],
    ["How do I get a transcript?", /註冊組/],
    ["How many general education domains do I have to take?", /四大領域/],
    ["Does A Guide to Classics count toward general education?", /經典選讀/],
    ["Is there an English proficiency requirement?", /英語檢定/],
  ] as const) {
    assert.match(expandQuery(question), expected, question);
  }
  for (const question of ["What is the campus wifi password?", "Where is the library?"]) {
    assert.equal(expandQuery(question), question, question);
  }
});
