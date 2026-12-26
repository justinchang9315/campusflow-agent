import { readdir, readFile } from "node:fs/promises";
import type { AgentVisual } from "../agent-engine";
import type { ConversationTurn, CourseBrowseContext } from "../conversation-context";
import { fromRepoRoot } from "../paths";
import { requestedSemesters } from "../rag/hybrid";
import { ENGLISH_INSTRUCTION, parseCourseOfferings, resolveOfferingSemester, type MarkdownOffering } from "./offering-markdown";
import { formatSchedule, parseScheduleCodes, WEEKDAY_LABELS } from "./time-code";
import { DEFAULT_LANGUAGE, type Language } from "../auth";
import { t } from "../i18n";

const WEEKDAYS = "一二三四五六日";
const MILITARY = /軍訓|軍事訓練|全民國防教育|國防課/;
const ENGLISH_COURSE = /\b(?:English|IELTS)\b/i;
type CourseGroup = {
  /**
   * 中文標籤是**正規名稱**，不隨語言改變。
   *
   * 它同時出現在三個地方：回答裡的顯示文字、後續查詢按鈕送出的 request
   * 字串（`查詢 115-2 通識 開課清單`），以及 courseBrowse 的 topic。後兩者
   * 會被本檔的正規表示式再解析一次，翻掉就接不回來了，所以只有「顯示」
   * 這一路會換成 labelEn。
   */
  label: string;
  labelEn: string;
  description?: string;
  descriptionEn?: string;
  aliases: RegExp;
  department: string;
  includes?: (course: MarkdownOffering) => boolean;
};
const GROUPS: readonly CourseGroup[] = [
  { label: "通識", labelEn: "general education", description: "通識教學部的通識教育課程",
    descriptionEn: "general education courses from the College of General Education", aliases: /通識/, department: "901",
    includes: (course: MarkdownOffering) => course.category === "通識教育課程" },
  { label: "軍訓", labelEn: "military training", description: "軍訓選修",
    descriptionEn: "military training electives", aliases: MILITARY, department: "903",
    includes: (course: MarkdownOffering) => course.category === "選修" && MILITARY.test(course.name) },
  { label: "體育", labelEn: "physical education", aliases: /體育/, department: "904" },
  { label: "國文", labelEn: "Chinese", aliases: /國文|大學中文|中文共同必修/, department: "901",
    includes: (course: MarkdownOffering) => course.category === "共同必修" && course.code.startsWith("CL") },
  { label: "英文", labelEn: "English", aliases: /英文|英語/, department: "906",
    includes: (course: MarkdownOffering) => ENGLISH_COURSE.test(course.englishName) },
  { label: "外語", labelEn: "foreign languages", aliases: /外語|第二外語|語言課/, department: "906",
    includes: (course: MarkdownOffering) => /(?:日|法|德|韓|泰|越南|西班牙|台灣原住民族)語/.test(course.name)
      || ENGLISH_COURSE.test(course.englishName) },
  { label: "探索跨域", labelEn: "interdisciplinary exploration",
    aliases: /探索跨域|跨域(?:課|選修|開課)/, department: "909" },
  { label: "電機乙組", labelEn: "Electrical Engineering (Group B)",
    aliases: /電機(?:工程學系)?乙組|電機乙|\bEEB\b/i, department: "312" },
];
const scheduleRequest = /(?:上課|開課)?時段|上課時間|何時上課|哪時(?:候)?上課|什麼時候上課|哪天上課|第幾節/;
const countRequest = /幾門|幾個班|多少(?:門|班)/;
const listRequest = /有哪些|有什麼|有開|有沒有|開(?:了|設)?(?:什麼|哪些)|開[嗎？?]|哪些|清單|列表|列出|能選|可選|可以選|選什麼/;
const lookupRequest = /^\s*(?:(?:請|幫我|想|可以|我要)\s*)?(?:查詢|查看|查一下|找一下|看一下)/;
const creditRequest = /幾學分|多少學分/;
const ruleOrAction = /抵免|折抵|折減|役期|兵役|認列|加簽|停修|擋修|先修|還差|還沒修|沒修過|要修幾|修滿|畢業|資格|名額|額滿|退選|衝堂|排.{0,8}課表|幫我選|代選|幫我送|重複選|怎麼選|如何選|學分(?:上限|規定|要求)|是(?:系|共同)?必修嗎/;
/** 篩選條件本身。句首與句中兩種形式共用這組詞，避免兩邊各寫一份。 */
const filterTokens = /(?:週|周|星期|禮拜)[一二三四五六日天1-7]|英文授課|英語授課|(?:完整|全部|所有)清單|不限(?:語言|星期|時段)|取消篩選/;
const filterFollowup = new RegExp(`^(?:那\\s*)?(?:(?:還有|只看|篩選|改看|有沒有)\\s*)?(?:${filterTokens.source})`);
// 條件詞也可能落在句中：「有哪些是星期三的」。只放寬位置會把「我星期三要打工」
// 這種陳述也當成篩選，連帶繼承上一輪的學期與範圍，所以另外要求疑問語氣。
const asksWhich = /哪些|哪一些|哪幾|有沒有|[呢嗎][?？]?$/;
const periodPattern = /第\s*(\d{1,2})(?:\s*(?:到|至|[-–~～])\s*第?\s*(\d{1,2}))?\s*節/;
const affirmative = /^(?:好(?:啊|呀|的)?|想(?:看|查)?|可以|要|請(?:幫我)?查|幫我查)(?:[，,\s]*(?:幫我查|查一下|看一下|給我看))?[。.!！\s]*$/;
const offeredSchedule = /^(?:查看 \d{2,3}-[12] .+ 上課時段(?:（.+）)?|查詢 \d{2,3}-[12] 軍訓上課時段)$/;
const exactTopic = /^(?:查詢|查看) \d{2,3}-[12] (.+?) (?:完整開課清單|開課清單|全部上課時段|上課時段)(?:\(.+\))?$/;
const offeringFile = /^course-offering-(\d{2,3}-[12])(?:-([a-z0-9]+))?\.md$/i;
const courseCode = /\b[A-Z]{2,6}\d{3}[A-Z]?\b/gi;

