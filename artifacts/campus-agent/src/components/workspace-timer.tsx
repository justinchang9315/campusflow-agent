import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";
import {
  formatRemaining,
  useAgentWorkspace,
} from "@/hooks/use-agent-workspace";

/**
 * 私人修課資料的剩餘時間與延長按鈕（11_18Agent.md §7.2、§7.3）。
 *
 * 為什麼需要這個元件：私人摘要會在兩小時後被伺服器清掉。沒有倒數的話，
 * 學生只會發現「它突然不知道我修過什麼了」，而不知道是資料到期還是系統壞了。
 *
 * 剩 15 分鐘顯示提醒列，剩 5 分鐘跳一次對話框 —— 對話框只跳一次，
 * 之後靠提醒列，否則最後五分鐘會變成每秒都在被打斷。
 */
export function WorkspaceTimer({ className }: { className?: string }) {
  const {
    workspace,
    live,
    remainingSeconds,
    warning,
    justExpired,
    dismissExpiredNotice,
    canExtend,
    isMutating,
    extendByOneHour,
    completeAndClear,
  } = useAgentWorkspace();

  const [criticalPrompted, setCriticalPrompted] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  // 剩 5 分鐘時主動跳一次；延長成功後重置，下一輪還會再提醒。
  useEffect(() => {
    if (warning === "critical" && !criticalPrompted) {
      setCriticalPrompted(true);
      setDialogOpen(true);
    }
    if (warning === "none") setCriticalPrompted(false);
  }, [warning, criticalPrompted]);

  // 到期後明確說一次，而不是讓畫面上的東西默默消失。
  useEffect(() => {
    if (!justExpired) return;
    toast.info("私人修課摘要已到期並清除", {
      description:
        "一般校務問答不受影響。需要個人化選課建議的話，請重新上傳修課資料。",
    });
    dismissExpiredNotice();
  }, [justExpired, dismissExpiredNotice]);

  if (!workspace || !live) return null;

  const extend = () =>
    extendByOneHour({ onError: (message) => toast.error(message) });

  const finish = () =>
    completeAndClear({
      onSuccess: () => toast.success("已完成規劃，私人修課摘要已清除"),
      onError: (message) => toast.error(message),
    });

  return (
    <>
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs",
          warning === "critical"
            ? "border-destructive/40 bg-destructive/10 text-destructive"
            : warning === "soon"
              ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
              : "bg-card text-muted-foreground",
          className,
        )}
      >
        <span className="flex items-center gap-1.5 font-medium tabular-nums">
          <Icons.clock className="h-3.5 w-3.5 shrink-0" />
          私人資料剩餘 {formatRemaining(remainingSeconds)}
        </span>

        {canExtend ? (
          <Button
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={extend}
            disabled={isMutating}
          >
            延長 1 小時
          </Button>
        ) : (
          <span className="text-[11px]">已達 8 小時上限</span>
        )}

        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={finish}
          disabled={isMutating}
        >
          完成並清除
        </Button>
      </div>

      <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <AlertDialogContent className="cf-inner cf-inner-dialog">
          <AlertDialogHeader className="cf-dialog-header">
            <AlertDialogTitle className="cf-inner-heading">
              私人修課摘要再 {formatRemaining(remainingSeconds)} 就會被清除
            </AlertDialogTitle>
            <AlertDialogDescription className="cf-inner-warning p-3">
              到期後個人化的選課建議會停止，一般校務問答不受影響。
              {canExtend
                ? "需要繼續規劃請按「延長 1 小時」；時間不會自動延長。"
                : "這次任務已達 8 小時上限，無法再延長；需要繼續的話請完成後重新上傳。"}
              <br />
              已經產生的回答仍會留在對話紀錄裡，需要移除請刪除該對話。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="cf-inner-cta">知道了</AlertDialogCancel>
            {canExtend ? (
              <AlertDialogAction className="cf-inner-cta" onClick={extend} disabled={isMutating}>
                延長 1 小時
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
