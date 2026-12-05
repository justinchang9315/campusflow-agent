/**
 * 學分上下限與年級建議值的測試。
 *
 * 這些數字是 knowledge/course-selection-114.md 第二條的轉錄，所以測試的
 * 重點不是算術，而是**那一條自己帶的兩個限制有沒有被程式守住**：
 * 上下限不得被套用到沒有公告的學期（由 sourceSemester 傳遞），
 * 年級不得由入學年度推算（由「建議值」與「宣告值」分離來守）。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  CREDIT_LIMIT_SOURCE_SEMESTER,
  PLANNER_SCOPE_CAVEATS,
  findCreditLimit,
  suggestGrade,
} from "./rules";

test("大一到大三是 16～25 學分", () => {
  for (const grade of [1, 2, 3]) {
    const limit = findCreditLimit(grade);
    assert.ok(limit, `${grade} 年級應該有上下限`);
    assert.equal(limit.minCredits, 16);
    assert.equal(limit.maxCredits, 25);
  }
});

test("大四是 9～25 學分", () => {
  const limit = findCreditLimit(4);
  assert.ok(limit);
  assert.equal(limit.minCredits, 9);
  assert.equal(limit.maxCredits, 25);
});

test("延修生沿用大四那一組，不會變成沒有上下限", () => {
  const limit = findCreditLimit(6);
  assert.ok(limit);
  assert.equal(limit.minCredits, 9);
  assert.equal(limit.maxCredits, 25);
});

test("年級不明時回 null，而不是給一組預設上下限", () => {
  // 回 null 的意思是「無法確定」。給預設值會讓方案宣稱檢查過一個
  // 其實沒有依據的上限 —— 那比不檢查更糟。
  assert.equal(findCreditLimit(0), null);
  assert.equal(findCreditLimit(-1), null);
  assert.equal(findCreditLimit(2.5), null);
  assert.equal(findCreditLimit(Number.NaN), null);
});

test("上下限一定帶著來源學期與文件編號", () => {
  const limit = findCreditLimit(2);
  assert.ok(limit);
  assert.equal(limit.sourceSemester, CREDIT_LIMIT_SOURCE_SEMESTER);
  assert.equal(limit.sourceDocumentId, "DEPT-COURSE");
});

test("超修額度存在但不會被加進上限", () => {
  const limit = findCreditLimit(2);
  assert.ok(limit);
  assert.equal(limit.overloadExtraCredits, 6);
  // 關鍵：maxCredits 仍然是 25。符合超修資格要成績與核可，
  // 系統看不到那兩項，不能預設學生符合。
  assert.equal(limit.maxCredits, 25);
});

test("年級建議值由入學年度與目標學期推算", () => {
  assert.equal(suggestGrade("114", "115-2"), 2);
  assert.equal(suggestGrade("112", "115-1"), 4);
  assert.equal(suggestGrade("115", "115-2"), 1);
});

test("無法推算年級時回 null，不給 1 當保底", () => {
  assert.equal(suggestGrade(null, "115-2"), null);
  assert.equal(suggestGrade("abc", "115-2"), null);
  assert.equal(suggestGrade("114", "不是學期"), null);
  // 算出 9 年級以上通常代表入學年度解析錯了，不要把它當成延修生。
  assert.equal(suggestGrade("100", "115-2"), null);
});

test("規劃器的範圍限制包含「目錄只有本系開課」這一句", () => {
  // 這句話必須隨每份方案送到學生眼前：目錄沒有通識與共同必修，
  // 方案排不到那些課，不能讓學生以為課表已經完整。
  assert.ok(
    PLANNER_SCOPE_CAVEATS.some(
      (text) => text.includes("通識") && text.includes("共同必修"),
    ),
  );
});
