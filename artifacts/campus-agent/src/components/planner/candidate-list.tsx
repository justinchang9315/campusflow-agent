import { useState } from "react";
import type {
  CandidateCourse,
  ExcludedCandidate,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/icons";
import {
  RequirementTagBadges,
  formatMeetings,
} from "@/components/planner/requirement-tags";
import { cn } from "@/lib/utils";

/**
 * 候選課程清單與「為什麼沒有推薦它」（11_18Agent.md §12.2）。
 *
 * 兩區分開，因為學生問的是兩個不同的問題：
 *
 *   候選  「還有什麼可以加？」—— 可以直接按加入。
 *   排除  「為什麼沒有排到某門課？」—— 不能加，但必須看得到理由。
 *         沒有這一區的話，一門因為「星期五被你排除」而消失的課，
 *         在畫面上和「沒有這門課」看起來一模一樣。
 *
 * blockedReasons 非空的候選顯示但不能加入：學分不明時總學分無法驗證，
 * 自動排進去就等於宣稱一個算不出來的上限檢查通過了。
 */

const EXCLUSION_LABELS: Record<ExcludedCandidate["code"], string> = {
  ALREADY_COMPLETED: "已通過",
  IN_PROGRESS: "還在修",
  AVOIDED: "你不想選",
  UNAVAILABLE_WEEKDAY: "排除的星期",
  UNAVAILABLE_SLOT: "排除的時段",
};

export function CandidateList({
  candidates,
  excluded,
  selectedOfferingIds,
  onAdd,
  disabled,
}: {
  candidates: CandidateCourse[];
  excluded: ExcludedCandidate[];
  selectedOfferingIds: string[];
  onAdd: (candidate: CandidateCourse) => void;
  disabled?: boolean;
}) {
  const [showExcluded, setShowExcluded] = useState(false);
  const selected = new Set(selectedOfferingIds);
  const available = candidates.filter(
    (candidate) => !selected.has(candidate.offeringId),
  );

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Icons.listChecks className="h-3.5 w-3.5" />
          候選課程（{available.length}）
        </p>

        {available.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            沒有其他候選課程了。想看更多選擇的話，可以放寬不可上課時段或調高學分。
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {available.map((candidate) => {
              const blocked = candidate.blockedReasons.length > 0;
              return (
                <li
                  key={candidate.offeringId}
                  className={cn(
                    "rounded-lg border p-2 text-xs",
                    blocked ? "border-dashed bg-muted/40" : "bg-card",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {candidate.courseName}
                        <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                          {candidate.courseCode}-{candidate.classCode}
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {candidate.credits === null
                          ? "學分未知"
                          : `${candidate.credits} 學分`}
                        {" · "}
                        {candidate.category}
                        {" · "}
                        {formatMeetings(candidate.meetings)}
                      </p>
                    </div>

                    {blocked ? (
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        不可自動排入
                      </span>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 shrink-0 px-2 text-[11px]"
                        onClick={() => onAdd(candidate)}
                        disabled={disabled}
                      >
                        <Icons.plus className="mr-1 h-3 w-3" />
                        加入
                      </Button>
                    )}
                  </div>

                  <RequirementTagBadges
                    tags={candidate.requirementTags}
                    className="mt-1.5"
                  />

                  {candidate.scoreReasons.length > 0 ? (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {candidate.scoreReasons[0]}
                    </p>
                  ) : null}

                  {blocked ? (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                      {candidate.blockedReasons.includes("CREDITS_UNKNOWN")
                        ? "官方課綱頁沒有這門課的學分，加進來會讓總學分無法驗證。"
                        : "依已核對的先修規則，這門課的先修條件還沒滿足。"}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {excluded.length > 0 ? (
        <div className="rounded-lg border bg-card p-2.5">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 text-xs font-medium"
            onClick={() => setShowExcluded((value) => !value)}
          >
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Icons.eye className="h-3.5 w-3.5" />
              為什麼沒有推薦某些課（{excluded.length}）
            </span>
            <Icons.chevronDown
              className={cn(
                "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                showExcluded && "rotate-180",
              )}
            />
          </button>

          {showExcluded ? (
            <ul className="mt-2 flex flex-col gap-1 text-[11px]">
              {excluded.map((item) => (
                <li key={item.offeringId} className="flex flex-col">
                  <span>
                    <span className="mr-1 rounded bg-muted px-1 py-0.5 text-[10px]">
                      {EXCLUSION_LABELS[item.code]}
                    </span>
                    {item.courseCode} {item.courseName}
                  </span>
                  <span className="text-muted-foreground">{item.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
