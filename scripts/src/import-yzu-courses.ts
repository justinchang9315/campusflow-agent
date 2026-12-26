import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { load, type CheerioAPI } from "cheerio";

const SOURCE_URL = "https://portalfun.yzu.edu.tw/cosSelect/index.aspx?D=G";
const DEFAULT_SEMESTER = "115-2";
const DEFAULT_DEPARTMENT_CODE = "312";
const DEFAULT_DEPARTMENT_NAME = "元智大學電機工程學系乙組";
const USER_AGENT =
  "CampusFlowCourseCatalog/1.0 (public academic course importer; educational use)";

/** 課程查詢結果頁共有的字串，用來確認網站版型沒變。 */
const COURSE_QUERY_MARKER = "元智大學課程查詢系統";
/** 官方課綱頁放課程基本資料的區塊 id；學分只有這一頁有。 */
const SYLLABUS_INFO_ID = "Cos_info";
/** 結構化課程目錄的預設目錄；這份是給規劃器讀的，不是 RAG 文件。 */
const DEFAULT_JSON_DIR = "course-catalog";

type Options = {
  semester: string;
  departmentCode: string;
  departmentName: string;
  output?: string;
  /** 結構化課程目錄的輸出位置（供伺服器的規劃器使用，不是給 RAG 讀的）。 */
  jsonOutput?: string;
  /** 跳過逐課抓學分；重跑版型檢查時可用，但產出的目錄會沒有學分。 */
  skipCredits: boolean;
  markdownOnly: boolean;
  delayMs: number;
  dryRun: boolean;
  debug: boolean;
};

type Course = {
  serial: number;
  courseCode: string;
  classCode: string;
  departmentAndGrade: string;
  grade: number;
  name: string;
  englishName: string;
  labels: string[];
  category: string;
  scheduleAndClassroom: string[];
  /**
   * 學分與授課時數。
   *
   * 公開訪客查詢頁沒有學分欄位，只有官方課綱頁有，所以這兩個值是第二階段
   * 逐課抓回來的。抓不到就維持 null —— 不從課名、年級或其他課程推測，
   * 因為學分會直接影響「是否超過修課上限」這種硬限制。
   */
  credits: number | null;
  teachingHours: number | null;
  instructor: string;
  instructorUrl: string;
  details: string[];
  syllabusUrl: string;
  englishSyllabusUrl: string;
};

function usage(): string {
  return [
    "用法：pnpm import:yzu-courses -- [選項]",
    "",
    "選項：",
    `  --semester ${DEFAULT_SEMESTER}       學期，格式為民國年-學期`,
    `  --department-code ${DEFAULT_DEPARTMENT_CODE}  課程系統中的系所代碼`,
    `  --department-name 名稱    RAG 文件顯示的完整系所名稱`,
    "  --output 路徑             RAG 文件輸出位置，僅允許 knowledge/ 內的 .md",
    `  --json 路徑               結構化目錄輸出位置，預設 ${DEFAULT_JSON_DIR}/<學期>.json`,
    "  --skip-credits            不逐課抓學分（少 N 次請求，但目錄會缺學分）",
    "  --markdown-only           只更新 RAG Markdown，適合補充共同課程",
    "  --delay-ms 800            每次 HTTP 請求間隔，至少 500ms",
    "  --dry-run                 只抓取、解析與驗證，不寫入檔案",
    "  --debug                   額外顯示前 3 筆解析結果",
    "  --help                    顯示說明",
  ].join("\n");
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    semester: DEFAULT_SEMESTER,
    departmentCode: DEFAULT_DEPARTMENT_CODE,
    departmentName: "",
    skipCredits: false,
    markdownOnly: false,
    delayMs: 800,
    dryRun: false,
    debug: false,
  };

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    // pnpm 10 會把用來分隔 script 與參數的 `--` 一併轉交給子 script。
    if (argument === "--") continue;
    if (argument === "--help") {
      console.log(usage());
      process.exit(0);
    }
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--debug") {
      options.debug = true;
      continue;
    }
    if (argument === "--skip-credits") {
      options.skipCredits = true;
      continue;
    }
    if (argument === "--markdown-only") {
      options.markdownOnly = true;
      continue;
    }

    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`缺少 ${argument} 的值\n\n${usage()}`);
    }
    index++;

    switch (argument) {
      case "--semester":
        options.semester = value;
        break;
      case "--department-code":
        options.departmentCode = value;
        break;
      case "--department-name":
        options.departmentName = value;
        break;
      case "--output":
        options.output = value;
        break;
      case "--json":
        options.jsonOutput = value;
        break;
      case "--delay-ms":
        options.delayMs = Number(value);
        break;
      default:
        throw new Error(`不支援的選項：${argument}\n\n${usage()}`);
    }
  }

  if (!/^\d{2,3}-[1-6]$/.test(options.semester)) {
    throw new Error(`學期格式錯誤：${options.semester}，預期例如 115-2`);
  }
  if (!/^[A-Za-z0-9]+$/.test(options.departmentCode)) {
    throw new Error(`系所代碼格式錯誤：${options.departmentCode}`);
  }
  if (!options.departmentName && options.departmentCode === DEFAULT_DEPARTMENT_CODE) {
    options.departmentName = DEFAULT_DEPARTMENT_NAME;
  }
  if (!Number.isFinite(options.delayMs) || options.delayMs < 500) {
    throw new Error("--delay-ms 必須是至少 500 的數字，避免對校方網站造成過量請求");
  }

  return options;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

