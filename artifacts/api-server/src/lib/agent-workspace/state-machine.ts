/**
 * Workspace 狀態機（11_18Agent.md §5.2）。
 *
 * 分成獨立檔案是為了讓它可以單獨測試：狀態轉換的合法性不應該需要
 * 一個資料庫、一個登入 session 和一個 HTTP 請求才驗得起來。
 */
import type { WorkspaceStatus } from "./types";

/** 仍持有私人資料、仍在計時的狀態。 */
export const ACTIVE_STATUSES: readonly WorkspaceStatus[] = [
  "CREATED",
  "WAITING_FOR_RECORD",
  "RECORD_PREVIEW",
  "COLLECTING_PREFERENCES",
  "PLANNING",
  "REVIEWING_PLAN",
];

/** 終結狀態：私人資料此時應該已經被清掉，不能再轉回任何 active 狀態。 */
export const TERMINAL_STATUSES: readonly WorkspaceStatus[] = [
  "COMPLETED",
  "EXPIRED",
  "CANCELLED",
];

export function isActiveStatus(status: WorkspaceStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export function isTerminalStatus(status: WorkspaceStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * 允許的轉換。
 *
 * 這裡只列「任務往前走」的邊；三個終結狀態不列在表裡，
 * 因為任一 active 狀態都能轉過去，由 canTransition() 統一處理：
 *
 *   COMPLETED  學生主動按「完成規劃並清除資料」。即使還沒產生課表也允許 ——
 *              學生的意思是「我結束了，把資料清掉」，用 409 擋下來只會讓
 *              他的私人摘要繼續留在記憶體裡。
 *   CANCELLED  取消任務、手動刪除資料、登出。
 *   EXPIRED    期限到了由清掃標記。
 */
const FORWARD: Record<WorkspaceStatus, readonly WorkspaceStatus[]> = {
  CREATED: ["WAITING_FOR_RECORD", "RECORD_PREVIEW", "COLLECTING_PREFERENCES"],
  WAITING_FOR_RECORD: ["RECORD_PREVIEW", "COLLECTING_PREFERENCES"],
  // 預覽被否決時回到等待上傳，不是直接作廢整個 Workspace。
  RECORD_PREVIEW: ["COLLECTING_PREFERENCES", "WAITING_FOR_RECORD"],
  COLLECTING_PREFERENCES: ["PLANNING"],
  // 規劃失敗或資料不足時退回收集偏好，讓學生補條件。
  PLANNING: ["REVIEWING_PLAN", "COLLECTING_PREFERENCES"],
  // 學生要求重排就回 PLANNING；結案走 canTransition() 的終結狀態分支。
  REVIEWING_PLAN: ["PLANNING"],
  COMPLETED: [],
  EXPIRED: [],
  CANCELLED: [],
};

export function canTransition(
  from: WorkspaceStatus,
  to: WorkspaceStatus,
): boolean {
  if (from === to) return false;
  // 終結狀態不可逆：過期、取消或完成之後不能被重新啟用。
  if (isTerminalStatus(from)) return false;
  if (isTerminalStatus(to)) return true;
  return FORWARD[from].includes(to);
}

export function allowedTransitions(
  from: WorkspaceStatus,
): readonly WorkspaceStatus[] {
  if (isTerminalStatus(from)) return [];
  return [...FORWARD[from], ...TERMINAL_STATUSES];
}