type OfferingDocument = {
  department?: string;
  courses: MarkdownOffering[];
  source: { qaId: string; title: string; url: string | null; effectiveYear: string };
};

function matchingCourseGroups(question: string): readonly CourseGroup[] {
  const topic = question.match(exactTopic)?.[1];
  const group = GROUPS.find((choice) => choice.label === topic);
  if (group) return [group];
  const withoutInstruction = question.replace(new RegExp(ENGLISH_INSTRUCTION.source, "g"), "");
  return GROUPS.filter((choice) => choice.aliases.test(withoutInstruction));
}

export function buildCourseCatalogFollowUp(
  question: string,
  preferredSemester?: string,
  recentRequests: readonly string[] = [],
  evidenceSemester?: string,
  now = new Date(),
): NonNullable<AgentVisual["followUps"]>[number] | undefined {
  const normalized = question.normalize("NFKC");
  const explicitSemesters = requestedSemesters(normalized);
  if (explicitSemesters.size > 1) return undefined;
  const groups = matchingCourseGroups(normalized);
  const codes = normalized.match(courseCode);
  if (!codes && groups.length > 1) return undefined;
  const topic = codes ? [...new Set(codes.map((code) => code.toUpperCase()))].join("/") : groups[0]?.label;
  const hasTerm = explicitSemesters.size > 0 || /下學期|本學期|這學期/.test(normalized);
  const previous = recentRequests.at(-1);
  const sameTopic = topic && previous && (codes
    ? previous.match(courseCode)?.some((code) => codes.some((current) => current.toUpperCase() === code.toUpperCase()))
    : matchingCourseGroups(previous.normalize("NFKC")).some((group) => group.label === topic));
  const reference = !hasTerm && !evidenceSemester && sameTopic && previous && requestedSemesters(previous).size <= 1
    ? previous
    : normalized;
  const semester = resolveOfferingSemester(reference, evidenceSemester, preferredSemester, now);
  if (!/^\d{2,3}-[12]$/.test(semester)) return undefined;
  return {
    label: topic ? `查看${topic}開課清單` : "查看開課清單",
    request: `查詢 ${semester} ${topic ? `${topic} ` : ""}開課清單`,
  };
}