class PublicCourseSession {
  private readonly cookies = new Map<string, string>();
  private lastRequestAt = 0;

  constructor(private readonly delayMs: number) {}

  async get(url: string): Promise<string> {
    return this.request(url, { method: "GET" });
  }

  /**
   * 取官方課綱頁。
   *
   * 不能沿用課程查詢頁的版型檢查字串 —— 課綱頁沒有那串字，
   * 用錯的檢查會讓每一次抓取都誤判成「版型已變更」。
   */
  async getSyllabus(url: string, courseCode: string): Promise<string> {
    const html = await this.request(url, { method: "GET" }, SYLLABUS_INFO_ID);
    if (!html.includes(courseCode)) {
      throw new Error(`課綱頁沒有出現 ${courseCode}，不採用這一頁的數字`);
    }
    return html;
  }

  async post(url: string, form: Record<string, string>): Promise<string> {
    return this.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: new URL(url).origin,
        Referer: url,
      },
      body: new URLSearchParams(form).toString(),
    });
  }

  private async request(
    url: string,
    init: RequestInit,
    marker: string = COURSE_QUERY_MARKER,
  ): Promise<string> {
    const remaining = this.lastRequestAt + this.delayMs - Date.now();
    if (remaining > 0) await sleep(remaining);

    const headers = new Headers(init.headers);
    headers.set("User-Agent", USER_AGENT);
    headers.set("Accept", "text/html,application/xhtml+xml");
    headers.set("Accept-Language", "zh-TW,zh;q=0.9,en;q=0.5");
    if (this.cookies.size > 0) {
      headers.set(
        "Cookie",
        [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }

    const response = await fetch(url, {
      ...init,
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(60_000),
    });
    this.lastRequestAt = Date.now();

    for (const setCookie of response.headers.getSetCookie()) {
      const pair = setCookie.split(";", 1)[0];
      const separator = pair?.indexOf("=") ?? -1;
      if (pair && separator > 0) {
        this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
    }

    if (!response.ok) {
      throw new Error(`課程網站回應 ${response.status} ${response.statusText}`);
    }
    const html = await response.text();
    if (!html.includes(marker)) {
      throw new Error(`回應不是預期的元智大學頁面（缺少 ${marker}），停止處理`);
    }
    return html;
  }
}

function formFields($: CheerioAPI): Record<string, string> {
  const fields: Record<string, string> = {};
  $("form#form1 input[type=hidden][name]").each((_index, element) => {
    const name = $(element).attr("name");
    if (name) fields[name] = $(element).attr("value") ?? "";
  });
  return fields;
}

function postbackForm(
  $: CheerioAPI,
  values: {
    semesterValue: string;
    departmentCode: string;
    degree: string;
    eventTarget?: string;
    submit?: boolean;
  },
): Record<string, string> {
  const fields = formFields($);
  return {
    ...fields,
    __EVENTTARGET: values.eventTarget ?? "",
    __EVENTARGUMENT: "",
    __LASTFOCUS: "",
    Q: "RadioButton1",
    DDL_YM: values.semesterValue,
    DDL_Dept: values.departmentCode,
    DDL_Degree: values.degree,
    ...(values.submit ? { Button1: "確定" } : {}),
  };
}

function normalizeText(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function cleanInstructor(value: string): string {
  return normalizeText(value)
    .replace(/\(\s*\)/g, "")
    .replace(/(\([^()]+\))(?:\1)+/g, "$1")
    .trim();
}

function cellLines(html: string | null): string[] {
  const $fragment = load(`<div id="cell">${html ?? ""}</div>`);
  $fragment("#cell br").replaceWith("\n");
  return $fragment("#cell")
    .text()
    .split(/\r?\n/)
    .map(normalizeText)
    .filter(Boolean);
}

function absoluteUrl(href: string | undefined): string {
  if (!href) return "";
  return new URL(href, SOURCE_URL).href;
}

function parseCourses(html: string): { courses: Course[]; sourceSha256: string } {
  const $ = load(html);
  const table = $("#Table1");
  if (table.length !== 1) {
    throw new Error("查詢結果缺少 #Table1，網站版型可能已變更");
  }

  const rows = table.find("tr").toArray();
  const courses: Course[] = [];
  const coursePattern = /\b([A-Z]{2,6}\d{3})\s+([A-Z0-9]+)\b/i;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]!;
    const cells = $(row).children("td");
    if (cells.length < 7) continue;

    const codeAndClass = normalizeText(cells.eq(1).text());
    const courseMatch = codeAndClass.match(coursePattern);
    if (!courseMatch) continue;

    const nameCell = cells.eq(3);
    const nameLines = cellLines(nameCell.html());
    const nameLink = nameCell.find('a[href*="Cos_Plan.aspx"]').first();
    const englishLink = nameCell.find('a[href*="Cos_Plan_En.aspx"]').first();
    const name = normalizeText(nameLink.text()) || nameLines[0] || "未命名課程";
    const firstLineWithoutLabels = normalizeText((nameLines[0] ?? "").replace(name, "").replace("(Syllabus)", ""));
    const englishName = nameLines[1] ?? firstLineWithoutLabels;
    const labels = nameLines.slice(2);
    const departmentAndGrade = normalizeText(cells.eq(2).text());
    const grade = Number(departmentAndGrade.match(/([1-4])\s*年級/)?.[1] ?? 0);
    const instructorCell = cells.eq(6);
    const detailLines: string[] = [];

    let followingIndex = rowIndex + 1;
    while (followingIndex < rows.length) {
      const followingCells = $(rows[followingIndex]!).children("td");
      const nextCourse = normalizeText(followingCells.eq(1).text()).match(coursePattern);
      if (followingCells.length >= 7 && nextCourse) break;

      const text = normalizeText($(rows[followingIndex]!).text());
      if (text && text !== "選課訊息：" && !detailLines.includes(text)) detailLines.push(text);
      followingIndex++;
    }
    rowIndex = followingIndex - 1;

    courses.push({
      serial: Number(normalizeText(cells.eq(0).text())) || courses.length + 1,
      courseCode: courseMatch[1]!.toUpperCase(),
      classCode: courseMatch[2]!.toUpperCase(),
      departmentAndGrade,
      grade,
      name,
      englishName,
      labels,
      category: normalizeText(cells.eq(4).text()),
      scheduleAndClassroom: cellLines(cells.eq(5).html()),
      // 查詢頁沒有這兩個欄位，由 fillCredits() 從官方課綱頁補。
      credits: null,
      teachingHours: null,
      instructor: cleanInstructor(instructorCell.text()),
      instructorUrl: absoluteUrl(instructorCell.find("a[href]").first().attr("href")),
      details: detailLines,
      syllabusUrl: absoluteUrl(nameLink.attr("href")),
      englishSyllabusUrl: absoluteUrl(englishLink.attr("href")),
    });
  }

  if (courses.length === 0) {
    const summary = normalizeText(table.text()).slice(0, 200);
    throw new Error(`查詢結果沒有可解析的課程，請確認公開查詢結果：${summary || "空白表格"}`);
  }

  const keys = new Set<string>();
  for (const course of courses) {
    const key = `${course.courseCode}-${course.classCode}`;
    if (keys.has(key)) throw new Error(`查詢結果出現重複課程班別：${key}`);
    keys.add(key);
  }

  return {
    courses,
    sourceSha256: createHash("sha256").update(table.html() ?? "").digest("hex"),
  };
}

/**
 * 從官方課綱頁取學分與授課時數。
 *
 * 不用固定欄位位置，而是先在標題列找到「學分」那一欄的索引 —— 欄位順序
 * 將來若調整，這裡會抓不到而回 null，而不是默默抓回隔壁欄的數字。
 */
function parseSyllabusCredits(
  html: string,
  courseCode: string,
): { credits: number; teachingHours: number | null } | null {
  const $ = load(html);
  const table = $(`#${SYLLABUS_INFO_ID} table`).first();
  const rows = table.find("tr").toArray();
  if (rows.length < 2) return null;

  const headerCells = $(rows[0]!)
    .children("td")
    .toArray()
    .map((cell) => normalizeText($(cell).text()));
  const creditIndex = headerCells.indexOf("學分");
  const codeIndex = headerCells.indexOf("課號");
  if (creditIndex < 0 || codeIndex < 0) return null;

  const dataCells = $(rows[1]!).children("td").toArray();
  const actualCode = normalizeText($(dataCells[codeIndex]).text()).toUpperCase();
  // 課號不符就不採用：要麼網站回了別的課，要麼版型變了。
  if (actualCode !== courseCode.toUpperCase()) return null;

  const creditText = normalizeText($(dataCells[creditIndex]).text());
  if (!creditText) return null;
  const credits = Number(creditText);
  if (!Number.isFinite(credits) || credits < 0 || credits > 30) return null;

  // 授課時數藏在同一格的 title 屬性裡，例如 title="授課時數:3"。
  // 舊版型用過「實際鐘點」，兩種都接受。
  const hours = Number(
    ($(dataCells[creditIndex]).attr("title") ?? "").match(
      /(?:授課時數|實際鐘點)\s*[:：]\s*([\d.]+)/,
    )?.[1] ?? Number.NaN,
  );

  return {
    credits,
    teachingHours: Number.isFinite(hours) ? hours : null,
  };
}

/**
 * 逐一課號抓學分並寫回 courses。
 *
 * 以「不重複課號」而不是「班別」為單位，所以 50 個班別只會發出課號數量的
 * 請求；同課號不同班別共用同一個學分。請求間隔沿用 --delay-ms。
 *
 * 單一課號失敗不中斷整批 —— 其他課程的資料仍然有用，缺的那一門維持 null
 * 並在摘要裡列出來，由人判斷要不要人工補。
 */
async function fillCredits(
  session: PublicCourseSession,
  courses: Course[],
): Promise<{ total: number; filled: number; failed: string[] }> {
  const byCode = new Map<string, Course[]>();
  for (const course of courses) {
    const list = byCode.get(course.courseCode);
    if (list) list.push(course);
    else byCode.set(course.courseCode, [course]);
  }

  const failed: string[] = [];
  let filled = 0;

  for (const [courseCode, group] of byCode) {
    // 用網站自己給的課綱連結，不自行組 URL。
    const url = group.find((course) => course.syllabusUrl)?.syllabusUrl;
    if (!url) {
      failed.push(courseCode);
      continue;
    }

    try {
      const html = await session.getSyllabus(url, courseCode);
      const parsed = parseSyllabusCredits(html, courseCode);
      if (!parsed) {
        failed.push(courseCode);
        continue;
      }
      for (const course of group) {
        course.credits = parsed.credits;
        course.teachingHours = parsed.teachingHours;
      }
      filled += 1;
    } catch (error) {
      failed.push(courseCode);
      console.warn(
        `  ${courseCode} 課綱頁抓取失敗：${error instanceof Error ? error.message : error}`,
      );
    }
  }

  return { total: byCode.size, filled, failed };
}

/**
 * 結構化課程目錄。
 *
 * 刻意保留網站的原始時間代碼而不在這裡轉換成星期與節次：這個檔案是公開頁面
 * 的鏡像，轉換屬於解讀，由伺服器端那支有測試的解析器負責（§18.5 的對照表
 * 尚未經官方確認）。
 */
function renderCatalogJson(
  options: Options,
  courses: Course[],
  sourceSha256: string,
  fetchedAt: Date,
): string {
  const payload = {
    semester: options.semester,
    departmentCode: options.departmentCode,
    departmentName: options.departmentName,
    source: SOURCE_URL,
    creditSource:
      "各課程官方中文課綱頁（portalfun.yzu.edu.tw/cosSelect/Cos_Plan.aspx）",
    fetchedAt: taipeiDate(fetchedAt),
    sourceSha256,
    generatedBy: "scripts/src/import-yzu-courses.ts",
    reviewStatus: "直接取自元智大學公開訪客課程查詢與官方課綱頁；尚未經系辦人工覆核",
    notes: [
      "scheduleCodes 是網站原始代碼，未轉換成星期與節次。",
      "credits 為 null 代表課綱頁未提供或抓取失敗，不得以其他課程推測。",
      "訪客查詢不提供名額與選課人數，本檔案沒有這些欄位。",
      "先修、擋修與限修規則不在公開查詢頁，本檔案沒有這些欄位。",
    ],
    offerings: courses.map((course) => ({
      courseCode: course.courseCode,
      classCode: course.classCode,
      courseName: course.name,
      englishName: course.englishName,
      departmentAndGrade: course.departmentAndGrade,
      grade: course.grade,
      category: course.category,
      credits: course.credits,
      teachingHours: course.teachingHours,
      scheduleCodes: course.scheduleAndClassroom,
      instructor: course.instructor,
      labels: course.labels,
      details: course.details,
      syllabusUrl: course.syllabusUrl,
    })),
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

function taipeiDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function markdownText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").trim();
}

function markdownLink(label: string, url: string): string {
  return url ? `[${markdownText(label)}](${url})` : markdownText(label);
}

function renderMarkdown(
  options: Options,
  courses: Course[],
  sourceSha256: string,
  fetchedAt: Date,
): string {
  const [year, semesterPart] = options.semester.split("-");
  const departmentSuffix = options.departmentCode === DEFAULT_DEPARTMENT_CODE ? "" : `-${options.departmentCode}`;
  const docId = `DEPT-OFFERING-${year}${semesterPart}${departmentSuffix}`;
  const title = `${options.departmentName} ${year} 學年度第 ${semesterPart} 學期實際開課課程`;
  const uniqueCourseCount = new Set(courses.map((course) => course.courseCode)).size;
  const lines: string[] = [
    "---",
    `id: ${docId}`,
    `title: ${title}`,
    `source: ${SOURCE_URL}`,
    `effectiveYear: "${options.semester}"`,
    `semester: ${options.semester}`,
    "documentType: 當期開課清單",
    `departmentCode: "${options.departmentCode}"`,
    `fetchedAt: "${taipeiDate(fetchedAt)}"`,
    `sourceSha256: "${sourceSha256}"`,
    "generatedBy: scripts/src/import-yzu-courses.ts",
    "reviewStatus: 直接取自元智大學公開訪客課程查詢；尚未經系辦人工覆核",
    "---",
    "",
    "## 本清單的性質與限制",
    "",
    `本文件由程式於 ${taipeiDate(fetchedAt)} 從[元智大學全校課程查詢](${SOURCE_URL})公開訪客頁擷取，查詢條件為 ${options.semester}、系所代碼 ${options.departmentCode}、全部年級。共取得 ${courses.length} 個開課班別、${uniqueCourseCount} 個不重複課號。`,
    "",
    "本清單只代表該學期公開查詢頁當下顯示的開課資料，不等於畢業科目表，也不能單獨判斷個人畢業資格。課程異動、停開、時間與教室仍應以校方最新公告及個人 Portal 為準。",
    "",
    "訪客查詢不提供選課人數與人數上限；本文件沒有擷取、推測或補造名額資訊。學分與授課時數取自各課程的官方中文課綱頁，課綱內文沒有擷取；抓不到的課程標示為「未取得」，不以課名、年級或其他課程推測。",
    "",
    "各課程的「選別」是開課單位在課程查詢頁上的分類，不等於畢業學分的歸類。判斷某門課算哪一類畢業學分，請以該入學年度的共同必修科目表與系所科目表為準。" +
      (options.departmentCode === "901"
        ? "例如「經典選讀」（FC003）在本清單的選別顯示為「通識教育課程」，但依共同必修科目表它計入共同必修學分，不計入通識教育的 10 學分（見 GE-COMMON-115 第六條）。"
        : ""),
    "",
    "這是自動產生檔案；更新資料請重新執行 `pnpm import:yzu-courses -- --semester " +
      options.semester +
      (departmentSuffix ? ` --department-code ${options.departmentCode} --department-name "${options.departmentName}"` : "") +
      (options.markdownOnly ? " --markdown-only" : "") +
      "`，不要手動修改課程列。",
    "",
    "## 各年級課程摘要",
    "",
    `適用學期：${options.semester}。下表只列這個學期的公開開課資料。`,
    "",
    "| 開課年級 | 班別數 | 不重複課號數 | 課程 |",
    "| --- | ---: | ---: | --- |",
  ];

  for (const grade of [1, 2, 3, 4, 0]) {
    const gradeCourses = courses.filter((course) => course.grade === grade);
    if (gradeCourses.length === 0) continue;
    const unique = new Map<string, string>();
    for (const course of gradeCourses) unique.set(course.courseCode, course.name);
    const courseNames = [...unique.entries()]
      .map(([code, name]) => `${code} ${name}`)
      .join("、");
    lines.push(
      `| ${grade === 0 ? "未標示" : `${grade} 年級`} | ${gradeCourses.length} | ${unique.size} | ${markdownText(courseNames)} |`,
    );
  }

  const sortedCourses = [...courses].sort(
    (left, right) =>
      left.grade - right.grade ||
      left.courseCode.localeCompare(right.courseCode) ||
      left.classCode.localeCompare(right.classCode),
  );

  let currentGrade = -1;
  for (const course of sortedCourses) {
    if (course.grade !== currentGrade) {
      currentGrade = course.grade;
      lines.push("", `## ${currentGrade === 0 ? "未標示年級" : `${currentGrade} 年級`}課程`, "");
    }

    lines.push(
      `### ${options.semester}｜${course.courseCode} ${course.classCode} ${course.name}`,
      "",
    );
    lines.push(`- 適用學期：${options.semester}`);
    lines.push(`- 開課系級：${markdownText(course.departmentAndGrade)}`);
    if (course.englishName) lines.push(`- 英文名稱：${markdownText(course.englishName)}`);
    if (course.category) lines.push(`- 選別：${markdownText(course.category)}`);
    lines.push(
      course.credits === null
        ? "- 學分：未取得（官方課綱頁未提供或抓取失敗，請向系辦確認）"
        : `- 學分：${course.credits}${
            course.teachingHours !== null && course.teachingHours !== course.credits
              ? `（授課時數 ${course.teachingHours}）`
              : ""
          }`,
    );
    if (course.labels.length > 0) {
      lines.push(`- 課程標註：${markdownText(course.labels.join("；"))}`);
    }
    if (course.scheduleAndClassroom.length > 0) {
      lines.push(
        `- 時間／教室（網站原始代碼）：${markdownText(course.scheduleAndClassroom.join("、"))}`,
      );
    }
    if (course.instructor) {
      lines.push(
        `- 授課教師：${markdownLink(course.instructor, course.instructorUrl)}`,
      );
    }
    for (const detail of course.details) {
      lines.push(`- 公開查詢補充資訊：${markdownText(detail)}`);
    }
    const syllabusLinks = [
      course.syllabusUrl ? markdownLink("中文課綱", course.syllabusUrl) : "",
      course.englishSyllabusUrl ? markdownLink("英文課綱", course.englishSyllabusUrl) : "",
    ].filter(Boolean);
    if (syllabusLinks.length > 0) lines.push(`- 課程大綱：${syllabusLinks.join("、")}`);
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const [year, semesterPart] = options.semester.split("-");
  const departmentSuffix = options.departmentCode === DEFAULT_DEPARTMENT_CODE ? "" : `-${options.departmentCode}`;
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const knowledgeRoot = resolve(repoRoot, "knowledge");
  const output = resolve(
    repoRoot,
    options.output ?? `knowledge/course-offering-${year}-${semesterPart}${departmentSuffix}.md`,
  );
  if (!output.startsWith(`${knowledgeRoot}${sep}`) || !output.endsWith(".md")) {
    throw new Error("輸出路徑必須是專案 knowledge/ 內的 .md 檔案");
  }

  const catalogRoot = resolve(repoRoot, DEFAULT_JSON_DIR);
  const jsonOutput = resolve(
    repoRoot,
    options.jsonOutput ?? `${DEFAULT_JSON_DIR}/${year}-${semesterPart}${departmentSuffix}.json`,
  );
  if (
    !jsonOutput.startsWith(`${catalogRoot}${sep}`) ||
    !jsonOutput.endsWith(".json")
  ) {
    throw new Error(`結構化目錄的輸出路徑必須是專案 ${DEFAULT_JSON_DIR}/ 內的 .json 檔案`);
  }

  console.log(`查詢 ${options.semester} / ${options.departmentName}（${options.departmentCode}）`);
  const session = new PublicCourseSession(options.delayMs);
  const landingHtml = await session.get(SOURCE_URL);
  const $landing = load(landingHtml);
  const semesterValue = $landing("#DDL_YM option")
    .toArray()
    .find((option) => {
      const value = $landing(option).attr("value") ?? "";
      return value
        .split(",")
        .map((part) => part.trim())
        .join("-") === options.semester;
    });
  if (!semesterValue) {
    throw new Error(`公開查詢頁找不到 ${options.semester} 學期`);
  }
  const exactSemesterValue = $landing(semesterValue).attr("value")!;

  const departmentOption = $landing(
    `#DDL_Dept option[value="${options.departmentCode}"]`,
  ).first();
  if (departmentOption.length === 0) {
    throw new Error(`公開查詢頁找不到系所代碼 ${options.departmentCode}`);
  }
  const departmentLabel = normalizeText(departmentOption.text());
  options.departmentName ||= `元智大學${departmentLabel}`;
  console.log(`網站選項：${departmentLabel}`);

  // Web Forms 的系所選單有 AutoPostBack。先模擬系所切換取得新 VIEWSTATE，
  // 再送出「全部年級」查詢；合併成單次 POST 會讓年級被重設成一年級。
  const departmentHtml = await session.post(
    SOURCE_URL,
    postbackForm($landing, {
      semesterValue: exactSemesterValue,
      departmentCode: options.departmentCode,
      degree: "1",
      eventTarget: "DDL_Dept",
    }),
  );
  const $department = load(departmentHtml);
  const resultHtml = await session.post(
    SOURCE_URL,
    postbackForm($department, {
      semesterValue: exactSemesterValue,
      departmentCode: options.departmentCode,
      degree: "0",
      submit: true,
    }),
  );

  const $result = load(resultHtml);
  const selectedSemester = ($result("#DDL_YM option:selected").attr("value") ?? "")
    .split(",")
    .map((part) => part.trim())
    .join("-");
  const selectedDepartment = $result("#DDL_Dept option:selected").attr("value") ?? "";
  const selectedDegree = $result("#DDL_Degree option:selected").attr("value") ?? "";
  if (
    selectedSemester !== options.semester ||
    selectedDepartment !== options.departmentCode ||
    selectedDegree !== "0"
  ) {
    throw new Error(
      `網站回傳的條件不符：semester=${selectedSemester}, department=${selectedDepartment}, degree=${selectedDegree}`,
    );
  }

  const { courses, sourceSha256 } = parseCourses(resultHtml);
  const uniqueCourses = new Set(courses.map((course) => course.courseCode));
  console.log(`解析完成：${courses.length} 個班別、${uniqueCourses.size} 個不重複課號`);
  for (const grade of [1, 2, 3, 4, 0]) {
    const count = courses.filter((course) => course.grade === grade).length;
    if (count > 0) console.log(`  ${grade === 0 ? "未標示年級" : `${grade} 年級`}：${count} 個班別`);
  }

  if (options.skipCredits) {
    console.log("已跳過學分抓取（--skip-credits）：目錄裡的學分會是 null，規劃器一律視為未知");
  } else {
    console.log(`逐課抓學分：${uniqueCourses.size} 個課號，每次間隔 ${options.delayMs}ms`);
    const stats = await fillCredits(session, courses);
    console.log(`  取得 ${stats.filled}/${stats.total} 個課號的學分`);
    if (stats.failed.length > 0) {
      console.log(`  未取得：${stats.failed.join("、")}`);
    }
    if (stats.filled === 0) {
      console.log("  一個都沒取得 —— 課綱頁版型可能已變更，請人工確認後再使用這份目錄");
    }
  }

  const fetchedAt = new Date();
  const markdown = renderMarkdown(options, courses, sourceSha256, fetchedAt);
  const catalogJson = renderCatalogJson(options, courses, sourceSha256, fetchedAt);

  if (options.debug) {
    console.log(JSON.stringify(courses.slice(0, 3), null, 2));
  }
  if (options.dryRun) {
    console.log("dry-run：驗證完成，未寫入檔案");
    return;
  }

  await writeFile(output, markdown, "utf8");
  console.log(`已寫入 ${output}`);

  if (!options.markdownOnly) {
    await mkdir(dirname(jsonOutput), { recursive: true });
    await writeFile(jsonOutput, catalogJson, "utf8");
    console.log(`已寫入 ${jsonOutput}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
