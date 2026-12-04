/**
 * 狀態機測試（11_18Agent.md §5.2）。
 *
 * 這裡鎖住的是「哪些路徑不存在」：終結狀態不可逆、不能跳過收集偏好直接
 * 進入審閱、也不能從 CREATED 一步跳到 PLANNING。純函式，不需要資料庫。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVE_STATUSES,
  TERMINAL_STATUSES,
  allowedTransitions,
  canTransition,
  isActiveStatus,
  isTerminalStatus,
} from "./state-machine";
import type { WorkspaceStatus } from "./types";

const ALL: WorkspaceStatus[] = [...ACTIVE_STATUSES, ...TERMINAL_STATUSES];

test("active 與 terminal 是互斥且涵蓋全部狀態", () => {
  assert.equal(ALL.length, 9);
  for (const status of ALL) {
    assert.notEqual(
      isActiveStatus(status),
      isTerminalStatus(status),
      `${status} 必須剛好屬於其中一邊`,
    );
  }
});

test("任一 active 狀態都能被標記為過期、取消或完成", () => {
  for (const status of ACTIVE_STATUSES) {
    assert.ok(canTransition(status, "EXPIRED"), `${status} → EXPIRED`);
    assert.ok(canTransition(status, "CANCELLED"), `${status} → CANCELLED`);
    // 學生隨時可以按「完成並清除資料」，即使還沒產生任何課表。
    assert.ok(canTransition(status, "COMPLETED"), `${status} → COMPLETED`);
  }
});

test("終結狀態不可逆", () => {
  for (const from of TERMINAL_STATUSES) {
    assert.deepEqual(allowedTransitions(from), []);
    for (const to of ALL) {
      assert.equal(
        canTransition(from, to),
        false,
        `${from} 不應該能再轉到 ${to}`,
      );
    }
  }
});

test("不能跳過中間步驟", () => {
  assert.equal(canTransition("CREATED", "PLANNING"), false);
  assert.equal(canTransition("CREATED", "REVIEWING_PLAN"), false);
  assert.equal(canTransition("WAITING_FOR_RECORD", "REVIEWING_PLAN"), false);
  assert.equal(canTransition("COLLECTING_PREFERENCES", "REVIEWING_PLAN"), false);
});

test("確認修課資料後可以進入收集偏好", () => {
  assert.ok(canTransition("WAITING_FOR_RECORD", "COLLECTING_PREFERENCES"));
  assert.ok(canTransition("RECORD_PREVIEW", "COLLECTING_PREFERENCES"));
  assert.ok(canTransition("COLLECTING_PREFERENCES", "PLANNING"));
  assert.ok(canTransition("PLANNING", "REVIEWING_PLAN"));
});

test("審閱中可以要求重排，規劃失敗可以退回補條件", () => {
  assert.ok(canTransition("REVIEWING_PLAN", "PLANNING"));
  assert.ok(canTransition("PLANNING", "COLLECTING_PREFERENCES"));
});

test("預覽被否決時回到等待上傳，而不是作廢整個工作區", () => {
  assert.ok(canTransition("RECORD_PREVIEW", "WAITING_FOR_RECORD"));
});

test("同狀態不算合法轉換", () => {
  for (const status of ALL) {
    assert.equal(canTransition(status, status), false);
  }
});
