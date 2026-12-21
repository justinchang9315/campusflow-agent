import { useRef, useState } from "react";
import type {
  CandidateCourse,
  ExcludedCandidate,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icons } from "@/components/icons";
import {
  RequirementTagBadges,
  formatMeetings,
} from "@/components/planner/requirement-tags";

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
  selectedOfferingIds,
  onAdd,
  disabled,
}: {
  candidates: CandidateCourse[];
  selectedOfferingIds: string[];
  onAdd: (candidate: CandidateCourse) => void;
  disabled?: boolean;
}) {
  const resultsRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "available" | "blocked">("all");
  const selected = new Set(selectedOfferingIds);
  const available = candidates.filter(
    (candidate) => !selected.has(candidate.offeringId),
  );
  const query = search.trim().toLowerCase();
  const visible = available.filter((candidate) => {
    const blocked = candidate.blockedReasons.length > 0;
    const matches = [candidate.courseName, candidate.courseCode, candidate.classCode, candidate.category]
      .some((value) => value?.toLowerCase().includes(query));
    return (!query || matches) && (filter === "all" || blocked === (filter === "blocked"));
  });

  return (
    <>
      <h2 className="cf-inner-section-title mb-2">
        <Icons.listChecks aria-hidden="true" className="h-3.5 w-3.5" />
        候選課程（{available.length}）
      </h2>

      {(available.length > 0 || search || filter !== "all") && (
        <div className="mb-2 space-y-2">
          <Input
            type="search"
            aria-label="搜尋候選課程"
            placeholder="搜尋課名、課號或類別"
            className="h-9 rounded-lg bg-card"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resultsRef.current?.scrollTo({ top: 0 });
            }}
          />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="候選課程篩選">
            {([["all", "全部"], ["available", "可加入"], ["blocked", "受限制"]] as const).map(([value, label]) => (
              <Button
                key={value}
                type="button"
                variant="outline"
                size="sm"
                className="cf-inner-chip rounded-md px-2 text-xs"
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  resultsRef.current?.scrollTo({ top: 0 });
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground" role="status">顯示 {visible.length} / {available.length} 門</p>
        </div>
      )}

      <div ref={resultsRef} className="cf-planner-candidate-results" role="region" aria-label="候選課程結果，可垂直捲動" tabIndex={0}>
        {available.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            沒有其他候選課程了。想看更多選擇的話，可以放寬不可上課時段或調高學分。
          </p>
        ) : visible.length === 0 ? (
          <div className="border-t py-2 text-sm">
            找不到符合條件的課程。
            <Button variant="link" size="sm" onClick={() => { setSearch(""); setFilter("all"); }}>清除篩選</Button>
          </div>
        ) : (
          <ul className="divide-y border-t">
            {visible.map((candidate) => {
              const blocked = candidate.blockedReasons.length > 0;
              return (
                <li key={candidate.offeringId} className="py-2 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                    <div className="min-w-0 flex-1 basis-28">
                      <p className="font-medium">
                        {candidate.courseName}
                        <span className="block font-mono text-xs text-muted-foreground">
                          {candidate.courseCode}-{candidate.classCode}
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {candidate.credits == null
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
                        className="h-8 shrink-0 gap-1 rounded-md px-2 text-xs"
                        onClick={() => onAdd(candidate)}
                        disabled={disabled}
                      >
                        <Icons.plus aria-hidden="true" className="h-3 w-3" />
                        加入方案
                      </Button>
                    )}
                  </div>

                  <RequirementTagBadges
                    tags={candidate.requirementTags}
                    className="mt-1.5"
                  />

                  {candidate.scoreReasons.length > 0 && (
                    <details className="mt-1 text-xs text-muted-foreground">
                      <summary className="cursor-pointer font-medium text-accent-foreground">推薦理由（{candidate.scoreReasons.length}）</summary>
                      <ul className="mt-1 list-disc space-y-1 ps-4">
                        {candidate.scoreReasons.map((reason, index) => <li key={index}>{reason}</li>)}
                      </ul>
                    </details>
                  )}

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
    </>
  );
}

export function ExcludedCourseList({ excluded }: { excluded: ExcludedCandidate[] }) {
  return (
    <ul className="divide-y">
      {excluded.map((item) => (
        <li key={item.offeringId} className="py-2 text-xs">
          <p className="font-medium">
            <span className="me-1 rounded bg-muted px-1.5 py-0.5">{EXCLUSION_LABELS[item.code]}</span>
            {item.courseCode} {item.courseName}
          </p>
          <p className="mt-1 text-muted-foreground">{item.reason}</p>
        </li>
      ))}
    </ul>
  );
}