/** 顯示用的群組名稱。request 字串與 courseBrowse.topic 一律用正規中文 label。 */
function groupName(group: CourseGroup, language: Language): string {
  return language === "en" ? group.labelEn : group.label;
}

function groupScope(group: CourseGroup, language: Language): string {
  if (language === "en") return group.descriptionEn ?? group.labelEn;
  return group.description ?? group.label;
}

/**
 * 篩選條件的顯示文字。
 *
 * 條件本身（「星期二」「英語授課」）在 request 字串裡是中文的，因為送回來
 * 之後要再被解析一次；這裡只負責把它們翻成看得懂的英文來顯示。
 */
const FILTER_LABELS_EN: Record<string, string> = {
  星期一: "Monday", 星期二: "Tuesday", 星期三: "Wednesday", 星期四: "Thursday",
  星期五: "Friday", 星期六: "Saturday", 星期日: "Sunday",
  英語授課: "English-taught", 取消篩選: "no filter",
};

function filterLabels(filters: readonly string[], language: Language): string[] {
  if (language !== "en") return [...filters];
  return filters.map((filter) => FILTER_LABELS_EN[filter]
    ?? filter.replace(/^第 (\d+)(?:–(\d+))? 節$/, (_, from: string, to?: string) =>
      to ? `periods ${from}–${to}` : `period ${from}`));
}

function normalizeCourseName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]/gu, "");
}

function matchNamedCourses(question: string, courses: MarkdownOffering[]): string[] {
  const query = normalizeCourseName(question);
  const matchingNames = new Map<string, Set<string>>();
  for (const course of courses) {
    for (const value of [course.name, course.englishName]) {
      const name = normalizeCourseName(value);
      if (name.length < 2 || !query.includes(name)) continue;
      const codes = matchingNames.get(name) ?? new Set<string>();
      codes.add(course.code);
      matchingNames.set(name, codes);
    }
  }
  // 「體適能瑜珈」可能同時命中一個較短的課名，先採用完整課名。
  const names = [...matchingNames.keys()];
  return [...new Set(names.filter((name) => !names.some((other) =>
    other.length > name.length && other.includes(name))).flatMap((name) => [...matchingNames.get(name)!]))];
}

function previewSchedule(groups: Map<string, MarkdownOffering[]>, limit: number): MarkdownOffering[] {
  const courses = [...groups.values()];
  const rows: MarkdownOffering[] = [];
  for (let section = 0; rows.length < limit; section++) {
    const batch = courses.flatMap((sections) => sections[section] ? [sections[section]] : []);
    if (!batch.length) break;
    rows.push(...batch.slice(0, limit - rows.length));
  }
  return rows;
}

