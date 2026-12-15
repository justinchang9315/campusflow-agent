/**
 * 付費模型的用量計數。
 *
 * 會花錢的模型呼叫不只有對話那一條：選課規劃頁的指令解析也是一次呼叫。
 * 如果只數 agent_runs，那條路就會變成繞過每日上限的後門 —— 上限寫在
 * README 上被當成一道真的保護，所以它必須涵蓋所有付費呼叫。
 *
 * 兩個刻意的簡化：
 *
 *   1. **一次解析和一次完整回答都算一次。** 一次完整回答其實是四次呼叫
 *      （意圖、重排、草稿、潤稿），解析只有一次。照實加權會讓學生看到的
 *      「剩幾次」跟他做了幾件事對不起來；寧可高估花費，也不要讓那個數字
 *      變成需要解釋的東西。
 *   2. **自架模型不記錄。** 它不花錢，記了只會讓用量數字看起來很可怕。
 */
import { randomUUID } from "node:crypto";
import { countRecentPaidRuns } from "../agent-engine";
import type { ProviderName } from "../config";
import { database } from "../sqlite";

database.exec(`
  CREATE TABLE IF NOT EXISTS paid_model_calls (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    provider   TEXT NOT NULL,
    purpose    TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`);
database.exec(
  "CREATE INDEX IF NOT EXISTS paid_model_calls_by_user ON paid_model_calls (user_id, created_at)",
);

/** 目前只有這一種；加新的用途時一併加在這裡，才看得出有哪些路會花錢。 */
export type PaidCallPurpose = "plan-edit";

export function recordPaidModelCall(
  userId: string,
  provider: ProviderName,
  purpose: PaidCallPurpose,
): void {
  if (provider === "ollama") return;
  database
    .prepare(
      `INSERT INTO paid_model_calls (id, user_id, provider, purpose, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), userId, provider, purpose, new Date().toISOString());
}

function countRecentPaidCalls(userId: string, hours: number): number {
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const row = database
    .prepare(
      `SELECT COUNT(*) AS n FROM paid_model_calls
       WHERE user_id = ?
         AND created_at >= ?
         AND provider <> 'ollama'`,
    )
    .get(userId, since) as { n: number } | undefined;
  return row?.n ?? 0;
}

/**
 * 這位使用者在過去 N 小時內花了幾次付費模型額度。
 *
 * 滾動時間窗的理由見 countRecentPaidRuns：不處理時區邊界，也不會在午夜
 * 突然清零讓人一次用掉兩天的額度。
 */
export function countPaidModelUsage(userId: string, hours = 24): number {
  return countRecentPaidRuns(userId, hours) + countRecentPaidCalls(userId, hours);
}
