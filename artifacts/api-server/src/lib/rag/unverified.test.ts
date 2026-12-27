/**
 * `UNVERIFIED` 路徑的端到端回歸測試。封測待辦清單 §4.1。
 *
 * 2026-11-21 這條路從「轉人工、不給答案」改成「回答但標示未經 RAG 確認」。
 * 當時有 12 項實機測試通過一次，但那是一支一次性腳本，不在 repo 裡。
 *
 * 這條路徑**沒有程式防線** —— 數字驗證器對它沒用（一般做法的數字本來就
 * 不在任何來源文字裡，驗證器會把正確答案一起擋掉）。唯一擋著的是提示詞
 * 與標示，而標示是使用者判斷「這句話能不能拿去辦事」的唯一依據。
 * 所以要鎖住的不是模型寫得好不好，是那些標示與「0 筆引用」不會安靜消失。
 *
 * 不重複的部分：`rag/ungrounded.test.ts` 驗標示字串本身，
 * `student-records/personal-index.test.ts` 驗片段編號與「問通識時不送
 * 逐學期紀錄」。這裡驗的是整條路跑完之後 run 物件的形狀。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";

// 型別匯入會被完全擦掉，不會在設定環境變數之前就載入模組
import type { ChatMessage } from "../llm/provider";

// 固定用 Ollama：它的端點與回應形狀最單純，而這裡要測的是路由與標示，
// 不是某一家的 API 格式。設定必須在載入 config 之前完成。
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
});

const { replaceIndex } = await import("./store");
const { config } = await import("../config");
const { createRunLive } = await import("../agent-engine-live");

const model = {
  provider: config.embeddingProvider,
  model: config[config.embeddingProvider].embeddingModel,
};

/**
 * 索引裡只放一段完全無關的內容，而且向量與問句正交 ——
 * 相似度一定過不了門檻，檢索必然落空，這正是要測的那條路。
 */
replaceIndex(
  [
    {
      id: "UNRELATED#1",
      docId: "DEPT-COURSE",
      title: "完全無關的段落",
      text: "這段內容與任何問題都無關。",
      source: "",
      effectiveYear: "115",
      embedding: [0, 1],
    },
  ],
  model,
);

type Stub = { prompts: string[]; restore: () => void };

function stubModel(answer: string, lane: "CAMPUS_RULE" | "GENERAL" = "CAMPUS_RULE"): Stub {
  const prompts: string[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as {
      input?: string[];
      messages?: ChatMessage[];
    };
    if (String(url).endsWith("/api/embed")) {
      // 問句的向量與索引裡那一段正交，相似度 0。
      return Response.json({ embeddings: (body.input ?? []).map(() => [1, 0]) });
    }
    const messages = body.messages ?? [];
    prompts.push(messages.map((message) => message.content).join("\n"));
    const last = messages.at(-1)?.content ?? "";
    if (last.includes("<current_input>")) {
      return Response.json({
        message: { content: JSON.stringify({ lane, reason: "stubbed" }) },
      });
    }
    return Response.json({ message: { content: answer } });
  }) as typeof globalThis.fetch;

  return { prompts, restore: () => (globalThis.fetch = originalFetch) };
}

test("檢索落空的校務問題走 UNVERIFIED，而且引用數是 0", async () => {
  const stub = stubModel("一般來說，停修多半落在學期中後段，但元智當學期的日期我無法確認。");
  try {
    const run = await createRunLive({
      request: "停修的流程大概是什麼？",
      scenarioId: "custom",
      userId: "unverified-student",
      conversationId: "unverified-conversation",
    });

    assert.equal(run.state, "UNVERIFIED");

    // 0 筆引用是這條路的定義。若哪天它開始附引用，表示有東西把不相關的
    // 段落當成依據送進去了 —— 那正是比「查不到」嚴重得多的那一種錯。
    assert.deepEqual(run.visual?.sources ?? [], []);
    assert.ok(
      run.visual?.bullets?.some((line) => line.includes("0 筆")),
      `摘要要寫明 0 筆引用：${JSON.stringify(run.visual?.bullets)}`,
    );

    // 標示做在四個地方，缺一個都算退步。
    assert.ok(run.answer!.includes("RAG"), "開頭標示要說明是檢索沒有結果");
    assert.ok(/系辦或教務處/.test(run.answer!), "結尾要附上可以查證的去處");
    assert.ok(
      run.trace.some((entry) => entry.kind === "guard" && entry.title.includes("未經 RAG 確認")),
      "trace 要有標示事件",
    );
    assert.ok(run.trace.some((entry) => entry.title.includes("QA_MISS")));
  } finally {
    stub.restore();
  }
});

test("沒有送出任何條文當 context —— 這條路的前提就是沒有依據", async () => {
  const stub = stubModel("一般來說要先找系辦確認。");
  try {
    await createRunLive({
      request: "抵免的流程大概是什麼？",
      scenarioId: "custom",
      userId: "unverified-student",
      conversationId: "unverified-conversation-2",
    });

    // 意圖分類之後只剩無依據那一次呼叫，而它不該帶 <evidence>。
    const answerPrompts = stub.prompts.filter((prompt) => !prompt.includes("<current_input>"));
    assert.ok(answerPrompts.length > 0, "應該有一次生成回答的呼叫");
    for (const prompt of answerPrompts) {
      assert.ok(!prompt.includes("<evidence>"), "無依據路徑不該帶 evidence 區塊");
      assert.ok(
        !prompt.includes("完全無關的段落"),
        "索引裡的內容不該因為落空就被當成 context 塞進去",
      );
    }

    // 提示詞必須明文禁止把一般做法講成本校規定 —— 那是這條路唯一的防線。
    const campusMiss = answerPrompts.find((prompt) => prompt.includes("知識庫檢索沒有找到"));
    assert.ok(campusMiss, "校務問題落空時要用 campus-miss 的提示詞");
    assert.ok(campusMiss.includes("不是元智大學的規定"));
    assert.ok(campusMiss.includes("不得編造"));
  } finally {
    stub.restore();
  }
});

test("非校務問題走 UNGROUNDED，標示不同且明說沒帶任何私人資料", async () => {
  const stub = stubModel("快速排序的基本想法是選一個樞紐再分割。", "GENERAL");
  try {
    const run = await createRunLive({
      request: "用 Python 寫一個快速排序",
      scenarioId: "custom",
      userId: "unverified-student",
      conversationId: "unverified-conversation-3",
    });

    assert.equal(run.state, "UNGROUNDED");
    assert.deepEqual(run.visual?.sources ?? [], []);
    assert.ok(
      run.visual?.bullets?.some((line) => line.includes("未帶入任何私人修課資料")),
      JSON.stringify(run.visual?.bullets),
    );
  } finally {
    stub.restore();
  }
});
