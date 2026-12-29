import { readdir, readFile } from "node:fs/promises";
import type { AgentVisual } from "../agent-engine";
import type { ConversationTurn, CourseBrowseContext } from "../conversation-context";
import { fromRepoRoot } from "../paths";
import { requestedSemesters } from "../rag/hybrid";
import { ENGLISH_INSTRUCTION, parseCourseOfferings, resolveOfferingSemester, type MarkdownOffering } from "./offering-markdown";
import { formatSchedule, parseScheduleCodes, WEEKDAY_LABELS } from "./time-code";
import { courseTimeLabels, matchCourseTime, mentionsCourseTime, resolveCourseTimeFilter, statedScheduleWeekdays } from "./time-filter";
import { DEFAULT_LANGUAGE, type Language } from "../auth";
import { t } from "../i18n";
import { isCourseRecommendationRequest } from "../intent";

const MILITARY = /軍訓|軍事訓練|全民國防教育|國防課/;
const ENGLISH_COURSE = /\b(?:English|IELTS)\b/i;
const CLASSICS_CODE = "FC003";
const CLASSICS_NAME = /經典選讀|\bA Guide to Classics\b/i;
const CLASSICS_RECOMMENDATION = /推薦|建議|哪.{0,6}(?:好|適合)|\brecommend(?:ation|ations|ed)?\b/i;
const CLASSICS_BOOKS = /書目|讀什麼|讀哪些|\b(?:books?|reading list)\b/i;
const CLASSICS_THEMES = [
  { books: /西遊記|聊齋誌異|水滸傳|紅樓夢/, zh: "中國古典小說", en: "Chinese classic novels" },
  { books: /莊子|道德經|易經/, zh: "中國哲學", en: "Chinese philosophy" },
  { books: /愛彌兒|民主與教育/, zh: "教育思想", en: "Educational thought" },
  { books: /羅生門|銀河鐵道之夜/, zh: "日本文學", en: "Japanese literature" },
];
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
/** 指定學分數的篩選。「幾學分」是在問學分，不是在篩，所以不會命中這一條。 */
const creditFilter = /(\d+)\s*學分/;
/**
 * 已辨識但這份公開清單支援不了的條件。
 *
 * 只收**有確定比對式**的那幾種。主題（「在地關懷」）不列在這裡 —— 它跟
 * 一般語句分不開，宣稱「我注意到了」會是假的；主題由「實際套用了哪些條件」
 * 那一行讓學生自己看出來沒被用到。
 */
const UNSUPPORTED_FILTERS = [
  { pattern: /(?:[一二三四1-4]\s*年級|大[一二三四])/, key: "offeringGradeUnsupported" },
] as const;
const ruleOrAction = /抵免|折抵|折減|役期|兵役|認列|加簽|停修|擋修|先修|還差|還沒修|沒修過|要修幾|修滿|畢業|資格|名額|額滿|退選|衝堂|代選|幫我送|重複選|怎麼選|如何選|學分(?:上限|規定|要求)|是(?:系|共同)?必修嗎/;
/** 篩選條件本身。句首與句中兩種形式共用這組詞，避免兩邊各寫一份。 */
const filterTokens = /(?:週|周|星期|禮拜)[一二三四五六日天1-7]|英文授課|英語授課|(?:完整|全部|所有)清單|不限(?:語言|星期|時段)|取消篩選/;
const filterFollowup = new RegExp(`^(?:那\\s*)?(?:(?:還有|只看|只在|只能|篩選|改看|有沒有|避開|排除|不要|不想要)\\s*)?(?:${filterTokens.source})`);
// 條件詞也可能落在句中：「有哪些是星期三的」。只放寬位置會把「我星期三要打工」
// 這種陳述也當成篩選，連帶繼承上一輪的學期與範圍，所以另外要求疑問語氣。
const asksWhich = /哪些|哪一些|哪幾|有沒有|[呢嗎][?？]?$/;
const affirmative = /^(?:好(?:啊|呀|的)?|想(?:看|查)?|可以|要|請(?:幫我)?查|幫我查)(?:[，,\s]*(?:幫我查|查一下|看一下|給我看))?[。.!！\s]*$/;
const offeredSchedule = /^(?:查看 \d{2,3}-[12] .+ (?:全部)?上課時段(?:（.+）)?|查詢 \d{2,3}-[12] 軍訓上課時段)$/;
const exactTopic = /^(?:查詢|查看) \d{2,3}-[12] (.+?) (?:完整開課清單|開課清單|全部上課時段|上課時段)(?:\(.+\))?$/;
const offeringFile = /^course-offering-(\d{2,3}-[12])(?:-([a-z0-9]+))?\.md$/i;
const courseCode = /\b[A-Z]{2,6}\d{3}[A-Z]?\b/gi;

