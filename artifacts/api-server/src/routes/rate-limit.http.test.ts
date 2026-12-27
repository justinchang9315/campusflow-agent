/**
 * 速率限制套在真實端點上的行為。封測待辦清單 §5 第 2 項。
 *
 * `middlewares/rate-limit.test.ts` 驗的是視窗邏輯；這一支驗的是
 * 「它真的掛在該掛的端點上」，以及 429 的形狀。這兩件事分開，是因為
 * 其他 HTTP 測試會把上限調到形同關閉（見 lib/test-env.ts），
 * 若沒有這一支，那些端點上到底有沒有限制就沒有人驗。
 *
 * 上限要在 app 載入前設定：config.ts 在模組求值時就讀完 process.env。
 * 所以 app 與 auth 都用動態 import —— ESM 會先把所有 import 宣告求值完
 * 才執行模組本體，而 `../lib/auth` 會順著 sqlite 把 config 一起拉進來。
 * 寫成靜態 import 的話，下面這兩行賦值永遠太遲。
 */
import "../lib/test-env";

process.env["AUTH_RATE_LIMIT_PER_10MIN"] = "3";
process.env["MODEL_RATE_LIMIT_PER_MINUTE"] = "2";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";

const { default: app } = await import("../app");
const { SESSION_COOKIE, createSession, createUser } = await import("../lib/auth");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

test("登入端點超過上限回 429，而且帶 Retry-After", async () => {
  const attempt = () =>
    fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "nobody", password: "wrong" }),
    });

  // 失敗的嘗試也要計數 —— 不然猜密碼完全不受限制，而那正是要擋的行為。
  for (let count = 0; count < 3; count += 1) {
    assert.equal((await attempt()).status, 401, `第 ${count + 1} 次應該是 401`);
  }

  const blocked = await attempt();
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0, "要有 Retry-After");
  assert.match(String(((await blocked.json()) as { error?: string }).error), /稍後再試/);
});

test("會呼叫模型的端點依帳號計數，別人不受影響", async () => {
  const [alice, bob] = await Promise.all([
    createUser({ username: "rl-alice", password: "issued-password" }),
    createUser({ username: "rl-bob", password: "issued-password" }),
  ]);
  const cookieFor = (userId: string) => `${SESSION_COOKIE}=${createSession(userId).token}`;

  const ask = (cookie: string) =>
    fetch(`${baseUrl}/agent/runs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      // 刻意送壞的 body：要驗的是限制有沒有掛上，不是模型回什麼。
      // 限制在 handler 之前，所以 400 一樣會被計數。
      body: JSON.stringify({}),
    });

  const aliceCookie = cookieFor(alice.id);
  for (let count = 0; count < 2; count += 1) {
    const response = await ask(aliceCookie);
    assert.notEqual(response.status, 429, `第 ${count + 1} 次不該被擋`);
  }
  assert.equal((await ask(aliceCookie)).status, 429);

  // bob 的額度是自己的。
  assert.notEqual((await ask(cookieFor(bob.id))).status, 429);
});

test("未登入的請求不吃使用者額度，它們本來就會被 401 擋掉", async () => {
  for (let count = 0; count < 10; count += 1) {
    const response = await fetch(`${baseUrl}/agent/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 401, `第 ${count + 1} 次應該是 401 而不是 429`);
  }
});
