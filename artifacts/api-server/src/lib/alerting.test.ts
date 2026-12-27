/**
 * 錯誤告警的單元測試。封測待辦清單 §5 第 3 項。
 *
 * 重點不在「有沒有送出去」，而在三件會讓這條管道失去意義的事：
 * 門檻、冷卻，以及送出去的內容裡不能有同學的資料。
 */
import "./test-env";

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  recordServerError,
  resetAlerting,
  shouldWarnAboutMissingWebhook,
} from "./alerting";

beforeEach(() => {
  resetAlerting();
  delete process.env["ALERT_WEBHOOK_URL"];
});

test("累積到第五次才告警，前四次安靜", () => {
  const now = Date.now();
  for (let count = 1; count <= 4; count += 1) {
    assert.equal(recordServerError(500, now + count), false, `第 ${count} 次不該告警`);
  }
  assert.equal(recordServerError(500, now + 5), true);
});

test("視窗外的錯誤不算進來，零星的 500 不會攢成一次告警", () => {
  const now = Date.now();
  // 每 2 分鐘一次，五分鐘的視窗裡永遠湊不滿五次。
  for (let count = 0; count < 10; count += 1) {
    assert.equal(
      recordServerError(500, now + count * 2 * 60_000),
      false,
      `第 ${count + 1} 次不該告警`,
    );
  }
});

test("告警之後進入冷卻，壞掉的端點不會把管道洗版", () => {
  const now = Date.now();
  for (let count = 1; count <= 5; count += 1) recordServerError(500, now + count);

  // 冷卻期內再爆五次也不送。
  for (let count = 1; count <= 5; count += 1) {
    assert.equal(recordServerError(500, now + 60_000 + count), false);
  }
  // 冷卻過了才會再送。
  for (let count = 1; count <= 4; count += 1) {
    assert.equal(recordServerError(500, now + 16 * 60_000 + count), false);
  }
  assert.equal(recordServerError(500, now + 16 * 60_000 + 5), true);
});

test("告警之後重新累計，不是在舊帳上繼續加", () => {
  const now = Date.now();
  for (let count = 1; count <= 5; count += 1) recordServerError(500, now + count);

  // 冷卻結束後只送一次就告警，代表舊的五次沒有被清掉。
  const after = now + 16 * 60_000;
  assert.equal(recordServerError(500, after), false, "舊的累計應該已經清空");
});

test("送出去的內容只有計數與狀態碼，沒有路徑、使用者或堆疊", async () => {
  const bodies: string[] = [];
  const originalFetch = globalThis.fetch;
  process.env["ALERT_WEBHOOK_URL"] = "https://example.invalid/hook";
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(init?.body ?? "");
    return new Response("", { status: 204 });
  }) as typeof globalThis.fetch;

  try {
    const now = Date.now();
    for (let count = 1; count <= 4; count += 1) recordServerError(500, now + count);
    assert.equal(recordServerError(503, now + 5), true);

    // send() 是 void 呼叫的，讓 microtask 跑完。
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(bodies.length, 1);
    const payload = JSON.parse(bodies[0]!) as { content: string; text: string };
    assert.equal(payload.content, payload.text, "Discord 與 Slack 兩種欄位都要帶");
    assert.match(payload.content, /5 次伺服器錯誤/);
    assert.match(payload.content, /500×4/);
    assert.match(payload.content, /503×1/);
    // 這幾樣都不該出現在送給外部服務的字串裡。
    assert.ok(!/\/api\/|user|session|[A-Z]:\\|node:internal/.test(payload.content), payload.content);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("沒設定 webhook 時不送網路請求，但仍然判定為告警", async () => {
  let called = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    called = true;
    return new Response("", { status: 204 });
  }) as typeof globalThis.fetch;

  try {
    const now = Date.now();
    for (let count = 1; count <= 4; count += 1) recordServerError(500, now + count);
    assert.equal(recordServerError(500, now + 5), true, "仍然要寫進日誌");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(called, false, "沒有 webhook 就不該發出任何請求");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("正式環境沒設 webhook 時要提醒，開發環境不吵", () => {
  const nodeEnv = process.env["NODE_ENV"];
  const webhook = process.env["ALERT_WEBHOOK_URL"];
  try {
    delete process.env["ALERT_WEBHOOK_URL"];

    process.env["NODE_ENV"] = "production";
    assert.equal(shouldWarnAboutMissingWebhook(), true);

    // 設了就不該再提醒 —— 提醒一個已經做完的事情，下次就沒有人會讀了
    process.env["ALERT_WEBHOOK_URL"] = "https://example.invalid/hook";
    assert.equal(shouldWarnAboutMissingWebhook(), false);

    // 開發環境一律不吵：本機起服務的人就坐在日誌前面
    delete process.env["ALERT_WEBHOOK_URL"];
    process.env["NODE_ENV"] = "development";
    assert.equal(shouldWarnAboutMissingWebhook(), false);
  } finally {
    if (nodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = nodeEnv;
    if (webhook === undefined) delete process.env["ALERT_WEBHOOK_URL"];
    else process.env["ALERT_WEBHOOK_URL"] = webhook;
  }
});
