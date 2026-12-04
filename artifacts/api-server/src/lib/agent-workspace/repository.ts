/**
 * Workspace 的持久化層（11_18Agent.md §5、§6.1、§7）。
 *
 * 只存 id、擁有者、狀態、期限與版本 —— 沒有任何課程、學分或成績欄位。
 * 私人摘要仍在記憶體，由這裡的 expires_at 決定生效期間。
 *
 * 登入 session 以 **SHA-256 雜湊**存放，不存原始 token。
 * §14 要求 session token 不得寫入日誌；把它原樣複製到第二張表
 * 等於多一份可直接冒用的憑證，雜湊一樣能比對但無法反推。
 */
import { createHash, randomUUID } from "node:crypto";
import { database } from "../sqlite";
import { ACTIVE_STATUSES, canTransition, isActiveStatus } from "./state-machine";
import type { Workspace, WorkspaceStatus, WorkspaceWriteResult } from "./types";

/** §7.1：確認私人摘要後預設 2 小時。 */
export const WORKSPACE_TTL_MS = 2 * 60 * 60 * 1000;
/** §7.1：每次使用者主動延長 1 小時。 */
export const WORKSPACE_EXTENSION_MS = 60 * 60 * 1000;
/**
 * 單次任務的總長上限。
 *
 * 規格原文沒有上限。加上限的理由：沒有上限時，一個忘記關的分頁可以靠
 * 持續點「延長」把私人摘要無限期留在記憶體裡，「2 小時後自動清除」
 * 就不再是一個可驗證的承諾，只是一個預設值。
 */
export const WORKSPACE_MAX_LIFETIME_MS = 8 * 60 * 60 * 1000;

database.exec(`
  CREATE TABLE IF NOT EXISTS agent_workspaces (
    id                TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL,
    auth_session_hash TEXT NOT NULL,
    status            TEXT NOT NULL,
    expires_at        TEXT NOT NULL,
    hard_expires_at   TEXT NOT NULL,
    extension_count   INTEGER NOT NULL DEFAULT 0,
    version           INTEGER NOT NULL DEFAULT 0,
    plan_version      INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    completed_at      TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_workspaces_owner
    ON agent_workspaces(user_id, auth_session_hash, status);
  CREATE INDEX IF NOT EXISTS idx_workspaces_expiry
    ON agent_workspaces(status, expires_at);
`);

