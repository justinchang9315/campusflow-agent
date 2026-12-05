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

export type WeeklyTimetableProps = {
  courses: PlannedCourse[];
  /** 學生標記為不可上課的星期，整欄會上灰底。 */
  unavailableWeekdays?: number[];
  selectedCourseCode?: string | null;
  onSelectCourse?: (course: PlannedCourse) => void;
};

export function WeeklyTimetable({
  courses,
  unavailableWeekdays = [],
  selectedCourseCode,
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

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] border-separate border-spacing-1 text-xs">
          <thead>
            <tr>
              <th className="w-10" />
              {weekdays.map((day) => (
                <th
                  key={day}
                  className={cn(
                    "rounded-md px-1 py-1 font-medium",
                    unavailableWeekdays.includes(day)
                      ? "bg-muted text-muted-foreground line-through"
                      : "text-muted-foreground",
                  )}
                >
                  {WEEKDAY_LABELS[day - 1]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {periods.map((period) => (
              <tr key={period}>
                <th className="w-10 pr-1 text-right align-top text-[11px] font-normal text-muted-foreground">
                  {period}
                </th>
                {weekdays.map((day) => {
                  const list = cells.get(`${day}-${period}`) ?? [];
                  const blocked = unavailableWeekdays.includes(day);

                  if (list.length === 0) {
                    return (
                      <td
                        key={day}
                        className={cn(
                          "h-9 rounded-md border border-dashed",
                          blocked ? "bg-muted/60" : "bg-card",
                        )}
                      />
                    );
                  }

                  return (
                    <td key={day} className="h-9 align-top">
                      <div className="flex h-full flex-col gap-0.5">
                        {list.map((cell) => {
                          const active =
                            selectedCourseCode === cell.course.courseCode;
                          return (
                            <button
                              key={`${cell.course.offeringId}-${period}`}
                              type="button"
                              onClick={() => onSelectCourse?.(cell.course)}
                              title={`${cell.course.courseCode} ${cell.course.courseName}`}
                              className={cn(
                                "flex-1 overflow-hidden rounded-md border px-1 py-0.5 text-left leading-tight transition",
                                cell.conflicting
                                  ? "border-destructive bg-destructive/15 text-destructive"
                                  : "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200",
                                active && "ring-2 ring-primary ring-offset-1",
                              )}
                            >
                              <span className="block truncate font-medium">
                                {cell.course.courseName}
                              </span>
                              {cell.course.locked ? (
                                <Icons.lock className="mt-0.5 inline h-2.5 w-2.5" />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-muted-foreground">
        左欄是節次，不是鐘點時間 ——
        官方作息時間表尚未確認，所以這裡不換算成幾點幾分。
        紅色表示同一節有兩門課（衝堂）。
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
