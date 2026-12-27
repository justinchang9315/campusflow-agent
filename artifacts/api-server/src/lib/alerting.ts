/**
 * 伺服器錯誤告警。封測待辦清單 §5 第 3 項：「500 連續發生時我會知道」。
 *
 * 封測期間沒有人盯著日誌。一個壞掉的端點可以安靜地壞上一整天，而同學
 * 只會覺得「這東西不太能用」然後不再打開它 —— 他們多半不會回報，
 * 回報也多半說不清楚是哪一步。所以需要一個主動推出來的管道。
 *
 * 用「視窗內累計」而不是「連續」：任何一個成功的請求都會把「連續」
 * 歸零，而同學們同時在用的時候，連續幾乎不可能成立，條件等於永遠不觸發。
 *
 * **送出去的內容只有計數與狀態碼。** 不送路徑、使用者、堆疊或請求內容 ——
 * webhook 的另一端是外部服務，而這個系統處理的是同學的修課資料。
 * 告警的工作是叫你去看日誌，不是取代日誌。
 */
import { logger } from "./logger";

/** 視窗內累積到這個數量就告警。 */
const THRESHOLD = 5;
/** 視窗長度。 */
const WINDOW_MS = 5 * 60 * 1000;
/** 告警之間的最短間隔，避免壞掉的端點把 webhook 洗版。 */
const COOLDOWN_MS = 15 * 60 * 1000;

let events: Array<{ at: number; status: number }> = [];
let lastAlertAt = 0;

function webhookUrl(): string {
  return (process.env["ALERT_WEBHOOK_URL"] ?? "").trim();
}

/**
 * Discord 與 Slack 的 incoming webhook 都吃 `{"content": "..."}` 或
 * `{"text": "..."}`，兩個欄位一起送，哪一邊都認得。
 */
async function send(message: string): Promise<void> {
  const url = webhookUrl();
  if (!url) return;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: message, text: message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      logger.error({ status: response.status }, "Alert webhook rejected the message");
    }
  } catch (error) {
    // 告警管道自己壞掉不能把請求帶倒。
    logger.error({ err: error }, "Alert webhook failed");
  }
}

/**
 * 記一次伺服器端錯誤（5xx）。達到門檻就送告警。
 *
 * 回傳是否送出，只為了讓測試不必等 webhook。
 */
export function recordServerError(status: number, now = Date.now()): boolean {
  events = events.filter((event) => now - event.at < WINDOW_MS);
  events.push({ at: now, status });

  if (events.length < THRESHOLD) return false;
  if (now - lastAlertAt < COOLDOWN_MS) return false;

  lastAlertAt = now;
  const counts = new Map<number, number>();
  for (const event of events) counts.set(event.status, (counts.get(event.status) ?? 0) + 1);
  const breakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([code, count]) => `${code}×${count}`)
    .join("、");

  const minutes = Math.round(WINDOW_MS / 60_000);
  const message =
    `⚠️ CampusFlow：${minutes} 分鐘內有 ${events.length} 次伺服器錯誤（${breakdown}）。請查看伺服器日誌。`;

  // 日誌一定要留，不管 webhook 有沒有設定 —— 沒設定時這就是唯一的紀錄。
  logger.fatal({ count: events.length, breakdown, windowMinutes: minutes }, "Server error burst");
  void send(message);

  // 告警之後清空，下一次是重新累計，不是在舊帳上繼續加。
  events = [];
  return true;
}

/** 測試用：把累計與冷卻都歸零。 */
export function resetAlerting(): void {
  events = [];
  lastAlertAt = 0;
}

/** 啟動時印一次，讓人知道這條管道到底有沒有接上。 */
export function describeAlerting(): string {
  return webhookUrl() ? "webhook 已設定" : "未設定 ALERT_WEBHOOK_URL，只會寫進日誌";
}

/**
 * 上線了卻沒接告警管道嗎？
 *
 * 分開成一個函式而不是直接看 describeAlerting 的字串：啟動日誌裡那一行
 * 是 info 等級、夾在十幾個欄位中間，很容易看過去。封測期間「忘了設」
 * 的代價是同學撞到錯誤而你隔一天才從他口中知道，所以在正式環境要用
 * 警示等級單獨講一次。
 *
 * 開發環境不吵：本機起服務的人就坐在日誌前面。
 */
export function shouldWarnAboutMissingWebhook(): boolean {
  return process.env["NODE_ENV"] === "production" && !webhookUrl();
}
