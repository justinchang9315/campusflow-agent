/**
 * 註冊與登入的 HTTP 層測試。
 *
 * 寫這一支的直接原因是 2026-12-10 為了方便測試而**放寬**了帳號與密碼的
 * 格式限制。放寬本身是刻意的，但那表示「哪些輸入會被接受」從此是一個
 * 需要被記錄下來的決定，而不是一條沒人動過的預設值 ——
 * 之後要把限制加回來時，改動會讓這裡先失敗，而那正是想要的提醒。
 *
 * 同時補上原本缺的兩條安全行為（封測待辦清單 §4.1）：
 * 密碼錯與帳號不存在的回應必須一致，以及錯誤不得洩漏內部資訊。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import app from "../app";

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

// --- 放寬後仍然被接受的輸入 ---------------------------------------------

test("短帳號、短密碼與非英數字元現在都可以註冊", async () => {
  // 這三項原本都會被擋：帳號 3 字下限、密碼 8 字下限、帳號字元集。
  // 放寬是為了測試方便，不是因為它們沒有價值。
  for (const [username, password] of [
    [freshName("ab"), "1"],
    [`${freshName()}@測試`, "x"],
    [`${freshName()} 中文帳號`, "密碼"],
  ] as const) {
    const result = await post("/auth/register", { username, password });
    assert.equal(
      result.status,
      201,
      `應該註冊成功：${username} / ${result.text}`,
    );
  }
});

test("放寬之後，剛註冊的帳號馬上登入得進去", async () => {
  const username = freshName("login");
  const password = "1";

  assert.equal((await post("/auth/register", { username, password })).status, 201);

  const login = await post("/auth/login", { username, password });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.body["username"], username);
});

test("帳號比對不分大小寫，所以大小寫不同不是兩個帳號", async () => {
  const username = freshName("Case");
  assert.equal(
    (await post("/auth/register", { username, password: "x" })).status,
    201,
  );

  const again = await post("/auth/register", {
    username: username.toUpperCase(),
    password: "x",
  });
  assert.equal(again.status, 409, "大小寫不同仍應視為同一個帳號");
});

// --- 放寬之後仍然要擋的輸入 ---------------------------------------------

test("帳號只有空白時被擋下", async () => {
  // zod 的 minLength 看的是原字串，所以 "   " 會通過形狀檢查。
  // 它會被 trim 後寫入，空字串讓 username_fold 的唯一性失去意義。
  const result = await post("/auth/register", {
    username: "   ",
    password: "x",
  });
  assert.equal(result.status, 400);
  assert.match(String(result.body["error"]), /空白/);
});

test("缺帳號或缺密碼仍然是 400", async () => {
  assert.equal((await post("/auth/register", { password: "x" })).status, 400);
  assert.equal(
    (await post("/auth/register", { username: freshName() })).status,
    400,
  );
  assert.equal(
    (await post("/auth/register", { username: "", password: "x" })).status,
    400,
  );
});

test("長度上限仍然有效 —— 它不是測試的阻礙，不該一起拿掉", async () => {
  // 密碼上限：scrypt 是刻意慢的 KDF，無上限的輸入等於一個很便宜的
  // 消耗伺服器 CPU 的方法。
  const longPassword = await post("/auth/register", {
    username: freshName("long-pw"),
    password: "x".repeat(201),
  });
  assert.equal(longPassword.status, 400);

  // 帳號上限：它會進一個有 UNIQUE 索引的欄位。
  const longUsername = await post("/auth/register", {
    username: "a".repeat(65),
    password: "x",
  });
  assert.equal(longUsername.status, 400);
});

// --- 安全行為（與放寬無關，原本就該有） ---------------------------------

test("密碼錯與帳號不存在的回應完全一致", async () => {
  // 不一致的話，回應可以被用來列舉哪些帳號存在。
  const username = freshName("enumerate");
  assert.equal(
    (await post("/auth/register", { username, password: "right" })).status,
    201,
  );

  const wrongPassword = await post("/auth/login", {
    username,
    password: "wrong",
  });
  const noSuchUser = await post("/auth/login", {
    username: freshName("never-registered"),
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
    await post("/auth/register", { username: "a".repeat(65), password: "x" }),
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
