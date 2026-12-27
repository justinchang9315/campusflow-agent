/**
 * 封測版的配送入口開關。封測待辦清單第 8 項。
 *
 * 預設把「文件配送協助」那張卡收起來。這一支驗三件事：卡片真的消失、
 * 同學自己送請求也叫不出來，以及其他情境沒有被連帶藏掉。
 *
 * 開關要在 app 載入前設定（config.ts 在模組求值時就讀完 process.env），
 * 所以 app 與 auth 都用動態 import —— 理由同 rate-limit.http.test.ts。
 */
import "../lib/test-env";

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

async function login(): Promise<string> {
  const user = await createUser({
    username: `delivery-${Math.random().toString(36).slice(2, 10)}`,
    password: "correct horse battery staple",
    displayName: "配送開關測試",
  });
  const session = createSession(user.id);
  return `${SESSION_COOKIE}=${session.token}`;
}

test("預設不把配送情境放進服務卡", async () => {
  const response = await fetch(`${baseUrl}/agent/dashboard`, {
    headers: { cookie: await login() },
  });
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    scenarios: { id: string }[];
  };
  const ids = body.scenarios.map((item) => item.id);

  assert.ok(!ids.includes("robot-dispatch"), `配送情境不該出現：${ids.join(", ")}`);
  // 其他情境不能被連帶藏掉 —— 這才是這個開關有沒有改過頭的檢查。
  assert.ok(ids.includes("course-advice"));
  assert.ok(ids.includes("qa-grounded"));
  assert.ok(ids.length >= 5, `其他情境應該都還在，實際只有 ${ids.length} 個`);
});

test("入口收起來時，直接送請求也叫不出配送情境", async () => {
  const cookie = await login();
  const conversation = await fetch(`${baseUrl}/conversations`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "配送" }),
  });
  const created = (await conversation.json()) as { id: string };

  const response = await fetch(`${baseUrl}/agent/runs`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      conversationId: created.id,
      scenarioId: "robot-dispatch",
      request: "幫我把加簽單送到系辦",
    }),
  });

  assert.equal(response.status, 404, await response.text());
});