type OfferingDocument = {
  department?: string;
  courses: MarkdownOffering[];
  source: { qaId: string; title: string; url: string | null; effectiveYear: string };
};

async function readOfferingDocument({ name, semester }: { name: string; semester: string }): Promise<OfferingDocument> {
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
}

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
  const explicitSemesters = requestedSemesters(question);
  const wantsRecommendation = isCourseRecommendationRequest(question);
  if (ruleOrAction.test(question) || (!wantsRecommendation && /幫我選|排.{0,8}課表/.test(question)) || explicitSemesters.size > 1) return null;

  const previous = lastTurn?.courseBrowse;
  const mentionsTime = mentionsCourseTime(question);
  const namedTopic = question.match(exactTopic)?.[1];
  const explicitGroup = GROUPS.find((group) => group.label === namedTopic);
  const requestedGroups = matchingCourseGroups(question);
  const asksAboutTime = /^(?:那|它|這門|這些|可否|可以)?\s*(?:上課時間|時間|上課時段|時段)(?:呢|是什麼|[?？。!！\s])*$/u.test(question);
  const wantsSchedule = scheduleRequest.test(question) || Boolean(asksAboutTime && previous);
  const wantsCount = countRequest.test(question);
  const wantsList = listRequest.test(question) || wantsRecommendation;
  const wantsCredits = creditRequest.test(question);
  const asksForCourses = /課表|課程|開課|選課/.test(question);
  const continuesFilter = filterFollowup.test(question)
    || (filterTokens.test(question) && asksWhich.test(question));
  const asksForTimeFilter = mentionsTime && (/^(?:那\s*)?第\s*\d/.test(question) || asksWhich.test(question));
  const continuesTopic = Boolean(previous && question.length <= 40 && (continuesFilter || asksForTimeFilter || asksAboutTime));
  const requestedCodes = [...new Set(question.match(courseCode)?.map((code) => code.toUpperCase()))];
  if (CLASSICS_NAME.test(question) && !requestedCodes.includes(CLASSICS_CODE)) requestedCodes.push(CLASSICS_CODE);
  const classics = requestedCodes.length === 1 && requestedCodes[0] === CLASSICS_CODE;
  if (classics && /規定|評分|給分|(?:算|計入|屬於).{0,8}(?:通識|共同必修)/.test(question)) return null;
  const recommendsClassics = classics && CLASSICS_RECOMMENDATION.test(question);
  const asksForClassicsBooks = classics && CLASSICS_BOOKS.test(question);
  const wantsLookup = lookupRequest.test(question) && !/聯絡方式|電話|辦公時間|流程|規定/.test(question);
  if (!wantsSchedule && !wantsCount && !wantsList && !wantsCredits && !wantsLookup && !continuesTopic &&
      !recommendsClassics && !asksForClassicsBooks &&
      !(requestedCodes.length && /^(?:[A-Z]{2,6}\d{3}[A-Z]?\s*[、,/]?\s*)+$/i.test(question))) return null;
  // 來源不含全校所有系所。沒有對象的一般查詢可先選擇已收錄的範圍。
  const canAskForScope = asksForCourses || (wantsList && /有什麼課|有哪些課/.test(question));
  const relatedToPrevious = continuesTopic || Boolean(previous?.topic &&
    (requestedGroups.some((group) => group.label === previous.topic) || requestedCodes.includes(previous.topic)));
  const previousSemester = relatedToPrevious ? previous?.semester : undefined;
  let semester = resolveOfferingSemester(question, previousSemester, preferences?.targetSemester, now);
  if (!/^\d{2,3}-[12]$/.test(semester)) return null;
  const files = (await readdir(fromRepoRoot("knowledge"))).flatMap((name) => {
    const match = name.match(offeringFile);
    return match ? [{ name, semester: match[1]!, department: match[2] ?? "312" }] : [];
  });
  const exploringClassics = classics || (continuesTopic && previous?.topic === CLASSICS_CODE);
  const classicsDocuments = new Map<string, OfferingDocument>();
  if (exploringClassics) {
    const generalEducationFiles = files.filter((file) => file.department === "901");
    for (const [name, document] of await Promise.all(generalEducationFiles.map(async (file) =>
      [file.name, await readOfferingDocument(file)] as const))) {
      classicsDocuments.set(name, document);
    }
  }
  const byTerm = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const departmentSemesters = (department: string) =>
    [...new Set(files.filter((file) => file.department === department).map((file) => file.semester))].sort(byTerm);
  const classicsSemesters = [...new Set([...classicsDocuments.values()]
    .filter((doc) => doc.courses.some((course) => course.code === CLASSICS_CODE))
    .map((doc) => doc.source.effectiveYear))].sort(byTerm);
  /**
   * 這個主題在哪些學期有資料。開課單位看檔名就知道，不必讀檔；
   * FC003 住在通識那幾份檔案裡面，所以只有它要看內容。
   */
  const topicSemesters = classics ? classicsSemesters
    : requestedGroups.length === 1 ? departmentSemesters(requestedGroups[0]!.department) : [];
  const termIsSet = explicitSemesters.size > 0 || /下學期|這學期|本學期/.test(question)
    || Boolean(previousSemester || preferences?.targetSemester);
  /**
   * 學生沒講學期，而推算出來的學期沒有這個主題的資料時，直接用下一個
   * 有資料的學期回答，並在第一行說明用的是哪一個學期。
   *
   * **不限推薦問句。**「有推薦的通識嗎」和「通識我週一不能上，有哪些」卡在
   * 同一個地方，而兩者都沒有指定學期 —— 沒有任何說法會被這個切換推翻。
   * 只有 FC003 享有這個待遇的話，同一句話問經典選讀會得到答案、問通識
   * 卻被要求先選學期，那個落差學生看得出來。
   *
   * 指定了學期就保留學生指定的那一個（含「這學期」與工作區偏好），照實說
   * 沒有收錄。只往後找，不把已經過去的學期當成建議。
   */
  const suggestedSemester = !termIsSet && !topicSemesters.includes(semester)
    ? topicSemesters.find((term) => byTerm(term, semester) > 0)
    : undefined;
  semester = suggestedSemester ?? semester;
  const documents = await Promise.all(files.filter((file) => file.semester === semester)
    .map((file) => classicsDocuments.get(file.name) ?? readOfferingDocument(file)));

  // 通用類別名稱（例如「體育」）須涵蓋該單位的所有班別。
  const courses = documents.flatMap((document) => document.courses);
  /**
   * 課號前綴是**明確條件**，不是打錯的課號。
   *
   * 「115-2 星期一的ID通識有哪些」原本把 ID 整個丟掉，回了全部星期一的通識 ——
   * 18 門、24 個班別，而正解是 4 門、5 個班別，列出的那幾門還沒有一門是 ID。
   * ID 是通識跨域課程的課號代碼（knowledge/general-education-115.md 第四條）。
   *
   * 有效前綴從當期快照推導，不寫死：別的開課單位（EEB 等）自動適用，而且
   * 問句裡不存在於快照的字母串不會被誤認成條件。大寫才算 —— 學生打的是課號。
   * 完整課號（ID001）走原本的精確比對，不經過這裡。
   */
  const catalogPrefixes = new Set(courses.map((course) => course.code.replace(/\d.*$/, "")));
  const requestedPrefix = requestedCodes.length ? undefined
    : [...question.matchAll(/\b([A-Z]{2,6})\b/g)].map((match) => match[1]!)
        .find((value) => catalogPrefixes.has(value));
  const namedCodes = requestedCodes.length ? requestedCodes
    : explicitGroup ? [] : matchNamedCourses(question, courses);
  let group = requestedGroups.length === 1 ? requestedGroups[0] : undefined;
  let codes = requestedCodes.length || !group ? namedCodes : namedCodes.filter((code) => {
    const match = courses.find((course) => course.code === code);
    return match && normalizeCourseName(match.name) !== normalizeCourseName(group!.label);
  });
  if (requestedGroups.length > 1 && !requestedCodes.length) {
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
    otherSemesters: group ? departmentSemesters(group.department) : topicSemesters,
    suggestedSemester: Boolean(suggestedSemester), recommendsClassics, wantsRecommendation, requestedPrefix,
    question, previous: relatedToPrevious && previous?.semester === semester ? previous : undefined,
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
  suggestedSemester: boolean;
  recommendsClassics: boolean;
  wantsRecommendation: boolean;
  /** 這一輪問句裡的課號前綴；沿用上一輪的條件在 renderOfferings 裡解。 */
  requestedPrefix: string | undefined;
  question: string;
  previous?: CourseBrowseContext;
  view: "schedule" | "count" | "list";
  unavailableWeekdays: readonly number[];
  language: Language;
}): { answer: string; visual: AgentVisual } {
  const { semester, group, codes, documents, question, previous, view, language } = input;
  const topic = group?.label ?? codes.join("/");
  const classics = topic === CLASSICS_CODE;
  const title = classics ? t("offeringClassicsTitle", language) : group
    ? (language === "en" ? `${group.labelEn} course list` : `${group.label}開課清單`)
    : (language === "en" ? "Course offering data" : "課程開課資料");
  const followUps: NonNullable<AgentVisual["followUps"]> = [];
  const visual: AgentVisual = { kind: "slide", title, followUps };
  if (!documents.length || (classics && !documents.some((doc) => doc.courses.some((course) => course.code === CLASSICS_CODE)))) {
    const available = input.otherSemesters.filter((term) => term !== semester);
    if (group || classics) followUps.push(...available.slice(-2).map((term) => ({
      label: t("btnSemester", language)(term, group ? groupName(group, language) : title),
      request: `查詢 ${term} ${topic} 開課清單`,
    })));
    return { visual, answer: t("offeringTitleMissing", language)(semester, title, available) };
  }
  const isSameTopic = previous && (previous.topic ?? "通識") === topic;
  const prior = isSameTopic ? previous : undefined;
  const timeFilter = resolveCourseTimeFilter(question, prior);
  const englishOnly = /不限語言|取消篩選/.test(question) ? undefined
    : ENGLISH_INSTRUCTION.test(question) || prior?.englishOnly || undefined;
  // 追問與「查看完整清單」要保留前綴，只有明講取消篩選才清掉。
  const codePrefix = /取消篩選/.test(question) ? undefined : (input.requestedPrefix ?? prior?.codePrefix);
  const requestedCredits = creditRequest.test(question) ? undefined : question.match(creditFilter)?.[1];
  const credits = /取消篩選/.test(question) ? undefined : (requestedCredits ?? prior?.credits);
  if (!timeFilter) {
    visual.courseBrowse = { ...prior, semester, topic, showSchedule: view === "schedule", englishOnly };
    // 學生講的是自己的行程（「我星期三要打工」）時，問一個具體的問題：
    // 泛泛地請他「確認星期與節次」等於要他把話再說一次。
    const stated = statedScheduleWeekdays(question);
    const days = stated.length
      ? courseTimeLabels({ include: [{ weekdays: stated }], exclude: [], requireAll: false }, language).join("")
      : "";
    return { visual, answer: days
      ? t("offeringConfirmStatedTime", language)(days)
      : t("offeringConfirmTime", language) };
  }
  const filteredByTime = timeFilter.include.length > 0 || timeFilter.exclude.length > 0;
  const onlyWindow = timeFilter.include.length === 1 ? timeFilter.include[0] : undefined;
  const weekday = onlyWindow?.weekdays?.length === 1 ? onlyWindow.weekdays[0] : undefined;
  const periodRange: [number, number] | undefined = onlyWindow?.from ? [onlyWindow.from, onlyWindow.to!] : undefined;
  const filters = [...courseTimeLabels(timeFilter, "zh-TW", ""),
    ...(codePrefix ? [t("offeringCodePrefix", "zh-TW")(codePrefix)] : []),
    ...(credits ? [`${credits} 學分`] : []),
    ...(englishOnly ? ["英語授課"] : [])];
  const inScope = documents.map((document) => ({
    ...document,
    courses: document.courses.filter((course) => group ? (group.includes?.(course) ?? true) : codes.includes(course.code)),
  }));
  const uniqueOfferings = new Map<string, MarkdownOffering>();
  for (const course of inScope.flatMap((document) => document.courses)) {
    uniqueOfferings.set(`${course.code}:${course.section}`, course);
  }
  const offerings = [...uniqueOfferings.values()];
  const filtered: MarkdownOffering[] = [];
  const unknown: MarkdownOffering[] = [];
  const creditsUnknown: MarkdownOffering[] = [];
  for (const course of offerings) {
    if (englishOnly && !course.english) continue;
    if (codePrefix && !course.code.startsWith(codePrefix)) continue;
    // 學分「未取得」不能當成符合，也不能默默消失 —— 另外列出來讓學生自己去查。
    if (credits && course.credits !== credits) {
      if (course.credits === "未取得") creditsUnknown.push(course);
      continue;
    }
    const match = matchCourseTime(course.schedule, timeFilter);
    if (match === "match") filtered.push(course);
    if (match === "unknown") unknown.push(course);
  }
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
  const shownFilters = [...courseTimeLabels(timeFilter, language),
    ...(codePrefix ? [t("offeringCodePrefix", language)(codePrefix)] : []),
    ...(credits ? [t("offeringCreditsFilter", language)(credits)] : []),
    ...(englishOnly ? filterLabels(["英語授課"], language) : [])];
  const answer = [offerings.length
    ? (group?.label === "軍訓" && !filters.length
      ? t("offeringCountMilitary", language)(semester, groups.size, filtered.length)
      : t("offeringCount", language)(semester, scope, shownFilters, groups.size, filtered.length))
    : t("offeringNone", language)(semester, scope)];
  if (input.wantsRecommendation && !classics && filtered.length) {
    answer.push(t("offeringRecommendationBasis", language));
  }

  if (input.suggestedSemester) answer.unshift(t("offeringSuggestedSemester", language)(semester));
  const full = /完整|列出|所有|全部/.test(question);
  const option = (suffix: string, activeFilters = filters, verb = "查詢") =>
    `${verb} ${semester} ${topic} ${suffix}${activeFilters.length ? `（${activeFilters.join("；")}）` : ""}`;
  const showSchedule = view === "schedule" || (classics && view === "list" && !creditRequest.test(question));
  if (view === "list" && !showSchedule && groups.size) {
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
  const candidates = input.recommendsClassics && !full
    ? filtered.filter((course) => course.readingList && !course.internationalStudentsOnly) : [];
  const recommend = candidates.length > 0;
  if (showSchedule && filtered.length) {
    let visible = full || filtered.length <= 12 ? filtered : previewSchedule(groups, 12);
    if (classics && recommend) {
      const selections = CLASSICS_THEMES.flatMap(({ books }) => {
        const course = candidates.find((row) => books.test(row.readingList ?? ""));
        return course ? [course] : [];
      });
      visible = [...new Set([...selections, ...candidates])].slice(0, 4);
      answer.push(t("offeringClassicsRecommendation", language));
    } else if (visible.length < filtered.length) {
      answer.push(t("offeringSchedulePreview", language)(visible.length));
    }
    answer.push(visible.map((course) => {
      const name = course.name.replace(/^全民國防教育軍事訓練課程[-－]\s*/, "");
      const row = `${course.code} ${name}（${course.section} 班） · ${formatSchedule(course.schedule)}`;
      if (!classics) return `- ${row}`;
      const theme = recommend && CLASSICS_THEMES.find(({ books }) => books.test(course.readingList ?? ""));
      const detail = course.readingList ? t("offeringReadingList", language)(course.readingList) : t("offeringNoReadingList", language);
      const eligibility = course.internationalStudentsOnly ? t("offeringInternationalStudentsOnly", language)
        : course.seniorPriority ? t("offeringSeniorPriority", language) : "";
      return `- ${theme ? `**${language === "en" ? theme.en : theme.zh}** · ` : ""}${row} · ${detail}${eligibility ? ` · ${eligibility}` : ""}`;
    }).join("\n"));
    if (visible.length < filtered.length) {
      followUps.push(classics
        ? { label: t("btnAllClassicsSections", language), request: option("全部上課時段", filters.length ? filters : ["取消篩選"], "查看") }
        : { label: t("btnAllSchedules", language), request: option("全部上課時段") });
    }
  }
  for (const { pattern, key } of UNSUPPORTED_FILTERS) {
    if (pattern.test(question)) answer.push(t(key, language));
  }
  if (creditsUnknown.length) {
    answer.push(t("offeringCreditsUnknown", language)(creditsUnknown.length,
      creditsUnknown.slice(0, 5).map((course) => `${course.code} ${course.section}`).join("、")));
  }
  if (unknown.length) {
    const shown = full ? unknown : unknown.slice(0, 5);
    answer.push(t("offeringUnknownSchedule", language)(unknown.length, shown.map((course) => `${course.code} ${course.section}`).join("、")));
  }
  if ((filtered.length || unknown.length) && (showSchedule || filteredByTime)) {
    answer.push(t("offeringScheduleNote", language)(filteredByTime));
  }

  // 開課清單、課號與時段都來自同一份當期文件。
  const sources = (offerings.length ? inScope.filter((document) => document.courses.length) : group ? inScope : []).map((doc) => doc.source);
  if (sources.length) {
    answer.push(`${t("offeringPortalNote", language)}${sources.map((source) => `[${source.qaId}]`).join("")}`);
    visual.sources = sources;
  }
  visual.courseBrowse = { semester, topic, showSchedule, weekday, englishOnly, periodRange, timeFilter, codePrefix, credits };
  const offerSchedule = !showSchedule && filtered.length > 0;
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
  const suggestedDay = !filteredByTime && (!showSchedule || filtered.length > 12)
    ? [...availableDays].sort((a, b) => a - b).find((value) => !input.unavailableWeekdays.includes(value))
    : undefined;
  if (suggestedDay) {
    const label = WEEKDAY_LABELS[suggestedDay]!;
    followUps.push({
      label: t("btnWeekdayOnly", language)(filterLabels([label], language)[0]!),
      request: option(showSchedule ? "上課時段" : "開課清單", [label, ...filters]) });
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
  } else if (classics && recommend && followUps.some((item) => offeredSchedule.test(item.request))) {
    answer.push(t("offeringClassicsCompare", language));
  } else if (followUps.length) {
    answer.push(t("followUpPromptShort", language));
  }
  if (!showSchedule && filteredByTime) {
    visual.bullets = filtered.slice(0, 6).map((course) =>
      `${course.code} ${course.name} ${course.section} 班 · ${formatSchedule(course.schedule)}`);
  }
  return { answer: answer.join("\n\n"), visual };
}
