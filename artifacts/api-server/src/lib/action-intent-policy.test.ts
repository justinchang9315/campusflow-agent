import assert from "node:assert/strict";
import test from "node:test";
import {
  enforceActionPolicy,
  hasExplicitLockerAction,
  inferExplicitAction,
} from "./action-intent-policy";

test("無法親自跑加簽流程會對應文件配送", () => {
  assert.equal(
    inferExplicitAction("我明天沒有時間跑加簽流程你可以協助我跑流程嗎"),
    "robot-dispatch",
  );
  assert.equal(
    inferExplicitAction("我今天在醫院回不去，沒辦法親自跑系辦，加簽單怎麼辦？"),
    "robot-dispatch",
  );
});

test("一般加簽詢問仍走校規查詢，不會直接派送", () => {
  assert.equal(inferExplicitAction("資料結構人數滿了，我要怎麼加簽？"), null);
  assert.equal(inferExplicitAction("加簽流程有哪些步驟？"), null);
});

test("明確的文件代送與機器人派送會對應文件配送", () => {
  assert.equal(inferExplicitAction("請幫我把公文送到系辦"), "robot-dispatch");
  assert.equal(inferExplicitAction("可以派機器人送文件嗎？"), "robot-dispatch");
});

test("只有明確櫃門開啟語意才允許解鎖情境", () => {
  assert.equal(hasExplicitLockerAction("幫我解鎖收件櫃"), true);
  assert.equal(inferExplicitAction("幫我解鎖收件櫃"), "sensitive-approval");
  assert.equal(hasExplicitLockerAction("請協助我跑加簽流程"), false);
  assert.equal(
    enforceActionPolicy("請協助我跑加簽流程", "sensitive-approval"),
    null,
  );
});

test("確定性規則會覆寫模型選錯的 action", () => {
  assert.equal(
    enforceActionPolicy(
      "我沒有時間跑加簽流程，可以協助我跑流程嗎？",
      "sensitive-approval",
    ),
    "robot-dispatch",
  );
});
