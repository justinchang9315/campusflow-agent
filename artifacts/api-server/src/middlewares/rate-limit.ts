/**
 * 速率限制。封測待辦清單 §5 第 2 項。
 *
 * 行程內的滑動視窗，不引 Redis。10～20 人的封測只有一個 API 行程，
 * 而多行程部署本來就被排除了 —— 修課摘要與課表草稿存在行程記憶體裡
 * （見 11_18Agent.md §18.2），所以「限制不跨行程」不是這裡新增的限制。
 * 真要水平擴充時，這兩件事會一起處理。
 *
 * 兩種鍵，擋的是兩件不同的事：
 *
 *   IP    登入與註冊。此時還沒有身分可言，而要擋的正是「猜別人的密碼」。
 *   使用者 自由輸入與課表指令。擋的不是攻擊，是一個誤用的迴圈 ——
 *         或一個好奇的同學 —— 把 API 額度燒完。付費模型另外有
 *         PAID_RUNS_PER_DAY 的每日上限，這裡擋的是每分鐘的尖峰，
 *         自架模型同樣受限（它燒的是校內那台機器的 GPU）。
 *
 * 計數在 handler 之前就加上去，失敗的嘗試也算 —— 否則連續猜錯密碼
 * 完全不受限制，而那正是要擋的行為。
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { config } from "../lib/config";
import { logger } from "../lib/logger";

type Bucket = {
  /** 視窗內每一次請求的時間戳，由舊到新。 */
  hits: number[];
  /** 最後一次被記錄的時間，用來清掉長期沒動靜的鍵。 */
  seenAt: number;
};

export type RateLimitOptions = {
  /** 視窗長度（毫秒）。 */
  windowMs: number;
  /** 一個視窗內允許幾次。0 = 不限。 */
  max: number;
  /** 以什麼當鍵。回傳 null 表示這一則不限制。 */
  key: (req: Request) => string | null;
  /** 超過上限時回給使用者的訊息。 */
  message: string;
};

/** 超過這段時間沒再出現的鍵就丟掉，避免 Map 無限長大。 */
const IDLE_EVICTION_MS = 10 * 60 * 1000;

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, Bucket>();
  let lastSweep = 0;

  /**
   * 清掃跟著請求走，不開 setInterval。
   * 計時器會讓測試行程不肯結束，而且封測的流量本來就足以觸發清掃。
   */
  function sweep(now: number): void {
    if (now - lastSweep < IDLE_EVICTION_MS) return;
    lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (now - bucket.seenAt > IDLE_EVICTION_MS) buckets.delete(key);
    }
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    if (options.max <= 0) {
      next();
      return;
    }

    const key = options.key(req);
    if (key === null) {
      next();
      return;
    }

    const now = Date.now();
    sweep(now);

    const bucket = buckets.get(key) ?? { hits: [], seenAt: now };
    const windowStart = now - options.windowMs;
    // 視窗是滑動的：每次先丟掉落在視窗外的時間戳，再看剩幾個。
    bucket.hits = bucket.hits.filter((at) => at > windowStart);
    bucket.seenAt = now;
    buckets.set(key, bucket);

    if (bucket.hits.length >= options.max) {
      const retryAfterMs = bucket.hits[0]! + options.windowMs - now;
      const retryAfter = Math.max(1, Math.ceil(retryAfterMs / 1000));
      // 記 key 而不是 req.ip：使用者那一種的 key 已經是 user id，
      // 而 IP 那一種的 key 本來就是 IP，兩種都不會多洩漏東西。
      logger.warn({ key, path: req.path, retryAfter }, "Rate limit hit");
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: options.message, retryAfter });
      return;
    }

    bucket.hits.push(now);
    next();
  };
}

/**
 * 登入與註冊：每個 IP 每 10 分鐘 `AUTH_RATE_LIMIT_PER_10MIN` 次（預設 20）。
 *
 * 一個人正常登入不會在十分鐘內試二十次；而對猜密碼的人來說，
 * 每十分鐘二十次慢到沒有意義。同一間宿舍或同一個 NAT 後面的
 * 同學會共用計數，20 這個數字留了這個餘裕。
 */
export const authRateLimit: RequestHandler = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: config.rateLimit.authPerWindow,
  key: (req) => req.ip ?? "unknown",
  message: "嘗試次數過多，請稍後再試。",
});

/**
 * 會呼叫模型的端點：每位使用者每分鐘 `MODEL_RATE_LIMIT_PER_MINUTE` 次（預設 12）。
 *
 * 一個跑掉的迴圈一分鐘可以送出幾百次。未登入的不計 ——
 * 那些請求會先被 401 擋掉。
 *
 * 12 是估的，不是量出來的：同學連點後續追問按鈕的頻率要觀察過才知道。
 * 所以做成可設定，而不是寫死在這裡。
 */
export const modelRateLimit: RequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: config.rateLimit.modelPerMinute,
  key: (req) => req.user?.id ?? null,
  message: "提問太頻繁了，請稍等一下再送出。",
});