type Row = {
  id: string;
  user_id: string;
  auth_session_hash: string;
  status: string;
  expires_at: string;
  hard_expires_at: string;
  extension_count: number;
  version: number;
  plan_version: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

const toWorkspace = (row: Row): Workspace => ({
  id: row.id,
  userId: row.user_id,
  status: row.status as WorkspaceStatus,
  expiresAt: row.expires_at,
  hardExpiresAt: row.hard_expires_at,
  extensionCount: Number(row.extension_count),
  version: Number(row.version),
  planVersion: Number(row.plan_version),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
});

/** 不存原始 token，只存雜湊；比對時雜湊後再比。 */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const ACTIVE_PLACEHOLDERS = ACTIVE_STATUSES.map(() => "?").join(", ");

// ---------------------------------------------------------------------------
// 期限計算（純函式，方便單獨測試）
// ---------------------------------------------------------------------------

/**
 * 延長後的到期時間；已經到硬上限時回 null。
 *
 * §7.4 的公式是 max(currentExpiresAt, serverNow) + 1 小時，再夾到硬上限。
 * 取 max 是為了時鐘異常時不要反而縮短期限；但「已經過期的 Workspace
 * 不得被延長復活」是由呼叫端先檢查狀態與期限來保證的。
 */
export function computeExtendedExpiry(input: {
  now: number;
  currentExpiresAt: number;
  hardExpiresAt: number;
  extensionMs?: number;
}): number | null {
  const extensionMs = input.extensionMs ?? WORKSPACE_EXTENSION_MS;
  const base = Math.max(input.currentExpiresAt, input.now);
  const next = Math.min(base + extensionMs, input.hardExpiresAt);
  return next > input.currentExpiresAt ? next : null;
}

// ---------------------------------------------------------------------------
// 讀取
// ---------------------------------------------------------------------------

export function createWorkspace(input: {
  userId: string;
  sessionToken: string;
  status?: WorkspaceStatus;
  now?: number;
}): Workspace {
  const now = input.now ?? Date.now();
  const row: Row = {
    id: randomUUID(),
    user_id: input.userId,
    auth_session_hash: hashSessionToken(input.sessionToken),
    status: input.status ?? "WAITING_FOR_RECORD",
    expires_at: new Date(now + WORKSPACE_TTL_MS).toISOString(),
    hard_expires_at: new Date(now + WORKSPACE_MAX_LIFETIME_MS).toISOString(),
    extension_count: 0,
    version: 1,
    plan_version: 0,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    completed_at: null,
  };

  database
    .prepare(
      `INSERT INTO agent_workspaces
         (id, user_id, auth_session_hash, status, expires_at, hard_expires_at,
          extension_count, version, plan_version, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.user_id,
      row.auth_session_hash,
      row.status,
      row.expires_at,
      row.hard_expires_at,
      row.extension_count,
      row.version,
      row.plan_version,
      row.created_at,
      row.updated_at,
      row.completed_at,
    );

  return toWorkspace(row);
}

/**
 * §5.3 的擁有權檢查：id、使用者與登入 session 三者都要相符。
 *
 * 不符一律回 null，呼叫端回 404 —— 用 403 等於告訴對方那個 id 真的存在。
 */
export function findWorkspaceForOwner(
  id: string,
  userId: string,
  sessionToken: string,
): Workspace | null {
  const row = database
    .prepare(
      `SELECT * FROM agent_workspaces
        WHERE id = ? AND user_id = ? AND auth_session_hash = ?`,
    )
    .get(id, userId, hashSessionToken(sessionToken)) as Row | undefined;

  return row ? toWorkspace(row) : null;
}

/**
 * 這個登入 session 目前的 active Workspace。
 *
 * session token 與使用者是一對一的，所以只用 session 雜湊查就足夠；
 * 路徑參數帶 id 進來時仍然走 findWorkspaceForOwner() 的三重比對。
 */
export function findActiveWorkspaceBySession(
  sessionToken: string,
  now = Date.now(),
): Workspace | null {
  const row = database
    .prepare(
      `SELECT * FROM agent_workspaces
        WHERE auth_session_hash = ?
          AND status IN (${ACTIVE_PLACEHOLDERS})
          AND expires_at > ?
        ORDER BY created_at DESC
        LIMIT 1`,
    )
    .get(
      hashSessionToken(sessionToken),
      ...ACTIVE_STATUSES,
      new Date(now).toISOString(),
    ) as Row | undefined;

  return row ? toWorkspace(row) : null;
}

export function isWorkspaceLive(
  workspace: Workspace,
  now = Date.now(),
): boolean {
  return (
    isActiveStatus(workspace.status) &&
    new Date(workspace.expiresAt).getTime() > now
  );
}

// ---------------------------------------------------------------------------
// 寫入（全部走樂觀鎖）
// ---------------------------------------------------------------------------

function applyUpdate(
  id: string,
  expectedVersion: number,
  patch: {
    status?: WorkspaceStatus;
    expiresAt?: string;
    extensionCount?: number;
    planVersion?: number;
    completedAt?: string | null;
  },
  now: number,
): Workspace | null {
  const assignments: string[] = ["version = version + 1", "updated_at = ?"];
  const values: Array<string | number | null> = [new Date(now).toISOString()];

  if (patch.status !== undefined) {
    assignments.push("status = ?");
    values.push(patch.status);
  }
  if (patch.expiresAt !== undefined) {
    assignments.push("expires_at = ?");
    values.push(patch.expiresAt);
  }
  if (patch.extensionCount !== undefined) {
    assignments.push("extension_count = ?");
    values.push(patch.extensionCount);
  }
  if (patch.planVersion !== undefined) {
    assignments.push("plan_version = ?");
    values.push(patch.planVersion);
  }
  if (patch.completedAt !== undefined) {
    assignments.push("completed_at = ?");
    values.push(patch.completedAt);
  }

  // 條件式 UPDATE：兩個分頁同時送出時，版本不符的那一邊不會靜默覆寫（§5.4）。
  const result = database
    .prepare(
      `UPDATE agent_workspaces SET ${assignments.join(", ")}
        WHERE id = ? AND version = ?`,
    )
    .run(...values, id, expectedVersion);

  if (Number(result.changes ?? 0) === 0) return null;

  const row = database
    .prepare("SELECT * FROM agent_workspaces WHERE id = ?")
    .get(id) as Row | undefined;

  return row ? toWorkspace(row) : null;
}

/** 狀態轉換。expectedVersion 為 undefined 時沿用目前版本（伺服器內部呼叫）。 */
export function transitionWorkspace(
  id: string,
  next: WorkspaceStatus,
  options: { expectedVersion?: number; now?: number } = {},
): WorkspaceWriteResult {
  const now = options.now ?? Date.now();
  const current = database
    .prepare("SELECT * FROM agent_workspaces WHERE id = ?")
    .get(id) as Row | undefined;

  if (!current) return { ok: false, reason: "NOT_FOUND" };
  const workspace = toWorkspace(current);

  if (
    options.expectedVersion !== undefined &&
    options.expectedVersion !== workspace.version
  ) {
    return { ok: false, reason: "VERSION_CONFLICT" };
  }

  if (!canTransition(workspace.status, next)) {
    return { ok: false, reason: "INVALID_STATE" };
  }

  const updated = applyUpdate(
    id,
    workspace.version,
    {
      status: next,
      completedAt: next === "COMPLETED" ? new Date(now).toISOString() : undefined,
    },
    now,
  );

  if (!updated) return { ok: false, reason: "VERSION_CONFLICT" };
  return { ok: true, workspace: updated };
}

/**
 * 延長 1 小時（§7.4）。
 *
 * 已過期或已終結的不延長 —— 此時私人摘要已經被清掃掉了，
 * 把期限往後推只會讓介面顯示一個沒有資料的 Workspace 還有效。
 */
export function extendWorkspace(
  id: string,
  expectedVersion: number,
  options: { now?: number; extensionMs?: number } = {},
): WorkspaceWriteResult {
  const now = options.now ?? Date.now();
  const current = database
    .prepare("SELECT * FROM agent_workspaces WHERE id = ?")
    .get(id) as Row | undefined;

  if (!current) return { ok: false, reason: "NOT_FOUND" };
  const workspace = toWorkspace(current);

  if (expectedVersion !== workspace.version) {
    return { ok: false, reason: "VERSION_CONFLICT" };
  }
  if (!isWorkspaceLive(workspace, now)) {
    return { ok: false, reason: "EXPIRED" };
  }

  const next = computeExtendedExpiry({
    now,
    currentExpiresAt: new Date(workspace.expiresAt).getTime(),
    hardExpiresAt: new Date(workspace.hardExpiresAt).getTime(),
    extensionMs: options.extensionMs,
  });

  if (next === null) return { ok: false, reason: "EXTENSION_LIMIT" };

  const updated = applyUpdate(
    id,
    workspace.version,
    {
      expiresAt: new Date(next).toISOString(),
      extensionCount: workspace.extensionCount + 1,
    },
    now,
  );

  if (!updated) return { ok: false, reason: "VERSION_CONFLICT" };
  return { ok: true, workspace: updated };
}

// ---------------------------------------------------------------------------
// 清掃
// ---------------------------------------------------------------------------

/**
 * 把到期的 active Workspace 標記為 EXPIRED，回傳被標記的 id。
 *
 * 呼叫端（session-store 的清掃）負責用這些 id 刪掉記憶體裡的私人摘要。
 * 這個方向的依賴是刻意的：Workspace 層不知道私人資料長什麼樣子。
 */
export function expireDueWorkspaces(now = Date.now()): string[] {
  const stamp = new Date(now).toISOString();
  const rows = database
    .prepare(
      `SELECT id FROM agent_workspaces
        WHERE status IN (${ACTIVE_PLACEHOLDERS}) AND expires_at <= ?`,
    )
    .all(...ACTIVE_STATUSES, stamp) as Array<{ id: string }>;

  if (rows.length === 0) return [];

  const update = database.prepare(
    `UPDATE agent_workspaces
        SET status = 'EXPIRED', version = version + 1, updated_at = ?
      WHERE id = ?`,
  );
  for (const row of rows) update.run(stamp, row.id);

  return rows.map((row) => row.id);
}

/**
 * 啟動時把所有 active Workspace 標記為 EXPIRED。
 *
 * 私人摘要只在記憶體，行程重啟後必然已經不存在；
 * 讓資料庫裡留著「還有效」的 Workspace 會讓介面顯示一個空殼還在計時。
 */
export function expireAllActiveWorkspaces(now = Date.now()): number {
  const result = database
    .prepare(
      `UPDATE agent_workspaces
          SET status = 'EXPIRED', version = version + 1, updated_at = ?
        WHERE status IN (${ACTIVE_PLACEHOLDERS})`,
    )
    .run(new Date(now).toISOString(), ...ACTIVE_STATUSES);

  return Number(result.changes ?? 0);
}

/** 刪除帳號時用；Workspace 列本身沒有個人資料，但不應留下孤兒列。 */
export function deleteWorkspacesForUser(userId: string): number {
  const result = database
    .prepare("DELETE FROM agent_workspaces WHERE user_id = ?")
    .run(userId);
  return Number(result.changes ?? 0);
}
