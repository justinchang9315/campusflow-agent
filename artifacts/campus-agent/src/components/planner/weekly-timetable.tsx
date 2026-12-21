import type { PlannedCourse } from "@workspace/api-client-react";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * 互動式週課表（11_18Agent.md §12.1）。
 *
 * 兩個刻意的限制，都是為了不說出沒有依據的話：
 *
 *   1. **只寫「第 N 節」，不寫幾點幾分。** 官方作息時間表還沒確認
 *      （§18.5），所以把節次換算成鐘點會是推測。節次對照表日後補上
 *      之後，這裡才能顯示時間。
 *
 *   2. **沒有時間代碼的課不放進格子裡**，另外列在下方的「時間未定」區。
 *      把畢業專題硬塞進某一格會讓學生以為那個時段被佔用了；留空
 *      又會讓他以為沒選到那門課。兩種都是錯的，所以分開顯示。
 */

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

/** 一門課在表格裡的一個格子。 */
type Cell = {
  course: PlannedCourse;
  /** 同一天同一節有兩門課時，兩門都要顯示 —— 衝堂必須看得見。 */
  conflicting: boolean;
};

type CourseBlock = {
  course: PlannedCourse;
  firstPeriod: number;
  lastPeriod: number;
  conflictingPeriods: number[];
};

// Group the existing timetable cells for display. Give overlapping blocks separate lanes.
function buildDayLanes(cells: Map<string, Cell[]>, day: number, periods: number[]): CourseBlock[][] {
  const byOffering = new Map<string, CourseBlock>();
  const blocks: CourseBlock[] = [];

  for (const period of periods) {
    for (const { course, conflicting } of cells.get(`${day}-${period}`) ?? []) {
      const previous = byOffering.get(course.offeringId);
      if (previous?.lastPeriod === period) continue;
      if (previous?.lastPeriod === period - 1) {
        previous.lastPeriod = period;
        if (conflicting) previous.conflictingPeriods.push(period);
      } else {
        const block = { course, firstPeriod: period, lastPeriod: period, conflictingPeriods: conflicting ? [period] : [] };
        byOffering.set(course.offeringId, block);
        blocks.push(block);
      }
    }
  }

  const lanes: CourseBlock[][] = [[]];
  for (const block of blocks) {
    const lane = lanes.find((entries) => (entries.at(-1)?.lastPeriod ?? -Infinity) < block.firstPeriod);
    if (lane) lane.push(block);
    else lanes.push([block]);
  }
  return lanes;
}

export type WeeklyTimetableProps = {
  courses: PlannedCourse[];
  /** 學生標記為不可上課的星期，整欄會上灰底。 */
  unavailableWeekdays?: number[];
  selectedCourseCode?: string | null;
  selectedOfferingId?: string | null;
  onSelectCourse?: (course: PlannedCourse) => void;
};

