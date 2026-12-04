/**
 * 無依據回答的標示測試。
 *
 * 只測純函式，不呼叫模型 —— 要鎖住的不是模型寫得好不好，是「標示一定在」。
 * 這條路徑現在會回答校務問題（RAG 查不到時），標示就是使用者唯一能判斷
 * 「這句話能不能拿去辦事」的依據。它不能安靜地消失。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  composeUngroundedAnswer,
  UNGROUNDED_LABELS,
  type UngroundedMode,
} from "./ungrounded";

const MODES: UngroundedMode[] = ["offtopic", "campus-miss"];

test("兩種模式都會在開頭與結尾加上標示", () => {
  for (const mode of MODES) {
    const output = composeUngroundedAnswer("模型的回答本文。", mode);
    const labels = UNGROUNDED_LABELS[mode];

    assert.ok(
      output.startsWith(labels.notice),
      `${mode} 的開頭標示不見了`,
    );
    assert.ok(output.trimEnd().endsWith(labels.footer), `${mode} 的結尾標示不見了`);
    assert.ok(output.includes("模型的回答本文。"));
  }
});

test("校務問題查不到條文時，標示明說沒有經過 RAG 確認", () => {
  const output = composeUngroundedAnswer("一般來說要先找系辦。", "campus-miss");

  assert.ok(output.includes("RAG"), "使用者要看得出是檢索沒有結果，不是沒查");
  assert.ok(output.includes("沒有校內條文依據"));
  assert.ok(
    output.includes("系辦或教務處"),
    "沒有依據的答案必須附上可以查證的去處",
  );
});

test("非校務問題用較輕的標示，不談 RAG", () => {
  const output = composeUngroundedAnswer("附近有幾家便當店。", "offtopic");

  assert.ok(output.includes("不屬於校內規章查詢"));
  assert.ok(!output.includes("RAG"), "推薦午餐沒有必要解釋檢索機制");
});

test("併用個人摘要時，會說明哪一半的數字是程式算的", () => {
  const output = composeUngroundedAnswer(
    "你目前的狀況大致是這樣。",
    "campus-miss",
    ["MY-RECORD#1", "MY-RECORD#4"],
  );

  assert.ok(output.includes("MY-RECORD#1"));
  assert.ok(output.includes("MY-RECORD#4"));
  assert.ok(
    output.includes("程式計算"),
    "整段標成「未經核對」會把學生自己的真實學分一起貶值，必須分開講",
  );
  assert.ok(output.includes("其餘說明沒有規章依據"));
});

test("沒有個人資料時不會提到個人摘要", () => {
  const output = composeUngroundedAnswer("一般做法是這樣。", "campus-miss");

  assert.ok(!output.includes("MY-RECORD"));
  assert.ok(!output.includes("程式計算"));
});

test("模型輸出前後的空白會被整理掉，標示仍在邊界上", () => {
  const output = composeUngroundedAnswer("\n\n  有內容  \n\n", "offtopic");

  assert.ok(output.startsWith(UNGROUNDED_LABELS.offtopic.notice));
  assert.ok(output.includes("有內容"));
  assert.equal(output.trimEnd(), output, "結尾不該留下多餘空行");
});
