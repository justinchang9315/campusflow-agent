import type { CourseBrowseContext } from "../conversation-context";
import { MAX_PERIOD, parseScheduleCodes, WEEKDAY_LABELS, type ScheduleSlot } from "./time-code";

export type TimeWindow = { weekdays?: number[]; from?: number; to?: number };
export type CourseTimeFilter = { include: TimeWindow[]; exclude: TimeWindow[]; requireAll: boolean };

const DAYS = "一二三四五六日";
const day = "[一二三四五六日天1-7]";
const weekdayPrefix = "(?:週|周|星期|禮拜)";
const daySeparator = "(?:、|或(?:者)?|和|及|與|跟)";
const weekdayList = new RegExp(`${weekdayPrefix}(${day})((?:\\s*${daySeparator}\\s*(?:${weekdayPrefix})?${day})*)`, "g");
const shorthandDays = new RegExp(`(?:^|\\s|排除|避開|只能|只在)(${day}(?:\\s*${daySeparator}\\s*${day})+)(?![\\d節門堂班個])`, "g");
const periods = /第\s*(\d+)(?:\s*(?:到|至|[-–~～])\s*第?\s*(\d+))?\s*節/g;
const unavailable = /不能|沒空|沒有空|不行|不要|避開|別排|不排|排除|不想|不方便|無法上|除了/;
const onlyAvailable = /只能|只在|才有空|才可以|只(?:能)?上/;
const timeLanguage = /上午|早上|下午|晚上|夜間|中午|\d{1,2}:\d{2}|\d{1,2}點/;
const weekdayRange = new RegExp(`${weekdayPrefix}${day}\\s*(?:到|至|[-–~～])\\s*(?:${weekdayPrefix})?${day}`);
const CLAUSE_SEPARATOR = /[，,。！？!?；;（）()]/;
const invalidWeekday = new RegExp(`${weekdayPrefix}(?:[089零八九十]|\\d{2,})`);
const hasWeekday = new RegExp(`${weekdayPrefix}${day}|${shorthandDays.source}`);
const ambiguousNegation = /不排除|不必(?:避開|排除)|不是.*(?:不能|沒空|不行)|並非.*(?:不能|沒空|不行)/;
/** 這個子句在「問課」，不是在陳述自己的行程。 */
const asksAboutCourses = /哪些|哪一些|哪幾|有沒有|幾門|幾班|幾個班|列出|清單|查詢|查看|能選|可選|可以選|[呢嗎][?？]?$/;
/** 明確的篩選動作。「避開」「排除」本來就會被 unavailable 認成否定，列在這裡是為了語氣判斷。 */
const filterVerb = /只看|只在|只能|改看|篩選|限定|指定|避開|排除/;
/** 「星期三的通識」——星期後面接「的」是修飾語，不是陳述。 */
const attributive = new RegExp(`${weekdayPrefix}${day}\\s*的`);

/** 子句扣掉時段詞之後什麼都不剩。按鈕帶回來的條件就是這個形狀。 */
function onlyTimeTokens(clause: string): boolean {
  return !clause.replace(weekdayList, "").replace(shorthandDays, "").replace(periods, "").trim();
}

/**
 * 這個子句是**行程陳述**，不是篩選條件。
 *
 * 「我星期三要打工」原本會被當成「只查星期三」，於是學生拿到的正好是他
 * 不能上的那幾班。往否定詞表加「打工」是打地鼠 —— 下一句是「有實驗」
 * 「要上班」。所以改看語氣：非否定的子句要能形成條件，得有問課的語氣
 * （哪些、有沒有、呢）、明確的篩選動作（只看、只在），或是星期後面接「的」。
 *
 * 只有時段詞的子句不在此列：那是追問按鈕與「那星期三呢」的形狀。
 */
function isScheduleStatement(clause: string, negative: boolean): boolean {
  if (negative || onlyTimeTokens(clause) || attributive.test(clause)) return false;
  return !asksAboutCourses.test(clause) && !filterVerb.test(clause);
}

/**
 * 句子裡被當成行程陳述的那些星期。
 *
 * 給呼叫端問一個**具體**的問題用：「要避開整個星期三，還是只避開哪幾節？」
 * 與 resolveCourseTimeFilter 共用 isScheduleStatement，判斷不會各走各的。
 */
export function statedScheduleWeekdays(question: string): number[] {
  const stated: number[] = [];
  for (const clause of question.normalize("NFKC").split(CLAUSE_SEPARATOR)) {
    const weekdays = [...new Set(weekdaysOf(clause).flat())];
    if (!weekdays.length) continue;
    if (isScheduleStatement(clause, unavailable.test(clause))) stated.push(...weekdays);
  }
  return [...new Set(stated)];
}

export function mentionsCourseTime(question: string): boolean {
  return hasWeekday.test(question) || /第\s*\d+[^，,。！？!?]{0,16}節/.test(question);
}

function weekdaysOf(clause: string): number[][] {
  return [...clause.matchAll(weekdayList), ...clause.matchAll(shorthandDays)].map((match) =>
    [...new Set([...`${match[1]}${match[2] ?? ""}`.matchAll(new RegExp(day, "g"))]
      .map(([value]) => Number(value) || DAYS.indexOf(value === "天" ? "日" : value) + 1))]);
}

