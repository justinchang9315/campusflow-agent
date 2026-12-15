import type { RequirementTag } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

/**
 * 推薦理由標籤的顯示名稱。
 *
 * 是伺服器 REQUIREMENT_TAG_LABELS 的鏡像。用 `Record<RequirementTag, …>`
 * 而不是 `Partial<…>` 是刻意的：RequirementTag 由 openapi 產生，
 * 伺服器新增一個標籤而這裡忘了補，typecheck 會先失敗 ——
 * 否則畫面上會出現一個沒有名字的空白標籤。
 */
export const REQUIREMENT_TAG_LABELS: Record<RequirementTag, string> = {
  UNTAKEN_REQUIRED: "必修未修",
  AUDIT_FINDING: "審查點名",
  RETAKE_FAILED: "需重修",
  RETAKE_WITHDRAWN: "曾停修",
  DEPT_REQUIRED: "系必修",
  REQUIRED_ELECTIVE: "必選修",
  CATEGORY_GAP: "補類別學分",
  PROGRAM_REQUIRED: "學程必修",
  CAREER_MATCH: "符合方向",
  PROGRAM_LABEL: "學程課程",
  STUDENT_PREFERRED: "你指定的",
  GRADE_MATCH: "本年級",
};

/** 畢業急迫性相關的標籤用較強的顏色，軟性偏好用中性色。 */
const URGENT_TAGS: readonly RequirementTag[] = [
  "UNTAKEN_REQUIRED",
  "AUDIT_FINDING",
  "RETAKE_FAILED",
];

export function RequirementTagBadges({
  tags,
  className,
}: {
  tags: RequirementTag[];
  className?: string;
}) {
  if (tags.length === 0) return null;

  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {tags.map((tag) => (
        <span
          key={tag}
          className={cn(
            "rounded px-1.5 py-0.5 text-[10px] font-medium",
            tag === "STUDENT_PREFERRED"
              ? "bg-primary/15 text-primary"
              : URGENT_TAGS.includes(tag)
                ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                : "bg-muted text-muted-foreground",
          )}
        >
          {REQUIREMENT_TAG_LABELS[tag]}
        </span>
      ))}
    </div>
  );
}

/** 時間代碼轉成「一 3-5」這種短標籤。只說節次，不說鐘點。 */
export function formatMeetings(
  meetings: Array<{ weekday: number; period: number }>,
): string {
  if (meetings.length === 0) return "時間未定";

  const labels = ["一", "二", "三", "四", "五", "六", "日"];
  const byDay = new Map<number, number[]>();
  for (const meeting of meetings) {
    const list = byDay.get(meeting.weekday) ?? [];
    list.push(meeting.period);
    byDay.set(meeting.weekday, list);
  }

  const parts: string[] = [];
  for (const day of [...byDay.keys()].sort((a, b) => a - b)) {
    const periods = [...byDay.get(day)!].sort((a, b) => a - b);
    const ranges: string[] = [];
    let start = periods[0]!;
    let previous = start;
    for (const period of periods.slice(1)) {
      if (period === previous + 1) {
        previous = period;
        continue;
      }
      ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
      start = period;
      previous = period;
    }
    ranges.push(start === previous ? `${start}` : `${start}-${previous}`);
    parts.push(`${labels[day - 1]} ${ranges.join("、")}`);
  }

  return parts.join("，");
}
