import { useLocation } from "wouter";
import type { AgentVisualAction } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * Agent 回答附帶的「下一步」按鈕（AgentVisual.actions）。
 *
 * 存在的理由：使用者不會知道「上傳 → 預覽 → 確認 → 開始規劃選課 →
 * 填條件 → 產生方案」這條路徑，而回答裡放一份五步驟說明也不會讓他知道
 * 現在要按哪裡。所以伺服器直接給下一步的目的地。
 *
 * **只渲染以 `/` 或 `#` 開頭的 href。** 這是把 openapi 裡那條規則
 * （href 由伺服器決定、不來自模型）在前端也落實一次：即使日後有人把
 * 模型產出的欄位接進來，也不會變成一個指向外部網站的按鈕。
 */

const KNOWN_HASH_TARGETS = ["#student-records"] as const;

export type PlanActionsProps = {
  actions?: AgentVisualAction[] | null;
  /** `#student-records` 的處理：開啟上傳對話框。 */
  onOpenStudentRecords?: () => void;
  className?: string;
};

function isSafeHref(href: string): boolean {
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  return (KNOWN_HASH_TARGETS as readonly string[]).includes(href);
}

export function PlanActions({
  actions,
  onOpenStudentRecords,
  className,
}: PlanActionsProps) {
  const [, navigate] = useLocation();
  const usable = (actions ?? []).filter((action) => isSafeHref(action.href));

  if (usable.length === 0) return null;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {usable.map((action) => (
        <div key={`${action.href}-${action.label}`}>
          <Button
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => {
              if (action.href === "#student-records") {
                onOpenStudentRecords?.();
                return;
              }
              navigate(action.href);
            }}
          >
            {action.href.startsWith("/workspace") ? (
              <Icons.calendar className="h-3.5 w-3.5" />
            ) : (
              <Icons.fileUp className="h-3.5 w-3.5" />
            )}
            {action.label}
          </Button>
          {action.hint ? (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {action.hint}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * 永遠在的排課入口。
 *
 * 和回答裡的按鈕不同，這一顆不依賴使用者剛好問了排課的問題。
 * 有已確認摘要時直接進規劃頁；沒有就開上傳對話框 —— 兩種情況
 * 使用者都不需要知道中間有幾步。
 */
export function PlannerEntryButton({
  workspaceId,
  onOpenStudentRecords,
  className,
}: {
  /** 已確認摘要所屬的工作區；null 代表還沒上傳或已過期。 */
  workspaceId: string | null;
  onOpenStudentRecords: () => void;
  className?: string;
}) {
  const [, navigate] = useLocation();

  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("h-8 gap-1.5 px-2 text-xs", className)}
      title={
        workspaceId
          ? "依你確認過的修課紀錄排出下學期的課表"
          : "需要先上傳並確認修課紀錄才能排課表"
      }
      onClick={() => {
        if (workspaceId) {
          navigate(`/workspace/${workspaceId}`);
          return;
        }
        onOpenStudentRecords();
      }}
    >
      <Icons.calendar className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">排課表</span>
    </Button>
  );
}
