/**
 * 時間代碼與衝堂的測試。
 *
 * 這裡鎖住兩件事：
 *   1. 看不懂的代碼一定回 null，不會被猜成某個星期某節。
 *   2. 衝堂判斷不依賴對代碼的解讀 —— 即使解讀規則日後被官方推翻，
 *      衝堂這個硬限制仍然正確。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  detectScheduleConflicts,
  formatSchedule,
  formatSlot,
  hasUnknownSchedule,
  parseScheduleCode,
  parseScheduleCodes,
} from "./time-code";

test("三碼代碼解讀成星期與節次", () => {
  assert.deepEqual(parseScheduleCode("108"), {
    weekday: 1,
    period: 8,
    raw: "108",
  });
  assert.deepEqual(parseScheduleCode("510"), {
    weekday: 5,
    period: 10,
    raw: "510",
  });
  assert.deepEqual(parseScheduleCode("302"), {
    weekday: 3,
    period: 2,
    raw: "302",
  });
});

test("前後空白不影響解讀", () => {
  assert.equal(parseScheduleCode("  204  ")?.weekday, 2);
});

test("看不懂的代碼回 null，不猜", () => {
  for (const input of [
    "", // 空
    "1", // 太短
    "10", // 兩碼
    "1080", // 四碼
    "abc", // 非數字
    "10A", // 混合
    "008", // 星期 0 不存在
    "808", // 星期 8 不存在
    "100", // 第 0 節不存在
    "115", // 第 15 節超出上限
  ]) {
    assert.equal(
      parseScheduleCode(input),
      null,
      `「${input}」必須回 null 而不是被猜成某個時段`,
    );
  }
});

test("一門課的代碼分成看得懂與看不懂兩組", () => {
  const result = parseScheduleCodes(["108", "109", "星期一晚上", "110"]);
  assert.equal(result.slots.length, 3);
  assert.deepEqual(result.unparsed, ["星期一晚上"]);
});

test("顯示只說星期與節次，不說鐘點", () => {
  assert.equal(formatSlot({ weekday: 1, period: 8, raw: "108" }), "星期一第 8 節");
  const text = formatSchedule(["108", "109", "110"]);
  assert.equal(text, "星期一第 8–10 節");
  // 不得出現任何時間點 —— 鐘點對照表尚未取得官方確認
  assert.ok(!/\d{1,2}:\d{2}/.test(text));
});

test("不連續的節次不會被收合成區間", () => {
  assert.equal(formatSchedule(["102", "104"]), "星期一第 2、4 節");
  assert.equal(
    formatSchedule(["102", "103", "204"]),
    "星期一第 2–3 節，星期二第 4 節",
  );
});

test("沒有時間代碼時顯示時間未定，而不是顯示空白", () => {
  assert.equal(formatSchedule([]), "時間未定");
  assert.equal(hasUnknownSchedule([]), true);
  assert.equal(hasUnknownSchedule(["  "]), true);
  assert.equal(hasUnknownSchedule(["108"]), false);
});

test("無法解讀的代碼會在顯示時被明說", () => {
  const text = formatSchedule(["108", "待補"]);
  assert.ok(text.includes("星期一第 8 節"));
  assert.ok(text.includes("無法解讀"), "不能默默吞掉看不懂的代碼");
});

// --- 衝堂 --------------------------------------------------------------

test("共用同一個代碼就是衝堂", () => {
  const conflicts = detectScheduleConflicts([
    { key: "EEB102-A", scheduleCodes: ["108", "109", "110"] },
    { key: "EEB110-A", scheduleCodes: ["110", "204"] },
  ]);

  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0], {
    a: "EEB102-A",
    b: "EEB110-A",
    codes: ["110"],
  });
});

test("沒有共用代碼就不衝堂", () => {
  const conflicts = detectScheduleConflicts([
    { key: "a", scheduleCodes: ["102", "103"] },
    { key: "b", scheduleCodes: ["202", "203"] },
  ]);
  assert.deepEqual(conflicts, []);
});

test("多重重疊會列出所有重疊的代碼", () => {
  const conflicts = detectScheduleConflicts([
    { key: "a", scheduleCodes: ["102", "103", "104"] },
    { key: "b", scheduleCodes: ["103", "104"] },
  ]);
  assert.deepEqual(conflicts[0]?.codes, ["103", "104"]);
});

test("三門課兩兩檢查，不漏掉任何一對", () => {
  const conflicts = detectScheduleConflicts([
    { key: "a", scheduleCodes: ["102"] },
    { key: "b", scheduleCodes: ["102"] },
    { key: "c", scheduleCodes: ["102"] },
  ]);
  assert.equal(conflicts.length, 3);
});

/**
 * 這一項是把界線寫進測試：衝堂只看代碼是否相同。
 * 就算 `108` 的含義將來被官方推翻，這個結論也不會跟著錯。
 */
test("衝堂判斷不依賴代碼的解讀規則", () => {
  const conflicts = detectScheduleConflicts([
    { key: "a", scheduleCodes: ["999"] },
    { key: "b", scheduleCodes: ["999"] },
  ]);

  assert.equal(parseScheduleCode("999"), null, "999 是無法解讀的代碼");
  assert.equal(conflicts.length, 1, "但相同代碼仍然必須判定為衝堂");
});

test("沒有時間的課不會跟任何課衝堂", () => {
  const conflicts = detectScheduleConflicts([
    { key: "實習", scheduleCodes: [] },
    { key: "專題", scheduleCodes: [] },
    { key: "微積分", scheduleCodes: ["108"] },
  ]);
  assert.deepEqual(conflicts, [], "時間未知不等於時間重疊，必須另外標示");
});
