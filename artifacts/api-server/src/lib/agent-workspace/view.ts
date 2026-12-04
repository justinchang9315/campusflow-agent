/**
 * Workspace 對外的形狀（openapi 的 AgentWorkspace）。
 *
 * 一併回傳 serverNow 的理由：瀏覽器的時鐘可能不準，而私人資料的期限只由
 * 伺服器決定（§7.1）。前端用 serverNow 與 expiresAt 的差算倒數，就不會因為
 * 使用者的系統時間快了十分鐘而顯示錯誤的剩餘時間。
 */
import { isActiveStatus } from "./state-machine";
import type { Workspace } from "./types";
import { computeExtendedExpiry } from "./repository";

export type WorkspaceView = {
  workspaceId: string;
  status: Workspace["status"];
  createdAt: string;
  expiresAt: string;
  hardExpiresAt: string;
  serverNow: string;
  remainingSeconds: number;
  extensionCount: number;
  canExtend: boolean;
  extendedHours: number | null;
  version: number;
  recordAvailable: boolean;
};

export function toWorkspaceView(
  workspace: Workspace,
  options: {
    recordAvailable: boolean;
    now?: number;
    extendedHours?: number | null;
  },
): WorkspaceView {
  const now = options.now ?? Date.now();
  const expiresAtMs = new Date(workspace.expiresAt).getTime();
  const live = isActiveStatus(workspace.status) && expiresAtMs > now;

  return {
    workspaceId: workspace.id,
    status: workspace.status,
    createdAt: workspace.createdAt,
    expiresAt: workspace.expiresAt,
    hardExpiresAt: workspace.hardExpiresAt,
    serverNow: new Date(now).toISOString(),
    remainingSeconds: live
      ? Math.max(0, Math.floor((expiresAtMs - now) / 1000))
      : 0,
    extensionCount: workspace.extensionCount,
    canExtend:
      live &&
      computeExtendedExpiry({
        now,
        currentExpiresAt: expiresAtMs,
        hardExpiresAt: new Date(workspace.hardExpiresAt).getTime(),
      }) !== null,
    extendedHours: options.extendedHours ?? null,
    version: workspace.version,
    recordAvailable: options.recordAvailable,
  };
}
