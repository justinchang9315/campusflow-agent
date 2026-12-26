/**
 * 學生選的模型，有沒有真的走到那一家。
 *
 * 這一支測的是整個功能的核心承諾：選了 OpenAI，就**只能**打 OpenAI。
 * 最糟的失敗不是報錯，而是選了 A 卻由 B 回答 —— 同學以為自己在比較兩個
 * 模型，其實兩次都是同一個，而且沒有任何跡象看得出來。所以這裡不只斷言
 * 「有打到正確的主機」，還斷言「完全沒碰到另外兩家」。
 *
 * 三家都有金鑰與索引，fetch 全程被攔下，所以不會真的連出去。
 */
import "../test-env";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

Object.assign(process.env, {
  AGENT_MODE: "live",
  FREE_TEXT_MODE: "live",
  INTENT_CLASSIFIER: "true",
  // 重排會多一次呼叫，而這支測的是路由而不是重排
  RERANK: "false",
  LLM_PROVIDER: "ollama",
  EMBEDDING_PROVIDER: "ollama",
  OLLAMA_BASE_URL: "http://127.0.0.1:11435",
  OLLAMA_CHAT_MODEL: "qwen3:8b",
  OLLAMA_EMBEDDING_MODEL: "bge-m3",
  OPENAI_API_KEY: "test-openai-key",
  OPENAI_CHAT_MODEL: "gpt-4o-mini",
  OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
  GEMINI_API_KEY: "test-gemini-key",
  GEMINI_CHAT_MODEL: "gemini-3.8-flash",
  GEMINI_EMBEDDING_MODEL: "gemini-embedding-001",
  PAID_RUNS_PER_DAY: "0",
});

const { config } = await import("../config");
const { createRunLive } = await import("../agent-engine-live");
const { replaceIndex } = await import("../rag/store");
const { listProviderStatus } = await import("./catalog");

const PROVIDERS = [
  { provider: "ollama", host: "127.0.0.1:11435" },
  { provider: "openai", host: "api.openai.com" },
  { provider: "gemini", host: "generativelanguage.googleapis.com" },
] as const;

const chunk = {
  id: "TEST#1",
  docId: "TEST",
  title: "畢業學分",
  source: "",
  effectiveYear: "114",
  text: "畢業須修滿 128 學分。",
};

// 三家各建一份索引。維度刻意相同（2 維），因為這支要測的是「打到誰」，
// 不是維度檢查 —— 維度不符的情況由 provider.test.ts 負責。
for (const { provider } of PROVIDERS) {
  replaceIndex([{ ...chunk, embedding: [1, 0] }], {
    provider,
    model: config[provider].embeddingModel,
  });
}

const ANSWER = "畢業須修滿 128 學分。";
const DRAFT = JSON.stringify({
  directAnswer: { text: ANSWER, citationIds: ["TEST#1"] },
  keyPoints: [],
  caveats: [],
  followUpQuestion: null,
  nextSteps: ["course_catalog", "unlock_compartment"],
});

/** 三家的請求格式不同，取「最後一段使用者文字」來判斷這是哪一步。 */
function lastUserText(body: Record<string, unknown>): string {
  const messages = body["messages"];
  if (Array.isArray(messages)) {
    return String((messages.at(-1) as { content?: unknown })?.content ?? "");
  }
  const contents = body["contents"];
  const parts = Array.isArray(contents)
    ? ((contents.at(-1) as { parts?: Array<{ text?: string }> })?.parts ?? [])
    : [];
  return parts.map((part) => part.text ?? "").join("");
}

function chatReply(body: Record<string, unknown>): string {
  const text = lastUserText(body);
  if (text.includes("<current_input>")) return '{"lane":"CAMPUS_RULE","reason":"畢業規章"}';
  if (text.includes("<evidence>")) return DRAFT;
  return `${ANSWER} [TEST#1]`;
}

/** 攔下所有 fetch，依網址回對應供應商格式的假回應，並記下打了哪些主機。 */
function interceptFetch(t: TestContext): string[] {
  const hosts: string[] = [];

  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const target = new URL(String(url));
    hosts.push(target.host);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;

    if (target.pathname === "/api/embed") {
      const input = body["input"] as string[];
      return Response.json({ embeddings: input.map(() => [1, 0]) });
    }
    if (target.pathname === "/v1/embeddings") {
      const input = body["input"] as string[];
      return Response.json({
        data: input.map((_text, index) => ({ embedding: [1, 0], index })),
      });
    }
    if (target.pathname.endsWith(":batchEmbedContents")) {
      const requests = body["requests"] as unknown[];
      return Response.json({ embeddings: requests.map(() => ({ values: [1, 0] })) });
    }

    if (target.pathname === "/api/chat") {
      return Response.json({ message: { content: chatReply(body) } });
    }
    if (target.pathname === "/v1/chat/completions") {
      return Response.json({ choices: [{ message: { content: chatReply(body) } }] });
    }
    if (target.pathname.endsWith(":generateContent")) {
      return Response.json({
        candidates: [{ content: { parts: [{ text: chatReply(body) }] } }],
      });
    }

    throw new Error(`未預期的請求：${url}`);
  });

  return hosts;
}

let runCounter = 0;

for (const { provider, host } of PROVIDERS) {
  test(`選 ${provider} 時整條鏈路只打 ${host}`, async (t) => {
    const hosts = interceptFetch(t);
    runCounter += 1;

    const run = await createRunLive({
      scenarioId: "free-text",
      request: "畢業要修幾學分，115-2 的通識學分也算在裡面嗎？",
      conversationId: `conversation-${runCounter}`,
      userId: `user-${runCounter}`,
      modelProvider: provider,
    });

    assert.equal(run.state, "ANSWERED", run.outcome);
    assert.match(run.answer ?? "", /128 學分/);
    assert.deepEqual(run.visual?.followUps, [{
      label: "查看通識開課清單",
      request: "查詢 115-2 通識 開課清單",
    }]);

    // 只碰了這一家
    assert.deepEqual([...new Set(hosts)], [host]);
    // 分類、向量、草稿、潤稿都走完了
    assert.ok(hosts.length >= 4, `呼叫次數 ${hosts.length} 太少，流程可能被跳過`);

    // 紀錄與 trace 都要說得出是哪一家回答的
    assert.equal(run.modelProvider, provider);
    assert.ok(
      run.trace.some((item) => item.title === `模型 · ${provider}`),
      "trace 要留下用了哪個模型",
    );
  });
}

test("沒有指定時用伺服器預設，不會打到其他兩家", async (t) => {
  const hosts = interceptFetch(t);

  const run = await createRunLive({
    scenarioId: "free-text",
    request: "畢業要修幾學分？",
    conversationId: "conversation-default",
    userId: "user-default",
  });

  assert.equal(run.modelProvider, config.llmProvider);
  assert.deepEqual([...new Set(hosts)], ["127.0.0.1:11435"]);
});

test("三家都備齊金鑰與索引時，三個都回報可用", () => {
  const status = listProviderStatus();

  assert.deepEqual(
    status.map((item) => `${item.provider} ${item.available ? "可用" : "不可用"}`),
    ["ollama 可用", "openai 可用", "gemini 可用"],
  );

  // 校外與校內要分得清楚，而且每一家都要有能直接顯示給同學的隱私說明
  assert.deepEqual(
    status.map((item) => item.external),
    [false, true, true],
  );
  for (const item of status) {
    assert.match(item.privacyNote, /送到/);
    assert.equal(item.indexChunks, 1);
  }
});
