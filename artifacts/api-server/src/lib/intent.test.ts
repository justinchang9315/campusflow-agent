/**
 * 排課請求的可重現比對。
 *
 * 這一支的重點是**不要誤判**。沒命中的說法會交給 LLM 分類器處理，
 * 所以漏掉只是多一次 API 呼叫；但把「下學期可以修幾學分」這種真正的
 * 規章問題帶離 RAG，學生會得到一個沒有條文依據的回答 —— 那是實際的損失。
 *
 * 正面案例的第一條就是使用者實際打進去的那一句。
 */
import "./test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { classifyIntent, inferCoursePlanningRequest } from "./intent";
import { config } from "./config";

const PLANNING = [
  // 使用者實際輸入的那一句（2026-12-06）
  "根據我的修課紀錄幫我預排下學期的課表然後生成圖片給我",
  "幫我排下學期的課",
  "可以幫我安排課表嗎",
  "我想規劃下學期的課程",
  "幫我選課",
  "幫我排一下課表",
  "課表幫我排一下",
  "預排課表",
  "依我的紀錄幫我排剩下要修的課",
  "幫我排下學期 18 學分的課",
  "課表怎麼排",
  "可以幫我湊出 16 學分的課嗎",
  "為什麼這樣排課",
  "可以說明這份課表的安排嗎",
  "我的課表為什麼這樣排",
  "請推薦幾門課，再幫我排進下學期的課表",
];

const NOT_PLANNING = [
  // 規章問題：答案在條文裡，不是一張課表
  "下學期可以修幾學分",
  "選課什麼時候開始",
  "選課規定是什麼",
  "畢業要修幾學分",
  "我還差哪些必修",
  "學分抵免要找哪個單位",
  // 流程問題，而且句子裡同時有「課」與「選」
  "課程滿了，要怎麼加簽",
  "資料結構人數滿了，我要怎麼加簽？",
  "加退選的時間是什麼時候",
  "停修要怎麼申請",
  "兩門課衝堂了怎麼辦",
  // 動作與閒聊
  "幫我送公文到系辦",
  "幫我解鎖收件櫃",
  "你好",
  "你能做什麼",
  // 一般知識
  "什麼是機器學習",
  "推薦附近的午餐",
  "幫我選哪一門通識課比較適合初學者？",
  "幫我選哪一門課排在下午比較適合？",
  "不要幫我排課表，只要推薦通識課",
];

test("明確的排課請求都被認出來", () => {
  for (const text of PLANNING) {
    assert.equal(
      inferCoursePlanningRequest(text),
      true,
      `應該判定為排課請求：${text}`,
    );
  }
});

test("模型把推薦誤判成排課時仍保留唯讀查詢", async (t) => {
  const content = '{"lane":"COURSE_PLANNING","reason":"test classification"}';
  const payloads = {
    ollama: { message: { content } }, openai: { choices: [{ message: { content } }] },
    gemini: { candidates: [{ content: { parts: [{ text: content }] } }] },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(payloads[config.llmProvider]));
  const result = await classifyIntent("幫我選哪一門通識課比較適合初學者？");
  assert.equal(result.lane, "CAMPUS_RULE");
});

test("規章、流程、動作與閒聊都不會被誤判成排課", () => {
  for (const text of NOT_PLANNING) {
    assert.equal(
      inferCoursePlanningRequest(text),
      false,
      `不該判定為排課請求：${text}`,
    );
  }
});

test("加簽那一類的句子即使有排課字樣也不算排課", () => {
  // 排除清單優先於樣式比對：這些問的是流程，答案在規章裡。
  assert.equal(inferCoursePlanningRequest("幫我排課，然後順便加簽"), false);
  assert.equal(inferCoursePlanningRequest("課表排好了但要加退選"), false);
});
