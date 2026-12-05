import type {
  PlanCategoryGap,
  PlanCreditLimit,
} from "@workspace/api-client-react";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * 畢業進度面板（11_18Agent.md §12.1 的左欄）。
 *
 * 只顯示**這份目錄排得出課的類別**（系必修、選修）。通識、共同必修、
 * 院必修與外語的課程不在結構化目錄裡，算出差額卻排不出課只會讓學生
 * 以為系統壞了 —— 所以那些類別在這裡不出現，改由下方那句話說明。
 *
 * 每一條都附「已取得 / 規定」，不只給差額：只給「還差 12 學分」的話，
 * 學生無法判斷這個數字是不是算錯了。
 */

export function GraduationProgress({
  gaps,
  creditLimit,
  totalCredits,
  creditTargetReason,
}: {
  gaps: PlanCategoryGap[];
  creditLimit?: PlanCreditLimit | null;
  totalCredits: number;
  creditTargetReason?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border bg-card p-3">
        <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Icons.graduationCap className="h-3.5 w-3.5" />
          畢業缺口
        </p>

        {gaps.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            無法對應你的入學年度畢業規定，所以沒有顯示任何差額。
            這表示系統不知道規定額度，不表示你已經修完。
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {gaps.map((gap) => {
              const pct =
                gap.required > 0
                  ? Math.min(100, (gap.earned / gap.required) * 100)
                  : 0;
              const done = gap.remaining === 0;
              return (
                <div key={gap.courseType}>
                  <div className="mb-1 flex items-baseline justify-between gap-2">
                    <p className="text-xs font-medium">{gap.label}</p>
                    <p className="shrink-0 text-xs tabular-nums">
                      <span className="font-semibold">{gap.earned}</span>
                      <span className="text-muted-foreground">
                        {" / "}
                        {gap.required}
                      </span>
                    </p>
                  </div>
                  <div className="mb-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        done ? "bg-emerald-500" : "bg-amber-500",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {done ? "已達規定額度。" : `還差 ${gap.remaining} 學分。`}
                    {gap.note ? ` ${gap.note}` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        <p className="mt-3 border-t pt-2 text-[11px] text-muted-foreground">
          只列出這份開課目錄排得出課的類別。通識、共同必修、院必修、外語與體育
          不在目錄裡，它們的差額要看畢業資格審查報表。
        </p>
      </div>

      <div className="rounded-lg border bg-card p-3">
        <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Icons.target className="h-3.5 w-3.5" />
          本學期學分
        </p>
        <p className="text-sm">
          <span className="text-2xl font-bold tabular-nums">{totalCredits}</span>
          <span className="ml-1 text-xs text-muted-foreground">學分</span>
        </p>
        {creditLimit ? (
          <p className="mt-1 text-[11px] text-muted-foreground">
            學則範圍 {creditLimit.minCredits}～{creditLimit.maxCredits} 學分
            （依 {creditLimit.sourceSemester} 選課公告）。
            符合超修資格並經核可可再加 {creditLimit.overloadExtraCredits} 學分，
            系統看不到你的學業平均與核可紀錄，所以不會替你假設。
          </p>
        ) : (
          <p className="mt-1 text-[11px] text-muted-foreground">
            年級無法確定，所以沒有檢查學則的學分上下限。
          </p>
        )}
        {creditTargetReason ? (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {creditTargetReason}
          </p>
        ) : null}
      </div>
    </div>
  );
}
