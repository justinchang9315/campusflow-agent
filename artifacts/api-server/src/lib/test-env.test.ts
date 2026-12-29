/**
 * 守門：測試行程不得連到開發用的資料庫。
 *
 * **這支刻意不 import `./test-env`。** 它驗的不是那個檔會不會動，而是
 * 「跑測試的人不必記得任何事」—— 隔離由 package.json 的 test script
 * 用 `--import` 保證，每個測試檔都吃得到，包含忘了加第一行 import 的新檔。
 *
 * 會有這支是因為真的差一點出事：38 個測試檔裡有 9 個沒有載入 test-env，
 * 其中 grounded-answer.test.ts 的 import 鏈是
 * `offerings.ts → ../auth → ./sqlite`，而 sqlite.ts 的預設路徑就是
 * `.data/campus-agent.sqlite`。那顆資料庫裡有真的帳號與對話，而每個
 * import sqlite.ts 的模組都會在載入時跑 CREATE TABLE／ALTER TABLE。
 *
 * 這支失敗時不要改它，去看 test script 的 `--import` 還在不在。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { databaseIsInMemory } from "./sqlite";
import { config } from "./config";

test("測試行程連的是記憶體資料庫，不是開發資料庫", () => {
  assert.equal(
    process.env["CAMPUSFLOW_DB_PATH"],
    ":memory:",
    "CAMPUSFLOW_DB_PATH 沒有被設成 :memory:；檢查 package.json 的 test script 有沒有 --import ./src/lib/test-env.ts",
  );
  // 連線是在 sqlite.ts 求值時就開好的，所以這一條才是真的證據：
  // 環境變數設對、但設得太晚的話，這裡會是 false。
  assert.equal(databaseIsInMemory, true, "資料庫連線不是 :memory:，表示環境變數設得比 sqlite.ts 的求值還晚");
  assert.equal(config.databasePath, ":memory:");
});

test("測試行程的日誌與速率限制也已經就位", () => {
  // 與資料庫同一個來源。這兩項壞掉不會毀資料，但會讓輸出難讀、
  // 讓 HTTP 測試被自己的防護擋下來，症狀看起來像測試本身的 bug。
  assert.equal(process.env["LOG_LEVEL"], "silent");
  assert.equal(process.env["AUTH_RATE_LIMIT_PER_10MIN"], "100000");
  assert.equal(process.env["MODEL_RATE_LIMIT_PER_MINUTE"], "100000");
});
