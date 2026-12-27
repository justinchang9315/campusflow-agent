/**
 * 自助註冊開啟時的格式規則。
 *
 * 這些限制在 2026-12-10 為了方便測試而拿掉，2026-12-28 隨著
 * `ALLOW_SELF_REGISTER`（預設關閉）一起還原。封測不會開這個旗標，所以
 * 這些規則在封測期間不會作用 —— 它們的意義是讓那個開關可以安全地被打開。
 * 沒有這一支，開關會變成一個沒有人驗過的分支。
 *
 * 旗標要在 app 載入前設定：config.ts 在模組求值時就讀完 process.env。
 * 所以這裡用動態 import，而不是檔案頂端的 import 宣告。
 */
import "../lib/test-env";

process.env["ALLOW_SELF_REGISTER"] = "true";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";

const { default: app } = await import("../app");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

let counter = 0;
const freshName = (prefix = "reg-test") => `${prefix}-${(counter += 1)}`;

async function post(path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  return { status: response.status, body: parsed, text };
}

test("旗標打開時 /healthz 說得出來，登入頁才會把註冊分頁畫出來", async () => {
  const response = await fetch(`${baseUrl}/healthz`);
  assert.deepEqual(await response.json(), { status: "ok", selfRegister: true });
});

test("合格的帳號密碼註冊成功，而且馬上登入得進去", async () => {
  const username = freshName();
  const password = "long-enough-pw";

  const registered = await post("/auth/register", { username, password });
  assert.equal(registered.status, 201, registered.text);

  const login = await post("/auth/login", { username, password });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.body["username"], username);
});

test("帳號下限與字元集：短帳號和非英數字元都被擋下", async () => {
  // 下限的原意是避免同學把自己的常用密碼設成 1 碼；字元集是為了讓代號
  // 可以口頭轉達，中文與空白在紙條上抄不準。
  for (const username of ["ab", "有中文的帳號", "has space", "quote\"mark"]) {
    const result = await post("/auth/register", { username, password: "long-enough-pw" });
    assert.equal(result.status, 400, `${username} 應該被擋：${result.text}`);
  }
});

test("密碼下限：7 字不行，8 字可以", async () => {
  assert.equal(
    (await post("/auth/register", { username: freshName(), password: "7chars." })).status,
    400,
  );
  assert.equal(
    (await post("/auth/register", { username: freshName(), password: "8chars.." })).status,
    201,
  );
});

test("長度上限仍然有效 —— 它和下限的理由不同，不會一起變動", async () => {
  // 密碼上限：scrypt 是刻意慢的 KDF，無上限的輸入等於一個很便宜的
  // 消耗伺服器 CPU 的方法。
  assert.equal(
    (await post("/auth/register", { username: freshName(), password: "x".repeat(201) })).status,
    400,
  );
  // 帳號上限：它會進一個有 UNIQUE 索引的欄位。
  assert.equal(
    (await post("/auth/register", { username: "a".repeat(65), password: "long-enough-pw" })).status,
    400,
  );
});

test("缺帳號或缺密碼是 400，全是空白的帳號也是", async () => {
  assert.equal((await post("/auth/register", { password: "long-enough-pw" })).status, 400);
  assert.equal((await post("/auth/register", { username: freshName() })).status, 400);
  assert.equal(
    (await post("/auth/register", { username: "   ", password: "long-enough-pw" })).status,
    400,
  );
});

test("重複註冊回 409，大小寫不同仍視為同一個帳號", async () => {
  const username = freshName("Dup");
  assert.equal(
    (await post("/auth/register", { username, password: "long-enough-pw" })).status,
    201,
  );
  const again = await post("/auth/register", {
    username: username.toUpperCase(),
    password: "long-enough-pw",
  });
  assert.equal(again.status, 409, again.text);
});

test("格式錯誤的回應不洩漏內部資訊", async () => {
  for (const result of [
    await post("/auth/register", { username: "ab", password: "x" }),
    await post("/auth/register", { username: "a".repeat(65), password: "long-enough-pw" }),
  ]) {
    assert.ok(
      !/node:internal|[A-Z]:\\|\/Users\/|at\s+\w+\s+\(/.test(result.text),
      `回應洩漏了內部資訊：${result.text}`,
    );
  }
});