export async function lookupCourseOfferings(
  raw: string,
  history: ConversationTurn[],
  preferences?: { targetSemester?: string; unavailableWeekdays?: readonly number[] } | null,
  now = new Date(),
  language: Language = DEFAULT_LANGUAGE,
): Promise<{ answer: string; visual: AgentVisual } | null> {
  const lastTurn = history.at(-1);
  const current = raw.normalize("NFKC").trim();
  const accepted = affirmative.test(current)
    ? lastTurn?.followUpRequests?.find((request) => offeredSchedule.test(request))
    : undefined;
  const question = (accepted ?? current).normalize("NFKC");
  if (ruleOrAction.test(question) || requestedSemesters(question).size > 1) return null;

  const previous = lastTurn?.courseBrowse;
  const period = question.match(periodPattern);
  const namedTopic = question.match(exactTopic)?.[1];
  const explicitGroup = GROUPS.find((group) => group.label === namedTopic);
  const requestedGroups = matchingCourseGroups(question);
  const asksAboutTime = /^(?:那|它|這門|這些|可否|可以)?\s*(?:上課時間|時間|上課時段|時段)(?:呢|是什麼|[?？。!！\s])*$/u.test(question);
  const wantsSchedule = scheduleRequest.test(question) || Boolean(asksAboutTime && previous);
  const wantsCount = countRequest.test(question);
  const wantsList = listRequest.test(question);
  const wantsCredits = creditRequest.test(question);
  const asksForCourses = /課表|課程|開課|選課/.test(question);
  const continuesFilter = filterFollowup.test(question)
    || (filterTokens.test(question) && asksWhich.test(question));
  const continuesTopic = Boolean(previous && question.length <= 40
    && (continuesFilter || period || asksAboutTime));
  const hasCode = question.match(courseCode);
  const wantsLookup = lookupRequest.test(question) && !/聯絡方式|電話|辦公時間|流程|規定/.test(question);
  if (!wantsSchedule && !wantsCount && !wantsList && !wantsCredits && !wantsLookup && !continuesTopic &&
      !(hasCode && /^(?:[A-Z]{2,6}\d{3}[A-Z]?\s*[、,/]?\s*)+$/i.test(question))) return null;
  // 來源不含全校所有系所。沒有對象的一般查詢可先選擇已收錄的範圍。
  const canAskForScope = asksForCourses || (wantsList && /有什麼課|有哪些課/.test(question));
  const relatedToPrevious = continuesTopic || Boolean(previous?.topic &&
    (requestedGroups.some((group) => group.label === previous.topic) || hasCode?.some((code) => code.toUpperCase() === previous.topic)));
  const semester = resolveOfferingSemester(
    question, relatedToPrevious ? previous?.semester : undefined, preferences?.targetSemester, now,
  );
  if (!/^\d{2,3}-[12]$/.test(semester)) return null;
  const files = (await readdir(fromRepoRoot("knowledge"))).flatMap((name) => {
    const match = name.match(offeringFile);
    return match ? [{ name, semester: match[1]!, department: match[2] ?? "312" }] : [];
  });
  const documents = await Promise.all(files.filter((file) => file.semester === semester).map(async ({ name }) => {
    const markdown = await readFile(fromRepoRoot("knowledge", name), "utf8");
    const metadata = (key: string) => markdown.match(new RegExp(`^${key}: *([^\\r\\n]+)`, "m"))?.[1]?.trim();
    return {
      department: metadata("departmentCode")?.replaceAll('"', ""),
      courses: parseCourseOfferings(markdown),
      source: {
        qaId: metadata("id") ?? name,
        title: metadata("title") ?? `${semester} 開課清單`,
        url: metadata("source") ?? null,
        effectiveYear: semester,
      },
    };
  }));

  // 通用類別名稱（例如「體育」）須涵蓋該單位的所有班別。
  const courses = documents.flatMap((document) => document.courses);
  const namedCodes = hasCode ? [...new Set(hasCode.map((code) => code.toUpperCase()))]
    : explicitGroup ? [] : matchNamedCourses(question, courses);
  let group = requestedGroups.length === 1 ? requestedGroups[0] : undefined;
  let codes = hasCode || !group ? namedCodes : namedCodes.filter((code) => {
    const match = courses.find((course) => course.code === code);
    return match && normalizeCourseName(match.name) !== normalizeCourseName(group!.label);
  });
  if (requestedGroups.length > 1 && !hasCode) {
    const action = wantsSchedule ? "上課時段" : "開課清單";
    return {
      answer: t("offeringPickCategory", language)(
        requestedGroups.map((choice) => groupName(choice, language)), semester),
      visual: {
        kind: "slide", title: "開課查詢",
        followUps: requestedGroups.map((choice) => ({
          label: t("btnCategoryAction", language)(groupName(choice, language), action),
          request: `查詢 ${semester} ${choice.label} ${action}`,
        })),
      },
    };
  }
  if (!group && !codes.length && continuesTopic && previous) {
    const topic = previous.topic ?? "通識";
    group = GROUPS.find((choice) => choice.label === topic);
    if (!group) codes = topic.split("/");
  }
  if (wantsCredits && !codes.length) return null;
  if (!group && !codes.length) {
    if (!canAskForScope || !wantsList) return null;
    const availableGroups = GROUPS.filter((choice) => documents.some((doc) => doc.department === choice.department));
    if (!availableGroups.length) {
      const availableTerms = [...new Set(files.map((file) => file.semester))].sort();
      return {
        answer: t("offeringSemesterMissing", language)(semester, availableTerms.length > 0),
        visual: { kind: "slide", title: "開課查詢",
          followUps: availableTerms.slice(-2).map((term) => ({
            label: t("btnSemester", language)(term, language === "en" ? "courses" : "開課"),
            request: `查詢 ${term} 開課清單` })) },
      };
    }
    return {
      answer: t("offeringScopePrompt", language)(
        semester, availableGroups.map((choice) => groupName(choice, language))),
      visual: { kind: "slide", title: "開課查詢",
      followUps: availableGroups.map((choice) => ({
        label: t("btnCategoryList", language)(groupName(choice, language)),
        request: `查詢 ${semester} ${choice.label} 開課清單` })) },
    };
  }
  // 問到課名或課號時，以該課程為查詢範圍。
  if (codes.length) group = undefined;
  const inheritedSchedule = continuesTopic && previous?.showSchedule && !wantsList && !wantsCount && !wantsCredits;
  return renderOfferings({
    semester, group, codes,
    documents: group ? documents.filter((document) => document.department === group.department) : documents,
    otherSemesters: group ? [...new Set(files.filter((file) => file.department === group.department).map((file) => file.semester))].sort() : [],
    question, previous: relatedToPrevious && previous?.semester === semester ? previous : undefined, period,
    view: wantsSchedule || inheritedSchedule ? "schedule" : wantsCount ? "count" : "list",
    unavailableWeekdays: preferences?.unavailableWeekdays ?? [],
    language,
  });
}

