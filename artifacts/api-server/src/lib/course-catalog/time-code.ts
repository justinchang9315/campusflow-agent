/**
 * 課程時間代碼的解讀（11_18Agent.md §15 Phase 2、§18.5）。
 *
 * 公開查詢頁的「時間／教室」欄給的是像 `108`、`204`、`510` 這樣的三碼代碼。
 * 115-2 電機乙組的 48 個有時間的班別，代碼全部落在 102～510，
 * 第一碼 1–5、後兩碼 02–10，與「第一碼＝星期、後兩碼＝節次」一致。
 *
 * 但官方的節次對照表還沒確認（§18.5），所以這裡劃一條界線：
 *
 *   **衝堂判斷不使用這個解讀。** 兩門課是否衝堂只比對原始代碼是否相同 ——
 *   `108` 和 `108` 衝堂，不管 108 代表幾點。這是精確的，不含任何推測。
 *
 *   **解讀只用於顯示。** 把 `108` 排進週課表需要知道星期與節次，
 *   這個推導會被標示為「依代碼推導」，而且不宣稱任何鐘點時間
 *   （第 8 節是幾點幾分仍然需要官方作息時間表）。
 */

/** 星期上限：代碼第一碼。目前觀察到 1–5，但週六日課程也用同一套編碼。 */
const MAX_WEEKDAY = 7;
/** 節次上限。元智的夜間課程可到第 14 節，取一個寬鬆但有界的上限。 */
export const MAX_PERIOD = 14;

export type ScheduleSlot = {
  /** 1＝星期一 … 7＝星期日。 */
  weekday: number;
  /** 第幾節。 */
  period: number;
  /** 網站原始代碼，保留下來以便衝堂判斷與人工核對。 */
  raw: string;
};

export const WEEKDAY_LABELS = [
  "",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
  "星期日",
] as const;

/**
 * 解讀單一代碼。無法確定的一律回 null，不猜。
 *
 * 回 null 不代表那門課沒有時間，而是「我們無法確定它的時間」——
 * 呼叫端必須把這種課標示為時間未知，而不是當成沒有課。
 */
export function parseScheduleCode(input: string): ScheduleSlot | null {
  const raw = input.trim();
  if (!/^\d{3}$/.test(raw)) return null;

  const weekday = Number(raw[0]);
  const period = Number(raw.slice(1));

  if (weekday < 1 || weekday > MAX_WEEKDAY) return null;
  if (period < 1 || period > MAX_PERIOD) return null;

  return { weekday, period, raw };
}

export type ParsedSchedule = {
  slots: ScheduleSlot[];
  /** 無法解讀的原始代碼。有內容時，這門課的時間不可當作已知。 */
  unparsed: string[];
};

export function parseScheduleCodes(codes: readonly string[]): ParsedSchedule {
  const slots: ScheduleSlot[] = [];
  const unparsed: string[] = [];

  for (const code of codes) {
    const trimmed = code.trim();
    if (!trimmed) continue;
    const slot = parseScheduleCode(trimmed);
    if (slot) slots.push(slot);
    else unparsed.push(trimmed);
  }

  return { slots, unparsed };
}

/** 顯示用。只說星期與節次，不說鐘點 —— 鐘點需要官方作息時間表。 */
export function formatSlot(slot: ScheduleSlot): string {
  return `${WEEKDAY_LABELS[slot.weekday]}第 ${slot.period} 節`;
}

/**
 * 把連續節次收合成區間，例如 108、109、110 → 「星期一第 8–10 節」。
 * 純顯示用途。
 */
export function formatSchedule(codes: readonly string[]): string {
  const { slots, unparsed } = parseScheduleCodes(codes);
  const byWeekday = new Map<number, number[]>();

  for (const slot of slots) {
    const list = byWeekday.get(slot.weekday);
    if (list) list.push(slot.period);
    else byWeekday.set(slot.weekday, [slot.period]);
  }

  const parts: string[] = [];
  for (const weekday of [...byWeekday.keys()].sort((a, b) => a - b)) {
    const periods = [...byWeekday.get(weekday)!].sort((a, b) => a - b);
    const ranges: string[] = [];
    let start = periods[0]!;
    let previous = start;

    for (const period of periods.slice(1)) {
      if (period === previous + 1) {
        previous = period;
        continue;
      }
      ranges.push(start === previous ? `${start}` : `${start}–${previous}`);
      start = period;
      previous = period;
    }
    ranges.push(start === previous ? `${start}` : `${start}–${previous}`);

    parts.push(`${WEEKDAY_LABELS[weekday]}第 ${ranges.join("、")} 節`);
  }

  if (unparsed.length > 0) {
    parts.push(`時間代碼無法解讀：${unparsed.join("、")}`);
  }

  return parts.length > 0 ? parts.join("，") : "時間未定";
}

// ---------------------------------------------------------------------------
// 衝堂
// ---------------------------------------------------------------------------

export type ScheduleConflict = {
  /** 兩門互相衝堂的課，鍵由呼叫端定義（通常是 offeringId）。 */
  a: string;
  b: string;
  /** 重疊的原始代碼。 */
  codes: string[];
};

export type SchedulableCourse = {
  key: string;
  scheduleCodes: readonly string[];
};

/**
 * 衝堂判斷。
 *
 * **刻意只比對原始代碼是否相同**，不經過 parseScheduleCode()。
 * 理由：相同代碼必然是同一個時段，這個結論不需要知道代碼的含義，
 * 所以即使官方節次對照表還沒確認，衝堂這個硬限制仍然是精確的。
 */
export function detectScheduleConflicts(
  courses: readonly SchedulableCourse[],
): ScheduleConflict[] {
  const conflicts: ScheduleConflict[] = [];

  for (let i = 0; i < courses.length; i++) {
    for (let j = i + 1; j < courses.length; j++) {
      const first = courses[i]!;
      const second = courses[j]!;
      const firstCodes = new Set(
        first.scheduleCodes.map((code) => code.trim()).filter(Boolean),
      );
      const overlap = second.scheduleCodes
        .map((code) => code.trim())
        .filter((code) => code && firstCodes.has(code));

      if (overlap.length > 0) {
        conflicts.push({
          a: first.key,
          b: second.key,
          codes: [...new Set(overlap)].sort(),
        });
      }
    }
  }

  return conflicts;
}

/** 沒有任何時間代碼的課：不能參與衝堂判斷，必須另外標示。 */
export function hasUnknownSchedule(codes: readonly string[]): boolean {
  return codes.map((code) => code.trim()).filter(Boolean).length === 0;
}
