import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAgentWorkspaceQueryKey,
  getGetStudentRecordStatusQueryKey,
  useCompleteAgentWorkspace,
  useExtendAgentWorkspace,
  useGetAgentWorkspace,
  useGetStudentRecordStatus,
} from "@workspace/api-client-react";

/**
 * 私人 Agent 工作階段的倒數與延長（11_18Agent.md §7）。
 *
 * 兩個原則：
 *
 *   1. **期限只由伺服器決定。** 這裡的倒數純粹是顯示用的；真正讓摘要失效的是
 *      伺服器端的清掃。所以每 60 秒會回伺服器對一次，並用回應裡的 serverNow
 *      校正瀏覽器時鐘 —— 使用者的系統時間快十分鐘時，倒數不會跟著錯十分鐘。
 *   2. **不因為持續操作而自動延長。** 延長一定要使用者自己按（§7.1）。
 */

/** 伺服器校正間隔。本地每秒跳一次，但狀態的真相每分鐘對一次。 */
const SERVER_SYNC_MS = 60 * 1000;

/** §7.2 的兩個提醒門檻。 */
const WARN_SOON_SECONDS = 15 * 60;
const WARN_CRITICAL_SECONDS = 5 * 60;

export type WorkspaceWarningLevel = "none" | "soon" | "critical";

export function useAgentWorkspace() {
  const queryClient = useQueryClient();

  const { data: record } = useGetStudentRecordStatus();
  const workspaceId =
    record?.status === "confirmed" ? record.workspaceId : null;

  const { data: workspace } = useGetAgentWorkspace(workspaceId ?? "", {
    query: {
      queryKey: getGetAgentWorkspaceQueryKey(workspaceId ?? ""),
      enabled: Boolean(workspaceId),
      refetchInterval: SERVER_SYNC_MS,
      // 分頁切回來時立刻對一次，不要讓使用者看著一個停住的倒數。
      refetchOnWindowFocus: true,
    },
  });

  const extend = useExtendAgentWorkspace();
  const complete = useCompleteAgentWorkspace();

  // 伺服器時間與瀏覽器時間的差；每次收到回應就重新量。
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  useEffect(() => {
    if (!workspace) return;
    setClockOffsetMs(Date.parse(workspace.serverNow) - Date.now());
  }, [workspace]);

  // 每秒重新渲染一次，讓倒數會動。
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!workspace) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [workspace]);

  const remainingSeconds = workspace
    ? Math.max(
        0,
        Math.floor(
          (Date.parse(workspace.expiresAt) - (Date.now() + clockOffsetMs)) /
            1000,
        ),
      )
    : 0;

  const live = Boolean(workspace) && remainingSeconds > 0;

  let warning: WorkspaceWarningLevel = "none";
  if (live) {
    if (remainingSeconds <= WARN_CRITICAL_SECONDS) warning = "critical";
    else if (remainingSeconds <= WARN_SOON_SECONDS) warning = "soon";
  }

  /**
   * 剛剛還在、現在沒了 —— 用來提示「資料已到期並清除」。
   *
   * 到期之後 /student-records 會回 empty，workspaceId 跟著消失，
   * 所以必須自己記住上一刻的狀態，否則學生只會看到畫面上的東西默默不見。
   */
  const hadWorkspace = useRef(false);
  const [justExpired, setJustExpired] = useState(false);
  useEffect(() => {
    if (live) {
      hadWorkspace.current = true;
      setJustExpired(false);
      return;
    }
    if (hadWorkspace.current) {
      hadWorkspace.current = false;
      setJustExpired(true);
    }
  }, [live]);

  const refresh = () => {
    queryClient.invalidateQueries({
      queryKey: getGetStudentRecordStatusQueryKey(),
    });
    if (workspaceId) {
      queryClient.invalidateQueries({
        queryKey: getGetAgentWorkspaceQueryKey(workspaceId),
      });
    }
  };

  return {
    workspace: workspace ?? null,
    /** 工作區仍持有私人摘要且還沒到期。 */
    live,
    remainingSeconds,
    warning,
    justExpired,
    dismissExpiredNotice: () => setJustExpired(false),
    canExtend: Boolean(workspace?.canExtend) && live,
    isMutating: extend.isPending || complete.isPending,

    /** 延長一小時。版本不符或已達上限時由呼叫端處理錯誤。 */
    extendByOneHour: (
      handlers: { onError?: (message: string) => void } = {},
    ) => {
      if (!workspace || extend.isPending) return;
      extend.mutate(
        {
          id: workspace.workspaceId,
          data: { hours: 1, expectedVersion: workspace.version },
        },
        {
          onSuccess: refresh,
          onError: () => {
            // 多半是另一個分頁先延長過了，或已達 8 小時上限 —— 兩者都要先對齊真相。
            refresh();
            handlers.onError?.(
              "延長沒有成功：可能已達單次任務的 8 小時上限，或這個工作區剛剛在別的分頁被更新。",
            );
          },
        },
      );
    },

    /** 完成規劃並清除私人摘要。 */
    completeAndClear: (
      handlers: { onSuccess?: () => void; onError?: (message: string) => void } = {},
    ) => {
      if (!workspace || complete.isPending) return;
      complete.mutate(
        { id: workspace.workspaceId, data: { expectedVersion: workspace.version } },
        {
          onSuccess: () => {
            refresh();
            handlers.onSuccess?.();
          },
          onError: () => {
            refresh();
            handlers.onError?.(
              "沒有完成成功，請重新整理後再試一次；若要立即清除資料，可以用「我的修課資料」裡的刪除。",
            );
          },
        },
      );
    },
  };
}

/** 把剩餘秒數排成 h:mm:ss / m:ss。 */
export function formatRemaining(totalSeconds: number): string {
  const seconds = Math.max(0, totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${minutes}:${pad(rest)}`;
}