export function WeeklyTimetable({
  courses,
  unavailableWeekdays = [],
  selectedCourseCode,
  selectedOfferingId,
  onSelectCourse,
}: WeeklyTimetableProps) {
  const scheduled = courses.filter((course) => !course.scheduleUnknown);
  const unscheduled = courses.filter((course) => course.scheduleUnknown);

  // 格子索引：`${weekday}-${period}` → 這一格的課。
  const cells = new Map<string, Cell[]>();
  let minPeriod = Number.POSITIVE_INFINITY;
  let maxPeriod = 0;
  const usedWeekdays = new Set<number>();

  for (const course of scheduled) {
    for (const meeting of course.meetings) {
      const key = `${meeting.weekday}-${meeting.period}`;
      const list = cells.get(key) ?? [];
      list.push({ course, conflicting: false });
      cells.set(key, list);
      minPeriod = Math.min(minPeriod, meeting.period);
      maxPeriod = Math.max(maxPeriod, meeting.period);
      usedWeekdays.add(meeting.weekday);
    }
  }

  for (const list of cells.values()) {
    if (list.length > 1) for (const cell of list) cell.conflicting = true;
  }

  if (!Number.isFinite(minPeriod)) {
    minPeriod = 1;
    maxPeriod = 1;
  }

  // 週一到週五固定顯示，週六日只在真的有課時才出現 —— 多兩個永遠空白的
  // 欄位會把格子壓窄，手機上更明顯。
  const weekdays = [1, 2, 3, 4, 5].concat(
    [6, 7].filter((day) => usedWeekdays.has(day)),
  );
  const periods = Array.from(
    { length: maxPeriod - minPeriod + 1 },
    (_, index) => minPeriod + index,
  );
  const days = weekdays.map((day) => ({ day, lanes: buildDayLanes(cells, day, periods) }));
  const laneCount = days.reduce((count, { lanes }) => count + lanes.length, 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="cf-inner-inset flex flex-wrap items-center gap-x-3 gap-y-2 p-2.5 text-xs">
        <span className="font-semibold">{courses.length} 門課</span>
        <span className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded border border-primary/35 bg-accent" />已安排</span>
        <span className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded border border-destructive bg-destructive/20" />衝堂</span>
        <span className="flex items-center gap-1"><Icons.lock aria-hidden="true" className="h-3.5 w-3.5 text-accent-foreground" />已鎖定</span>
        <span className="flex items-center gap-1"><span aria-hidden="true" className="h-3 w-3 rounded border bg-muted" />不排課日</span>
      </div>
      <div className="cf-table-scroll" role="region" aria-label="每週課表，可左右捲動" tabIndex={0}>
        <table className="w-full table-fixed border-separate border-spacing-1 text-xs" style={{ minWidth: `${Math.max(32, 3 + laneCount * 5.25)}rem` }}>
          <colgroup><col className="w-12" /></colgroup>
          {days.map(({ day, lanes }) => <colgroup key={day} span={lanes.length} />)}
          <thead>
            <tr>
              <th scope="col" className="w-12 rounded-md bg-muted p-1">節次</th>
              {days.map(({ day, lanes }) => (
                <th
                  key={day}
                  scope="colgroup"
                  colSpan={lanes.length}
                  className={cn(
                    "rounded-md px-1 py-1 font-medium",
                    unavailableWeekdays.includes(day)
                      ? "bg-muted text-muted-foreground"
                      : "bg-accent text-accent-foreground",
                  )}
                >
                  週{WEEKDAY_LABELS[day - 1]}
                  {unavailableWeekdays.includes(day) && <span className="block">不排課</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {periods.map((period) => (
              <tr key={period}>
                <th scope="row" className="w-12 rounded-md bg-muted p-1 text-center text-xs font-medium text-muted-foreground">
                  第 {period} 節
                </th>
                {days.flatMap(({ day, lanes }) => lanes.map((lane, laneIndex) => {
                  const key = `${day}-${laneIndex}`;
                  const block = lane.find(({ firstPeriod, lastPeriod }) => firstPeriod <= period && period <= lastPeriod);
                  if (!block) {
                    return <td key={key} className={cn("h-10 rounded-md border border-dashed", unavailableWeekdays.includes(day) ? "bg-muted/60" : "bg-card")} />;
                  }
                  if (block.firstPeriod !== period) return null;

                  const { course, firstPeriod, lastPeriod, conflictingPeriods } = block;
                  const active = selectedOfferingId ? selectedOfferingId === course.offeringId : selectedCourseCode === course.courseCode;
                  const periodLabel = firstPeriod === lastPeriod ? `第 ${firstPeriod} 節` : `第 ${firstPeriod}–${lastPeriod} 節`;
                  return (
                    <td key={key} rowSpan={lastPeriod - firstPeriod + 1} className={cn(
                      "relative h-10 rounded-md border align-top",
                      conflictingPeriods.length > 0 ? "border-destructive bg-destructive/10 text-destructive" : "border-primary/35 bg-accent text-accent-foreground",
                      active && "ring-2 ring-primary",
                    )}>
                      <button
                        type="button"
                        onClick={() => onSelectCourse?.(course)}
                        title={`${course.courseCode} ${course.courseName}`}
                        aria-pressed={active}
                        disabled={!onSelectCourse}
                        className="block w-full rounded-md px-1.5 py-1.5 text-start leading-snug enabled:after:absolute enabled:after:inset-0"
                      >
                        <span className="block font-semibold [overflow-wrap:anywhere]">{course.courseName}</span>
                        <span className="mt-0.5 block text-[10px]">{periodLabel}</span>
                        {course.locked && <span className="mt-0.5 flex items-center gap-1 text-[10px]"><Icons.lock aria-hidden="true" className="h-3 w-3 shrink-0" />已鎖定</span>}
                        {conflictingPeriods.length > 0 && <span className="mt-0.5 block text-[10px]">第 {conflictingPeriods.join("、")} 節衝堂</span>}
                      </button>
                    </td>
                  );
                }))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-muted-foreground">
        左欄是節次，不是鐘點時間 ——
        官方作息時間表尚未確認，所以這裡不換算成幾點幾分。
        紅色標示有衝堂的課程，區塊內列出重疊節次。
      </p>

      {unscheduled.length > 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <p className="mb-1 flex items-center gap-1.5 font-medium">
            <Icons.clock className="h-3.5 w-3.5" />
            時間未定（{unscheduled.length} 門，不納入衝堂判斷）
          </p>
          <ul className="flex flex-col gap-0.5">
            {unscheduled.map((course) => (
              <li key={course.offeringId}>
                <button
                  type="button"
                  className="text-left underline-offset-2 hover:underline"
                  disabled={!onSelectCourse}
                  onClick={() => onSelectCourse?.(course)}
                >
                  {course.courseCode} {course.courseName}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1">
            這些課在開課目錄裡沒有時間代碼（例如畢業專題、專業實習），
            實際時間要跟授課教師確認。
          </p>
        </div>
      ) : null}
    </div>
  );
}
