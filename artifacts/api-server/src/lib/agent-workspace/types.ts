/**
 * 學生專屬 Agent Workspace 的型別（11_18Agent.md §5、§6.1）。
 *
 * Workspace 本身**不含任何個人資料** —— 只有 id、擁有者、狀態、期限與版本。
 * 修課摘要仍然只存在於伺服器記憶體（student-records/session-store.ts），
 * 由 Workspace 的 expiresAt 決定它何時失效。
 *
 * 這個分界是刻意的：Workspace 進了 SQLite 才能跨請求判斷期限與擁有者，
 * 但只要私人摘要不落地，「原始資料與摘要都不寫入硬碟」這句告知就仍然成立。
 */

/** §5.2 的狀態。PLANNING 之後的狀態要等 Phase 3 的規劃器才會被使用。 */
export type WorkspaceStatus =
  | "CREATED"
  | "WAITING_FOR_RECORD"
  | "RECORD_PREVIEW"
  | "COLLECTING_PREFERENCES"
  | "PLANNING"
  | "REVIEWING_PLAN"
  | "COMPLETED"
  | "EXPIRED"
  | "CANCELLED";

export type Workspace = {
  id: string;
  userId: string;
  status: WorkspaceStatus;
  /** 私人資料的失效時間，由伺服器計算；瀏覽器的倒數只負責顯示。 */
  expiresAt: string;
  /** 延長的硬上限（建立時間 + WORKSPACE_MAX_LIFETIME_MS）。 */
  hardExpiresAt: string;
  extensionCount: number;
  /** 樂觀鎖：任何寫入都會 +1，版本不符回 409。 */
  version: number;
  /** 目前課表版本；Phase 3 才會開始遞增。 */
  planVersion: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

/**
 * 寫入結果。
 *
 * 失敗原因要分開，因為對外的狀態碼不同：
 * NOT_FOUND 與 EXPIRED 一律回 404（不透露他人 Workspace 是否存在），
 * VERSION_CONFLICT 回 409，INVALID_STATE 與 EXTENSION_LIMIT 回 409 並附說明。
 */
export type WorkspaceWriteResult =
  | { ok: true; workspace: Workspace }
  | {
      ok: false;
      reason:
        | "NOT_FOUND"
        | "EXPIRED"
        | "VERSION_CONFLICT"
        | "INVALID_STATE"
        | "EXTENSION_LIMIT";
    };
