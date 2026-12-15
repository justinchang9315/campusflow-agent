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
import { useState } from "react";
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
};

export function PlanCommandBox({
  workspaceId,
  plan,
  busy,
  onApply,
  className,
}: {
  workspaceId: string;
  plan: CoursePlan;
  busy: boolean;
  /** 套用一份 selection；回傳的 Promise 在伺服器回應後 resolve。 */
  onApply: (selection: PlannerSelection[]) => Promise<void>;
  className?: string;
}) {
  const modelPicker = useModelPicker();
  const interpret = useInterpretPlanEdit();
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = interpret.isPending || busy;
  const selected = modelPicker.selected;

  const submit = () => {
    const message = input.trim();
    if (!message || pending) return;

    const previous: PlannerSelection[] = plan.courses.map((course) => ({
      offeringId: course.offeringId,
      locked: course.locked,
    }));

    setError(null);
    interpret.mutate(
      {
        id: workspaceId,
        planId: plan.planId,
        data: { message, modelProvider: modelPicker.provider },
      },
      {
        onSuccess: async (data) => {
          setInput("");
          const base: Result = {
            note: data.note,
            understood: data.understood,
            changed: data.changed,
            added: data.added,
            removed: data.removed,
            previous: null,
          };

          if (!data.changed) {
            setResult(base);
            return;
          }

          try {
            await onApply(
              data.selection.map((entry) => ({
                offeringId: entry.offeringId,
                locked: entry.locked,
              })),
            );
            setResult({ ...base, previous });
          } catch {
            // 套用失敗的原因（409／404）由 useCoursePlanner 的錯誤列說明，
            // 這裡只負責不要留下一則「已經改好了」的假訊息。
            setResult(null);
          }
        },
        onError: (err) => {
          setResult(null);
          setError(
            serverMessage(
              err,
              "指令沒有送出去。請確認 API 伺服器還在運行，或直接在上面的週課表點選修改。",
            ),
          );
        },
      },
    );
  };

  const undo = () => {
    const previous = result?.previous;
    if (!previous || pending) return;
    void onApply(previous)
      .then(() => setResult(null))
      .catch(() => undefined);
  };

  return (
    <div className={cn("rounded-lg border bg-card p-3", className)}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          用一句話改課表
        </p>
        {selected ? (
          <span className="text-[11px] text-muted-foreground">
            解讀指令：{selected.label}
            {selected.external ? "（校外）" : "（校內）"}
          </span>
        ) : null}
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          maxLength={400}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
          placeholder="例如：把星期五的課移掉"
          className="min-w-0 flex-1 rounded-md border bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
          disabled={pending}
          aria-label="用一句話修改這份課表"
        />
        <Button size="sm" onClick={submit} disabled={pending || !input.trim()}>
          {interpret.isPending ? (
            <Icons.activity className="h-3.5 w-3.5 animate-pulse" />
          ) : (
            <Icons.send className="h-3.5 w-3.5" />
          )}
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
                onClick={undo}
                disabled={pending}
              >
                <Icons.refresh className="mr-1 h-3 w-3" />
                復原
              </Button>
            ) : null}
          </div>

          {result.note ? (
            <p className="mt-1 whitespace-pre-line text-muted-foreground">{result.note}</p>
          ) : null}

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
