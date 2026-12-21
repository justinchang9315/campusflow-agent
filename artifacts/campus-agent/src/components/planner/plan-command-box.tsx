/**
 * 用一句話改課表（11_18Agent.md §12.2）。
 *
 * 四件事是刻意的：
 *
 *   1. **這個框不是聊天室。** 它只做「改這份課表」一件事，所以不保留對話
 *      歷史，只留最近一次的結果與一顆復原。學生在這一頁要的是改完就看到
 *      課表變了，不是在這裡再維護一條對話。問問題請回對話頁 —— 兩邊的
 *      職責分開，就不會出現「在課表頁問畢業學分，得到一個不能點的答案」。
 *
 *   2. **送出之後直接套用，但一定說出改了什麼，而且可以復原。** 方案本來
 *      就是草稿，真正的門檻是最後那顆「確認這份方案」；在草稿上要求學生
 *      多按一次「套用」只是多一步。但「改了什麼」不能省：悄悄改掉兩門課
 *      而只說「已更新」，等於讓他在不知情的狀態下按確認。
 *
 *   3. **復原走的是同一條寫入路徑。** 它把修改前的 selection 原封不動
 *      送回 modify，不是一個「反向操作」—— 反向操作會在中間有別的改動時
 *      算錯。
 *
 *   4. **模型跟對話頁共用同一個選擇。** 同一位同學在兩個頁面不該面對兩套
 *      「現在用哪個模型」。這裡只顯示用了哪一家，要換在對話頁換。
 */
import { useRef, useState } from "react";
import { useInterpretPlanEdit } from "@workspace/api-client-react";
import type { CoursePlan, PlanEditCourseRef } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/icons";
import { useModelPicker } from "@/components/model-picker";
import type { PlannerSelection } from "@/hooks/use-course-planner";
import { cn } from "@/lib/utils";

const EXAMPLES = ["把星期五的課移掉", "加一門電力電子", "鎖定電磁學"];

function serverMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown } | null)?.data;
  const message =
    data && typeof data === "object" ? (data as { error?: unknown }).error : null;
  return typeof message === "string" && message.trim() ? message : fallback;
}

type Result = {
  note: string;
  understood: boolean;
  changed: boolean;
  added: PlanEditCourseRef[];
  removed: PlanEditCourseRef[];
  /** 這一次修改之前的 selection，給復原用。 */
  previous: PlannerSelection[] | null;
  applied: PlannerSelection[] | null;
};

export function PlanCommandBox({
  workspaceId,
  plan,
  busy,
  onPendingChange,
  onApply,
  className,
}: {
  workspaceId: string;
  plan: CoursePlan;
  busy: boolean;
  onPendingChange: (pending: boolean) => void;
  /** 套用一份 selection；回傳的 Promise 在伺服器回應後 resolve。 */
  onApply: (selection: PlannerSelection[]) => Promise<void>;
  className?: string;
}) {
  const modelPicker = useModelPicker();
  const interpret = useInterpretPlanEdit();
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const inFlight = useRef(false);

  const pending = working || busy;
  const selected = modelPicker.selected;
  const canUndo = result?.previous && result.applied && result.applied.length === plan.courses.length &&
    result.applied.every((entry) => plan.courses.some((course) => course.offeringId === entry.offeringId && course.locked === entry.locked));

  const setCommandPending = (value: boolean) => {
    inFlight.current = value;
    setWorking(value);
    onPendingChange(value);
  };

  const submit = async () => {
    const message = input.trim();
    if (!message || pending || inFlight.current) return;

    const previous: PlannerSelection[] = plan.courses.map((course) => ({
      offeringId: course.offeringId,
      locked: course.locked,
    }));

    setError(null);
    setResult(null);
    setCommandPending(true);
    try {
      const data = await interpret.mutateAsync({
        id: workspaceId,
        planId: plan.planId,
        data: { message, modelProvider: modelPicker.provider },
      });
      const applied = data.changed ? data.selection.map(({ offeringId, locked }) => ({ offeringId, locked })) : null;
      if (applied) {
        try {
          await onApply(applied);
        } catch {
          // The workspace shows the validation or version error.
          return;
        }
      }
      setInput("");
      setResult({
        note: data.note,
        understood: data.understood,
        changed: data.changed,
        added: data.added,
        removed: data.removed,
        previous: applied ? previous : null,
        applied,
      });
    } catch (err) {
      setError(serverMessage(err, "指令沒有送出去。請確認 API 伺服器還在運行，或直接在上面的週課表點選修改。"));
    } finally {
      setCommandPending(false);
    }
  };

  const undo = async () => {
    const previous = result?.previous;
    if (!previous || !canUndo || pending || inFlight.current) return;
    setCommandPending(true);
    try {
      await onApply(previous);
      setResult(null);
    } catch {
      // The workspace reports the error and keeps the current plan visible.
    } finally {
      setCommandPending(false);
    }
  };

  return (
    <div className={cn("cf-inner-card p-4", className)}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="cf-inner-section-title">
          用一句話改課表
        </h2>
        {selected ? (
          <span className="text-[11px] text-muted-foreground">
            解讀指令：{selected.label}
            {selected.external ? "（校外）" : "（校內）"}
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={input}
          maxLength={400}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) void submit();
          }}
          placeholder="例如：把星期五的課移掉"
          className="cf-inner-input min-w-0 flex-1 px-3 text-sm"
          disabled={pending}
          aria-label="用一句話修改這份課表"
        />
        <Button className="cf-inner-cta" onClick={() => void submit()} disabled={pending || !input.trim()}>
          {working ? (
            <Icons.activity className="h-3.5 w-3.5 animate-pulse" />
          ) : (
            <Icons.send className="h-3.5 w-3.5" />
          )}
          {working ? "處理中…" : "修改草稿"}
        </Button>
      </div>

      {result === null && error === null ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setInput(example)}
              disabled={pending}
              className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground transition hover:bg-accent disabled:opacity-50"
            >
              {example}
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <p className="mt-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-[11px] text-destructive">
          {error}
        </p>
      ) : null}

      {result ? (
        <div
          className={cn(
            "mt-2 rounded-md border p-2 text-[11px]",
            result.changed ? "border-primary/40 bg-accent" : "bg-muted/40",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {result.changed ? "已更新草稿" : result.understood ? "沒有改動" : "沒聽懂"}
            </span>
            {result.previous ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => void undo()}
                disabled={pending || !canUndo}
                title={canUndo ? undefined : "課表已有其他變更，無法復原這次指令"}
              >
                <Icons.refresh className="mr-1 h-3 w-3" />
                復原
              </Button>
            ) : null}
          </div>

          {result.note ? (
            <p className="mt-1 whitespace-pre-line text-muted-foreground">{result.note}</p>
          ) : null}

          {result.changed && (result.added.length > 0 || result.removed.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {result.added.length > 0 && <span className="rounded-full bg-card px-2 py-1">新增 {result.added.length} 門</span>}
              {result.removed.length > 0 && <span className="rounded-full bg-card px-2 py-1">移除 {result.removed.length} 門</span>}
            </div>
          )}

          {result.changed ? (
            <p className="mt-1 text-muted-foreground">
              衝堂、先修與學分上限已經依新的內容重新檢查過，結果看上面的課表與警告。
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="mt-2 text-[11px] text-muted-foreground">
        改的是草稿，還沒確認。想問規定（例如畢業學分、加簽流程）請回對話頁 ——
        這個框只會改這份課表。
      </p>
    </div>
  );
}
