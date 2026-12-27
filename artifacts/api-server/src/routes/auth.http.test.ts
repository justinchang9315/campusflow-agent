/**
 * 註冊與登入的 HTTP 層測試 —— 預設設定，也就是封測的設定。
 *
 * 2026-12-28：自助註冊改成由 `ALLOW_SELF_REGISTER` 控制，預設關閉。
 * 這一支驗的是關閉時的行為；開啟時的格式規則在 `auth-register.http.test.ts`，
 * 分成兩個檔案是因為 config.ts 在模組載入時就讀完 process.env，
 * 而 node:test 每個檔案各跑一個行程，那是唯一能讓兩種設定並存的切法。
 *
 * 同時鎖住兩條與註冊無關的安全行為（封測待辦清單 §4.1）：
 * 密碼錯與帳號不存在的回應必須一致，以及錯誤不得洩漏內部資訊。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import app from "../app";
import { createUser } from "../lib/auth";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

let counter = 0;
const freshName = (prefix = "auth-test") => `${prefix}-${(counter += 1)}`;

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

// --- 邀請制：自助註冊關閉 -----------------------------------------------

test("預設關閉自助註冊，/auth/register 一律回 403", async () => {
  const result = await post("/auth/register", {
    username: freshName("blocked"),
    password: "a-perfectly-valid-password",
  });
  assert.equal(result.status, 403, result.text);
  assert.match(String(result.body["error"]), /邀請制/);
});

test("關閉時連格式都不檢查，壞輸入同樣是 403 而不是 400", async () => {
  // 擋在解析之前是刻意的：回 400 等於告訴對方「格式對了就能註冊」，
  // 那是邀請制不該透露的事。
  for (const body of [
    {},
    { username: "ab", password: "1" },
    { username: "   ", password: "x" },
    { username: "a".repeat(65), password: "x".repeat(201) },
  ]) {
    const result = await post("/auth/register", body);
    assert.equal(result.status, 403, `${JSON.stringify(body)} → ${result.text}`);
  }
});

test("/healthz 告訴前端註冊是關的，登入頁才不會畫出按下去會失敗的表單", async () => {
  const response = await fetch(`${baseUrl}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", selfRegister: false });
});

// --- 配發的帳號照常運作 -------------------------------------------------

test("配發的帳號登入得進去，回應帶的是代號而不是真名", async () => {
  const username = freshName("ee-b");
  await createUser({ username, password: "issued-password", displayName: username });

  const login = await post("/auth/login", { username, password: "issued-password" });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.body["username"], username);
  assert.equal(login.body["displayName"], username);
});

test("帳號比對不分大小寫，所以大小寫不同不是兩個帳號", async () => {
  const username = freshName("Case");
  await createUser({ username, password: "issued-password" });

  const login = await post("/auth/login", {
    username: username.toUpperCase(),
    password: "issued-password",
  });
  assert.equal(login.status, 200, login.text);
});

// --- 安全行為 -----------------------------------------------------------

test("密碼錯與帳號不存在的回應完全一致", async () => {
  // 不一致的話，回應可以被用來列舉哪些帳號存在。
  const username = freshName("enumerate");
  await createUser({ username, password: "right-password" });

  const wrongPassword = await post("/auth/login", { username, password: "wrong" });
  const noSuchUser = await post("/auth/login", {
    username: freshName("never-issued"),
    password: "wrong",
  });

  assert.equal(wrongPassword.status, 401);
  assert.equal(noSuchUser.status, 401);
  assert.deepEqual(wrongPassword.body, noSuchUser.body);
});

test("錯誤回應不含檔案路徑、堆疊或內部模組名稱", async () => {
  for (const result of [
    await post("/auth/register", { username: "   ", password: "x" }),
    await post("/auth/login", { username: "", password: "" }),
    await post("/auth/login", { username: freshName(), password: "nope" }),
  ]) {
    assert.ok(
      !/node:internal|[A-Z]:\\|\/Users\/|at\s+\w+\s+\(/.test(result.text),
      `回應洩漏了內部資訊：${result.text}`,
    );
  }
});

test("未登入時 /auth/me 回 401，不回使用者資料", async () => {
  const response = await fetch(`${baseUrl}/auth/me`);
  assert.equal(response.status, 401);
});

test("未知端點回 JSON 404，不是一份 HTML", async () => {
  const response = await fetch(`${baseUrl}/no-such-endpoint`);
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
});
