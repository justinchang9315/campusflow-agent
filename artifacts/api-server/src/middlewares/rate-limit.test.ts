/**
 * 速率限制的單元測試。封測待辦清單 §5 第 2 項。
 *
 * 用假的 req/res 而不是把整個 app 掛起來：要驗的是視窗邏輯，
 * 而視窗邏輯唯一難的地方（失敗的嘗試算不算、視窗怎麼滑動）
 * 跟 HTTP 沒有關係。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { rateLimit } from "./rate-limit";

type Result = { status: number | null; body: unknown; retryAfter: string | null };

function run(
  handler: ReturnType<typeof rateLimit>,
  request: Partial<Request>,
): Result & { passed: boolean } {
  const result: Result = { status: null, body: null, retryAfter: null };
  let passed = false;

  const res = {
    setHeader(name: string, value: string) {
      if (name.toLowerCase() === "retry-after") result.retryAfter = value;
    },
    status(code: number) {
      result.status = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
  } as unknown as Response;

  handler({ path: "/test", ...request } as Request, res, () => {
    passed = true;
  });

  return { ...result, passed };
}

const limiter = () =>
  rateLimit({ windowMs: 1000, max: 3, key: (req) => req.ip ?? null, message: "太多了" });

test("視窗內超過上限就回 429，並附上 Retry-After", () => {
  const handler = limiter();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal(run(handler, { ip: "1.1.1.1" }).passed, true, `第 ${attempt + 1} 次應放行`);
  }

  const blocked = run(handler, { ip: "1.1.1.1" });
  assert.equal(blocked.passed, false);
  assert.equal(blocked.status, 429);
  assert.deepEqual(blocked.body, { error: "太多了", retryAfter: 1 });
  assert.equal(blocked.retryAfter, "1");
});

test("不同的鍵各自計數，一個人用完不會鎖住別人", () => {
  const handler = limiter();
  for (let attempt = 0; attempt < 4; attempt += 1) run(handler, { ip: "1.1.1.1" });

  assert.equal(run(handler, { ip: "1.1.1.1" }).passed, false);
  assert.equal(run(handler, { ip: "2.2.2.2" }).passed, true);
});

test("key 回傳 null 的請求完全不計數", () => {
  // 這是「未登入就不套使用者上限」那條路：那些請求會先被 401 擋掉。
  const handler = rateLimit({ windowMs: 1000, max: 1, key: () => null, message: "太多了" });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    assert.equal(run(handler, {}).passed, true);
  }
});

test("視窗是滑動的：舊的時間戳過期之後又可以通過", async () => {
  const handler = rateLimit({
    windowMs: 60,
    max: 2,
    key: (req) => req.ip ?? null,
    message: "太多了",
  });

  assert.equal(run(handler, { ip: "3.3.3.3" }).passed, true);
  assert.equal(run(handler, { ip: "3.3.3.3" }).passed, true);
  assert.equal(run(handler, { ip: "3.3.3.3" }).passed, false);

  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(run(handler, { ip: "3.3.3.3" }).passed, true, "視窗過了應重新放行");
});

test("被擋下的那一次不累進計數，持續重試不會把自己永遠鎖住", async () => {
  // 若 429 也往 hits 裡塞，一個傻傻重試的客戶端會不斷把視窗往後推，
  // 即使它早就該被放行了也還是被鎖著。
  const handler = rateLimit({
    windowMs: 60,
    max: 1,
    key: (req) => req.ip ?? null,
    message: "太多了",
  });

  assert.equal(run(handler, { ip: "4.4.4.4" }).passed, true);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(run(handler, { ip: "4.4.4.4" }).passed, false);
  }

  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(run(handler, { ip: "4.4.4.4" }).passed, true, "重試不該延長鎖定");
});
