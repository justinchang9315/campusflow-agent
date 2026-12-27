/**
 * 刪除帳號。封測待辦清單 §2。
 *
 * 單獨一個模組而不是塞進 auth.ts：這件事要碰五張資料表和兩份行程記憶體，
 * 而 auth.ts 若 import session-store 會繞出一圈相依。順序寫在這裡，
 * 路由只負責驗身分。
 *
 * **順序有意義。** 記憶體裡的東西要先清，因為它們的鍵來自資料庫 ——
 * 先刪掉 sessions 列，就再也找不到該用哪個 key 去清修課摘要，
 * 那份摘要會一直留在記憶體裡直到行程重啟或逾時清掃。
 */
import { database } from "./sqlite";
import { deleteWorkspacesForUser } from "./agent-workspace/repository";
import { clearStudentRecords, clearWorkspaceRecord } from "./student-records/session-store";
import { clearWorkspacePlans } from "./course-planner/store";
import { deletePreferences } from "./course-planner/preferences";

export type DeletionReport = {
  sessions: number;
  workspaces: number;
  conversations: number;
  runs: number;
  paidCalls: number;
};

/**
 * 刪掉一個帳號與它的所有痕跡。
 *
 * 呼叫端必須已經重新驗過密碼 —— 刪除不可逆，不能只靠一個 cookie。
 */
export function deleteAccount(userId: string): DeletionReport {
  // 1. 修課摘要的鍵是 cookie token 而不是 user_id，所以要逐一取出。
  //    clearStudentRecords 會順帶把該 session 的活躍 Workspace 取消，
  //    並清掉它的方案與偏好。
  const tokens = (
    database.prepare("SELECT token FROM sessions WHERE user_id = ?").all(userId) as Array<{
      token: string;
    }>
  ).map((row) => row.token);
  for (const token of tokens) clearStudentRecords(token);

  // 2. 上一步只涵蓋還有 session 指向的 Workspace。已經過期或已完成的
  //    Workspace 仍可能在記憶體裡留著摘要、方案與偏好，逐一清掉。
  const workspaceIds = (
    database.prepare("SELECT id FROM agent_workspaces WHERE user_id = ?").all(userId) as Array<{
      id: string;
    }>
  ).map((row) => row.id);
  for (const workspaceId of workspaceIds) {
    clearWorkspaceRecord(workspaceId);
    clearWorkspacePlans(workspaceId);
    deletePreferences(workspaceId);
  }

  // 3. 資料庫。放在一個交易裡：刪到一半斷掉會留下一個登不進去、
  //    卻還掛著對話紀錄的帳號。
  const report: DeletionReport = {
    sessions: tokens.length,
    workspaces: 0,
    conversations: 0,
    runs: 0,
    paidCalls: 0,
  };

  database.exec("BEGIN");
  try {
    report.runs = changes("DELETE FROM agent_runs WHERE user_id = ?", userId);
    report.conversations = changes("DELETE FROM conversations WHERE user_id = ?", userId);
    // planning_preferences 的鍵是 workspace_id，沒有 user_id 可用。
    for (const workspaceId of workspaceIds) {
      changes("DELETE FROM planning_preferences WHERE workspace_id = ?", workspaceId);
    }
    report.workspaces = deleteWorkspacesForUser(userId);
    // 用量紀錄也是這個人的資料。封測關閉註冊，所以不存在
    // 「刪帳號重註冊來重置額度」這條路。
    report.paidCalls = changes("DELETE FROM paid_model_calls WHERE user_id = ?", userId);
    changes("DELETE FROM sessions WHERE user_id = ?", userId);
    changes("DELETE FROM users WHERE id = ?", userId);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }

  return report;
}

function changes(sql: string, ...params: string[]): number {
  return Number(database.prepare(sql).run(...params).changes ?? 0);
}

/**
 * 清掉不屬於任何帳號的 agent_runs。封測待辦清單 §2 第 3 項。
 *
 * 對話功能之前產生的 run 沒有 user_id，所以任何以帳號為起點的刪除路徑
 * 都掃不到它們 —— 它們會永遠留著。封測前清一次。
 *
 * 回傳刪掉幾列，啟動時印出來；平常應該是 0。
 */
export function deleteOrphanRuns(): number {
  return changes("DELETE FROM agent_runs WHERE user_id IS NULL");
}
