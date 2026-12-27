/**
 * 刪除帳號、跨帳號隔離，以及上傳同意。封測待辦清單 §2 與 §4.1。
 *
 * §4.1 的清單裡原本還沒打勾的三條在這裡補齊：
 *   - 上傳未帶齊三項同意 → 403，而且確實沒有進行解析
 *   - conversation 與 run 的跨帳號存取 → 404 而不是 403
 *   - 刪除之後四張表都沒有殘留，而且別人的資料完全不受影響
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import app from "../app";
import { SESSION_COOKIE, createSession, createUser } from "../lib/auth";
import { database } from "../lib/sqlite";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

let counter = 0;

async function signUp(prefix: string) {
  const username = `${prefix}-${(counter += 1)}`;
  const password = "issued-password";
  const user = await createUser({ username, password, displayName: username });
  return { user, password, cookie: `${SESSION_COOKIE}=${createSession(user.id).token}` };
}

function send(path: string, init: RequestInit & { cookie?: string }) {
  const { cookie, ...rest } = init;
  return fetch(`${baseUrl}${path}`, {
    ...rest,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...(rest.headers ?? {}),
    },
  });
}

const countFor = (table: string, column: string, value: string): number =>
  Number(
    (
      database.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`).get(value) as {
        c: number;
      }
    ).c,
  );

// --- 上傳同意 -----------------------------------------------------------

test("上傳未帶齊三項同意回 403，而且不會去解析那份 PDF", async () => {
  const { cookie } = await signUp("consent");

  // 真的送一份壞掉的位元組。若伺服器先解析再檢查同意，pdfjs 會丟錯，
  // 狀態碼就不會是 403 —— 這一題問的正是「有沒有先檢查」。
  const notAPdf = Buffer.from("這不是 PDF，解析一定會失敗");

  for (const query of [
    "",
    "?allowParse=true",
    "?allowParse=true&allowSummary=true",
    "?allowSummary=true&allowExternalLlm=true",
  ]) {
    const response = await send(`/student-records/parse${query}`, {
      method: "POST",
      cookie,
      headers: { "content-type": "application/pdf" },
      body: notAPdf,
    });
    assert.equal(response.status, 403, `同意不齊（${query || "全無"}）應回 403`);
  }
});

test("未登入上傳是 401，不會變成同意不足的 403", async () => {
  const response = await send("/student-records/parse?allowParse=true", {
    method: "POST",
    headers: { "content-type": "application/pdf" },
    body: Buffer.from("x"),
  });
  assert.equal(response.status, 401);
});

// --- 跨帳號隔離 ---------------------------------------------------------

test("別人的對話回 404 而不是 403，錯誤碼不能用來列舉 id", async () => {
  const alice = await signUp("iso-alice");
  const bob = await signUp("iso-bob");

  const created = await send("/conversations", {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({}),
  });
  // body 只能讀一次，assert 的訊息參數是先求值的 —— 不能寫成
  // assert.equal(created.status, 201, await created.text())。
  const createdBody = (await created.json()) as { id: string };
  assert.equal(created.status, 201, JSON.stringify(createdBody));
  const conversationId = createdBody.id;

  // 403 等於承認「這個 id 存在，只是不是你的」。
  for (const [method, path] of [
    ["GET", `/conversations/${conversationId}/runs`],
    ["DELETE", `/conversations/${conversationId}`],
  ] as const) {
    const response = await send(path, { method, cookie: bob.cookie });
    assert.equal(response.status, 404, `${method} ${path} 應回 404`);
  }

  // 真正的擁有者仍然讀得到 —— 不是全部都 404 才過關。
  const owner = await send(`/conversations/${conversationId}/runs`, {
    method: "GET",
    cookie: alice.cookie,
  });
  assert.equal(owner.status, 200);
});

test("執行紀錄只列出自己的", async () => {
  const alice = await signUp("runs-alice");
  const bob = await signUp("runs-bob");

  for (const who of [alice, bob]) {
    const response = await send("/agent/runs", { method: "GET", cookie: who.cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [], "新帳號不該看到任何人的紀錄");
  }
});

// --- 刪除帳號 -----------------------------------------------------------

test("刪除帳號要重新輸入密碼，少填是 400、錯了是 401，帳號都還在", async () => {
  const { user, cookie } = await signUp("keep");

  assert.equal(
    (await send("/auth/account", { method: "DELETE", cookie, body: JSON.stringify({}) })).status,
    400,
  );
  assert.equal(
    (
      await send("/auth/account", {
        method: "DELETE",
        cookie,
        body: JSON.stringify({ password: "wrong" }),
      })
    ).status,
    401,
  );

  assert.equal(countFor("users", "id", user.id), 1, "驗證失敗不該刪掉任何東西");
});

test("未登入不能刪帳號", async () => {
  const response = await send("/auth/account", {
    method: "DELETE",
    body: JSON.stringify({ password: "issued-password" }),
  });
  assert.equal(response.status, 401);
});

test("刪除之後四張表都沒有殘留，cookie 失效，別人的資料不受影響", async () => {
  const victim = await signUp("delete-me");
  const bystander = await signUp("bystander");

  // 兩個人都留下一點痕跡。
  for (const who of [victim, bystander]) {
    const created = await send("/conversations", {
      method: "POST",
      cookie: who.cookie,
      body: JSON.stringify({}),
    });
    assert.equal(created.status, 201);
  }
  assert.equal(countFor("conversations", "user_id", victim.user.id), 1);

  const deleted = await send("/auth/account", {
    method: "DELETE",
    cookie: victim.cookie,
    body: JSON.stringify({ password: victim.password }),
  });
  assert.equal(deleted.status, 204, await deleted.text());

  for (const [table, column] of [
    ["users", "id"],
    ["sessions", "user_id"],
    ["conversations", "user_id"],
    ["agent_runs", "user_id"],
    ["agent_workspaces", "user_id"],
    ["paid_model_calls", "user_id"],
  ] as const) {
    assert.equal(countFor(table, column, victim.user.id), 0, `${table} 還有殘留`);
  }

  // 舊 cookie 立刻失效。
  const me = await send("/auth/me", { method: "GET", cookie: victim.cookie });
  assert.equal(me.status, 401);

  // 旁觀者完全不受影響。
  assert.equal(countFor("users", "id", bystander.user.id), 1);
  assert.equal(countFor("conversations", "user_id", bystander.user.id), 1);
  const stillThere = await send("/conversations", { method: "GET", cookie: bystander.cookie });
  assert.equal(stillThere.status, 200);
  assert.equal(((await stillThere.json()) as unknown[]).length, 1);
});

test("同一個帳號的多個 session 全部失效，不只是發動刪除的那一個", async () => {
  const { user, password } = await signUp("multi-session");
  const first = `${SESSION_COOKIE}=${createSession(user.id).token}`;
  const second = `${SESSION_COOKIE}=${createSession(user.id).token}`;

  assert.equal((await send("/auth/me", { method: "GET", cookie: second })).status, 200);

  const deleted = await send("/auth/account", {
    method: "DELETE",
    cookie: first,
    body: JSON.stringify({ password }),
  });
  assert.equal(deleted.status, 204);

  // 另一台裝置上開著的 session 也必須斷掉，否則「刪除」只是部分成立。
  assert.equal((await send("/auth/me", { method: "GET", cookie: second })).status, 401);
});