function renderOfferings(input: {
  semester: string;
  group?: CourseGroup;
  codes: string[];
  documents: OfferingDocument[];
  otherSemesters: string[];
  question: string;
  previous?: CourseBrowseContext;
  period: RegExpMatchArray | null;
  view: "schedule" | "count" | "list";
  unavailableWeekdays: readonly number[];
  language: Language;
}): { answer: string; visual: AgentVisual } {
  const { semester, group, codes, documents, question, previous, period, view, language } = input;
  const title = group
    ? (language === "en" ? `${group.labelEn} course list` : `${group.label}開課清單`)
    : (language === "en" ? "Course offering data" : "課程開課資料");
  const followUps: NonNullable<AgentVisual["followUps"]> = [];
  const visual: AgentVisual = { kind: "slide", title, followUps };
  if (!documents.length) {
    const available = input.otherSemesters;
    if (group) followUps.push(...available.slice(-2).map((term) => ({
      label: t("btnSemester", language)(term, groupName(group, language)),
      request: `查詢 ${term} ${group.label} 開課清單`,
    })));
    return { visual, answer: t("offeringTitleMissing", language)(semester, title, available) };
  }
  const topic = group?.label ?? codes.join("/");
  const isSameTopic = previous && (previous.topic ?? "通識") === topic;
  const prior = isSameTopic ? previous : undefined;
  const weekdayText = question.match(/(?:週|周|星期|禮拜)([一二三四五六日天1-7])/)?.[1];
  const resetDay = /不限(?:星期|時段)|取消篩選/.test(question);
  const weekday = resetDay ? undefined : weekdayText
    ? (Number(weekdayText) || WEEKDAYS.indexOf(weekdayText === "天" ? "日" : weekdayText) + 1)
    : prior?.weekday;
  const first = Number(period?.[1]);
  const last = Number(period?.[2] ?? period?.[1]);
  const periodRange: [number, number] | undefined = resetDay ? undefined : period
    ? (first >= 1 && last >= first && last <= 14 ? [first, last] : undefined)
    : prior?.periodRange;
  const englishOnly = /不限語言|取消篩選/.test(question) ? undefined
    : ENGLISH_INSTRUCTION.test(question) || prior?.englishOnly || undefined;
  const day = weekday ? WEEKDAY_LABELS[weekday] : "";
  const periodLabel = periodRange
    ? periodRange[0] === periodRange[1] ? `第 ${periodRange[0]} 節` : `第 ${periodRange[0]}–${periodRange[1]} 節`
    : "";
  const filters = [day, periodLabel, englishOnly ? "英語授課" : ""].filter(Boolean);
  const inScope = documents.map((document) => ({
    ...document,
    courses: document.courses.filter((course) => group ? (group.includes?.(course) ?? true) : codes.includes(course.code)),
  }));
  const uniqueOfferings = new Map<string, MarkdownOffering>();
  for (const course of inScope.flatMap((document) => document.courses)) {
    uniqueOfferings.set(`${course.code}:${course.section}`, course);
  }
  const offerings = [...uniqueOfferings.values()];
  const filtered = offerings.filter((course) =>
    (!englishOnly || course.english) &&
    ((!weekday && !periodRange) || parseScheduleCodes(course.schedule).slots.some((slot) =>
      (!weekday || slot.weekday === weekday) && (!periodRange || (slot.period >= periodRange[0] && slot.period <= periodRange[1])))));
  const groups = new Map<string, MarkdownOffering[]>();
  for (const course of filtered) {
    const sections = groups.get(course.code) ?? [];
    sections.push(course);
    groups.set(course.code, sections);
  }
  // 課名與課號不翻譯：學生會拿去跟 Portal 對。
  const displayName = group ? groupName(group, language)
    : (codes.length === 1 && offerings[0] ? offerings[0].name : codes.join(language === "en" ? ", " : "、"));
  const scope = group ? groupScope(group, language) : displayName;
  const shownFilters = filterLabels(filters, language);
  const answer = [offerings.length
    ? (group?.label === "軍訓" && !filters.length
      ? t("offeringCountMilitary", language)(semester, groups.size, filtered.length)
      : t("offeringCount", language)(semester, scope, shownFilters, groups.size, filtered.length))
    : t("offeringNone", language)(semester, scope)];

  const full = /完整|列出|所有|全部/.test(question);
  const option = (suffix: string, activeFilters = filters, verb = "查詢") =>
    `${verb} ${semester} ${topic} ${suffix}${activeFilters.length ? `（${activeFilters.join("、")}）` : ""}`;
  if (view === "list" && groups.size) {
    const rows = [...groups.values()];
    if (!full && rows.length > 6) {
      answer.push(t("offeringPartial", language));
      followUps.push({ label: t("btnFullList", language), request: option("完整開課清單") });
    }
    answer.push((full ? rows : rows.slice(0, 6)).map(([firstCourse, ...others]) => {
      const primary = firstCourse!;
      const sections = [primary, ...others].map((course) => course.section).join("、");
      const credits = [...new Set([primary, ...others].map((course) => course.credits))].join("／");
      return `- ${primary.code} ${primary.name}（${credits === "未取得" ? "學分未取得" : `${credits} 學分`}，${sections} 班）`;
    }).join("\n"));
  }
  if (view === "schedule" && filtered.length) {
    const visible = full || filtered.length <= 12 ? filtered : previewSchedule(groups, 12);
    if (visible.length < filtered.length) answer.push(t("offeringSchedulePreview", language)(visible.length));
    answer.push(visible.map((course) => {
      const name = course.name.replace(/^全民國防教育軍事訓練課程[-－]\s*/, "");
      return `- ${course.code} ${name}（${course.section} 班） · ${formatSchedule(course.schedule)}`;
    }).join("\n"));
    if (visible.length < filtered.length) {
      followUps.push({ label: t("btnAllSchedules", language), request: option("全部上課時段") });
    }
  }
  if (!periodRange && (/上午|早上|下午|晚上|夜間/.test(question) || period)) {
    answer.push(t("offeringPeriodHint", language));
  }
  if (filtered.length && (view === "schedule" || weekday || periodRange)) {
    answer.push(t("offeringScheduleNote", language)(Boolean(weekday || periodRange)));
  }

  // 開課清單、課號與時段都來自同一份當期文件。
  const sources = (offerings.length ? inScope.filter((document) => document.courses.length) : group ? inScope : []).map((doc) => doc.source);
  if (sources.length) {
    answer.push(`${t("offeringPortalNote", language)}${sources.map((source) => `[${source.qaId}]`).join("")}`);
    visual.sources = sources;
  }
  visual.courseBrowse = { semester, topic, showSchedule: view === "schedule", weekday, englishOnly, periodRange };
  const offerSchedule = view !== "schedule" && filtered.length > 0;
  if (offerSchedule) {
    const label = group
      ? t("btnScheduleFor", language)(groupName(group, language))
      : t("btnScheduleGeneric", language);
    followUps.push({ label, request: option("上課時段", filters, "查看") });
  }
  if (group?.label === "通識" && !englishOnly && filtered.some((course) => course.english)) {
    followUps.push({ label: t("btnEnglishTaught", language), request: option(view === "schedule" ? "上課時段" : "開課清單", [...filters, "英語授課"]) });
  }
  const availableDays = new Set(filtered.flatMap((course) =>
    parseScheduleCodes(course.schedule).slots.map((slot) => slot.weekday)));
  const suggestedDay = !weekday && (view !== "schedule" || filtered.length > 12)
    ? [...availableDays].sort((a, b) => a - b).find((value) => !input.unavailableWeekdays.includes(value))
    : undefined;
  if (suggestedDay) {
    const label = WEEKDAY_LABELS[suggestedDay]!;
    followUps.push({
      label: t("btnWeekdayOnly", language)(filterLabels([label], language)[0]!),
      request: option(view === "schedule" ? "上課時段" : "開課清單", [label, ...filters]) });
  }
  if (!filtered.length && offerings.length && filters.length) {
    followUps.push({ label: t("btnClearFilters", language), request: option(view === "schedule" ? "上課時段" : "開課清單", ["取消篩選"]) });
  }
  if (offerSchedule) {
    const subject = group
      ? (language === "en"
        ? (group.label === "軍訓" ? group.labelEn : `${group.labelEn} courses`)
        : (group.label === "軍訓" ? "軍訓" : `${group.label}課程`))
      : displayName;
    answer.push(t("offeringOfferSchedule", language)(subject, semester));
  } else if (followUps.length) {
    answer.push(t("followUpPromptShort", language));
  }
  if (view !== "schedule" && (weekday || periodRange)) {
    visual.bullets = filtered.slice(0, 6).map((course) =>
      `${course.code} ${course.name} ${course.section} 班 · ${formatSchedule(course.schedule)}`);
  }
  return { answer: answer.join("\n\n"), visual };
}
