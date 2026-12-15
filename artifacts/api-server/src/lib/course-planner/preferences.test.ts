/**
 * 規劃偏好的驗證與儲存測試。
 *
 * 偏好不是「使用者設定」那種可以寬鬆處理的東西：年級決定學分上下限，
 * 目標學期決定開課清單。一個被寬鬆接受的壞值會變成具體的學分數字
 * 送到學生眼前，所以這裡測的是**它有沒有拒絕該拒絕的輸入**。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  deletePreferences,
  findPreferences,
  savePreferences,
  validatePreferences,
} from "./preferences";

const valid = {
  targetSemester: "115-2",
  currentGrade: 2,
  desiredCredits: 18,
  workloadPreference: "balanced",
  careerGoals: ["smart-info"],
  unavailableWeekdays: [5],
  unavailableSlots: ["108"],
  preferredCourseCodes: ["eeb211"],
  avoidedCourseCodes: ["EEB216"],
  notes: "想留星期五去實習",
};

function errorFields(input: Record<string, unknown>): string[] {
  const result = validatePreferences(input);
  assert.equal(result.ok, false, "這份輸入應該被拒絕");
  return result.errors.map((error) => error.field);
}

test("合法輸入通過，課號正規化成大寫並排序", () => {
  const result = validatePreferences({
    ...valid,
    preferredCourseCodes: ["eeb211", "EEB110", "eeb211"],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.preferredCourseCodes, ["EEB110", "EEB211"]);
  assert.equal(result.value.targetSemester, "115-2");
  assert.equal(result.value.currentGrade, 2);
  assert.equal(result.value.desiredCredits, 18);
});

test("學期格式錯誤會被指名", () => {
  assert.deepEqual(errorFields({ ...valid, targetSemester: "115" }), [
    "targetSemester",
  ]);
  assert.deepEqual(errorFields({ ...valid, targetSemester: "2026 春" }), [
    "targetSemester",
  ]);
});

test("年級必須是 1～8 的整數", () => {
  assert.deepEqual(errorFields({ ...valid, currentGrade: 0 }), ["currentGrade"]);
  assert.deepEqual(errorFields({ ...valid, currentGrade: 9 }), ["currentGrade"]);
  assert.deepEqual(errorFields({ ...valid, currentGrade: 2.5 }), [
    "currentGrade",
  ]);
  assert.deepEqual(errorFields({ ...valid, currentGrade: "二" }), [
    "currentGrade",
  ]);
});

test("希望學分可以留空，但不能是離譜的數字", () => {
  const empty = validatePreferences({ ...valid, desiredCredits: null });
  assert.equal(empty.ok, true);
  if (empty.ok) assert.equal(empty.value.desiredCredits, null);

  assert.deepEqual(errorFields({ ...valid, desiredCredits: 99 }), [
    "desiredCredits",
  ]);
  assert.deepEqual(errorFields({ ...valid, desiredCredits: -3 }), [
    "desiredCredits",
  ]);
});

test("負荷偏好只接受三個值", () => {
  assert.deepEqual(errorFields({ ...valid, workloadPreference: "normal" }), [
    "workloadPreference",
  ]);
});

test("無法識別的發展方向會被拒絕，不會被靜默丟掉", () => {
  // 靜默丟掉的話，學生在畫面上看到自己選了某個方向，
  // 但排序完全沒有把它算進去 —— 那是比報錯更糟的結果。
  assert.deepEqual(errorFields({ ...valid, careerGoals: ["quantum"] }), [
    "careerGoals",
  ]);
});

test("七天都排除會被拒絕", () => {
  assert.deepEqual(
    errorFields({ ...valid, unavailableWeekdays: [1, 2, 3, 4, 5, 6, 7] }),
    ["unavailableWeekdays"],
  );
});

test("不可上課時段必須是三碼時間代碼", () => {
  assert.deepEqual(errorFields({ ...valid, unavailableSlots: ["星期五早上"] }), [
    "unavailableSlots",
  ]);
  assert.deepEqual(errorFields({ ...valid, unavailableSlots: ["18"] }), [
    "unavailableSlots",
  ]);
});

test("同一門課同時列為必選與不想選會被拒絕", () => {
  // 系統不替學生裁決哪一邊才是他的真意（§8：不得靜默修改規劃條件）。
  const fields = errorFields({
    ...valid,
    preferredCourseCodes: ["EEB211"],
    avoidedCourseCodes: ["EEB211"],
  });
  assert.ok(fields.includes("preferredCourseCodes/avoidedCourseCodes"));
});

test("看不懂的課號會被拒絕", () => {
  assert.deepEqual(errorFields({ ...valid, preferredCourseCodes: ["隨便"] }), [
    "preferredCourseCodes",
  ]);
});

test("存檔後讀回來的值完全相同，重複存是更新不是新增", () => {
  const result = validatePreferences(valid);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  savePreferences("ws-pref-1", result.value);
  const first = findPreferences("ws-pref-1");
  assert.ok(first);
  assert.equal(first.targetSemester, "115-2");
  assert.deepEqual(first.careerGoals, ["smart-info"]);
  assert.deepEqual(first.unavailableWeekdays, [5]);
  assert.deepEqual(first.unavailableSlots, ["108"]);
  assert.equal(first.notes, "想留星期五去實習");

  const changed = validatePreferences({ ...valid, currentGrade: 4, notes: null });
  assert.equal(changed.ok, true);
  if (!changed.ok) return;
  savePreferences("ws-pref-1", changed.value);

  const second = findPreferences("ws-pref-1");
  assert.ok(second);
  assert.equal(second.currentGrade, 4);
  assert.equal(second.notes, null);
});

test("不同 Workspace 的偏好互不影響，刪除只刪自己那一份", () => {
  const result = validatePreferences(valid);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  savePreferences("ws-pref-a", result.value);
  savePreferences("ws-pref-b", { ...result.value, currentGrade: 3 });

  assert.equal(deletePreferences("ws-pref-a"), true);
  assert.equal(findPreferences("ws-pref-a"), null);

  const kept = findPreferences("ws-pref-b");
  assert.ok(kept);
  assert.equal(kept.currentGrade, 3);
});

test("刪除不存在的 Workspace 回 false，不丟錯", () => {
  assert.equal(deletePreferences("ws-does-not-exist"), false);
});