export function resolveCourseTimeFilter(question: string, previous?: CourseBrowseContext): CourseTimeFilter | null {
  const legacyWindow = { weekdays: previous?.weekday ? [previous.weekday] : undefined,
    from: previous?.periodRange?.[0], to: previous?.periodRange?.[1] };
  const prior: CourseTimeFilter = previous?.timeFilter ?? {
    include: legacyWindow.weekdays || legacyWindow.from ? [legacyWindow] : [], exclude: [], requireAll: false,
  };
  const reset = /不限(?:星期|時段)|取消篩選/.test(question);
  const include: TimeWindow[] = [];
  const exclude: TimeWindow[] = [];
  let requireAll = false;
  let danglingExclusion = false;
  let bareInclusion = false;
  for (const clause of question.split(CLAUSE_SEPARATOR)) {
    const dayGroups = weekdaysOf(clause);
    const weekdays = [...new Set(dayGroups.flat())];
    const matches = [...clause.matchAll(periods)];
    const negative = unavailable.test(clause);
    if (timeLanguage.test(clause) || weekdayRange.test(clause) || invalidWeekday.test(clause) || ambiguousNegation.test(clause) ||
        /第\s*\d+[^，,。！？!?]{0,16}節/.test(clause.replace(periods, "")) ||
        (negative && onlyAvailable.test(clause))) return null;
    if (!weekdays.length && !matches.length) {
      danglingExclusion ||= negative;
      continue;
    }
    // 行程陳述先問清楚，不要猜。訊息由呼叫端用 statedScheduleWeekdays() 組。
    if (isScheduleStatement(clause, negative)) return null;
    // 兩組各自帶節次的時段須分句，避免把節次套到另一個星期。
    if (dayGroups.length > 1 || (matches.length && new RegExp(`節.*${weekdayPrefix}${day}`).test(clause)) ||
        (negative && /但|不過|除外|其他|以外/.test(clause))) return null;
    if (matches.length > 1 && negative && /(?:可以|有空)/.test(clause)) return null;
    const windows = matches.length ? matches.map(([, first, last]) => ({
      weekdays: weekdays.length ? weekdays : undefined, from: Number(first), to: Number(last ?? first),
    })) : [{ weekdays }];
    if (windows.some((window) => "from" in window && (window.from! < 1 || window.to! > MAX_PERIOD || window.from! > window.to!))) return null;
    (negative ? exclude : include).push(...windows);
    if (!negative && !clause.replace(weekdayList, "").replace(shorthandDays, "").replace(periods, "").trim()) bareInclusion = true;
    requireAll ||= !negative && onlyAvailable.test(clause);
  }
  if ((danglingExclusion && (include.length || exclude.length)) || (bareInclusion && exclude.length && !/[；;（(]/.test(question))) return null;
  if (reset) return { include, exclude, requireAll };

  // 「第 6 到第 8 節」沿用前一輪的星期。按鈕把完整篩選條件帶回來。
  const previousInclude = prior.include.length === 1 ? prior.include[0] : undefined;
  if (include.length === 1 && previousInclude) {
    const window = include[0]!;
    const suppliesDays = Boolean(window.weekdays);
    if (!suppliesDays) window.weekdays = previousInclude.weekdays;
    requireAll ||= !suppliesDays && prior.requireAll;
    if (!window.from && !requireAll) {
      window.from = previousInclude.from;
      window.to = previousInclude.to;
    }
  }
  const excluded = new Map([...prior.exclude, ...exclude].map((window) => [JSON.stringify(window), window]));
  return { include: include.length ? include : prior.include,
    exclude: [...excluded.values()], requireAll: include.length ? requireAll : prior.requireAll };
}

export function matchCourseTime(codes: readonly string[], filter: CourseTimeFilter): "match" | "excluded" | "unknown" {
  if (!filter.include.length && !filter.exclude.length) return "match";
  const { slots, unparsed } = parseScheduleCodes(codes);
  const matches = (slot: ScheduleSlot, win: TimeWindow) =>
    (!win.weekdays || win.weekdays.includes(slot.weekday)) && (!win.from || (slot.period >= win.from && slot.period <= win.to!));
  const inWindow = (slot: ScheduleSlot) => filter.include.some((window) => matches(slot, window));
  if (slots.some((slot) => filter.exclude.some((window) => matches(slot, window)))) return "excluded";
  if (filter.requireAll && slots.some((slot) => !inWindow(slot))) return "excluded";
  if (!slots.length || unparsed.length) return "unknown";
  return !filter.include.length || slots.some(inWindow) ? "match" : "excluded";
}

export function courseTimeLabels(filter: CourseTimeFilter, language: "zh-TW" | "en", separator = "、"): string[] {
  const en = language === "en";
  const daysEn = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const label = ({ weekdays, from, to }: TimeWindow) => {
    const days = weekdays?.map((weekday) => (en ? daysEn : WEEKDAY_LABELS)[weekday]).join(en ? " or " : "或") ?? "";
    const period = from === undefined ? "" : from === to ? `${from}` : `${from}–${to}`;
    if (en) return [days, period ? `${from === to ? "period" : "periods"} ${period}` : ""].filter(Boolean).join(" ");
    return [days, period ? `第 ${period} 節` : ""].filter(Boolean).join(separator);
  };
  const include = filter.include.map(label);
  if (filter.requireAll && include.length) include[0] = `${en ? "Only " : "只在"}${include[0]}`;
  return [...include, ...filter.exclude.map((window) => `${en ? "Exclude " : "排除"}${label(window)}`)];
}
