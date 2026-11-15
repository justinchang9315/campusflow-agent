import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { load, type CheerioAPI } from "cheerio";

const SOURCE_URL = "https://portalfun.yzu.edu.tw/cosSelect/index.aspx?D=G";
const DEFAULT_SEMESTER = "115-2";
const DEFAULT_DEPARTMENT_CODE = "312";
const DEFAULT_DEPARTMENT_NAME = "元智大學電機工程學系乙組";
const USER_AGENT =
  "CampusFlowCourseCatalog/1.0 (public academic course importer; educational use)";

type Options = {
  semester: string;
  departmentCode: string;
  departmentName: string;
  output?: string;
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
    "  --output 路徑             輸出位置，僅允許 knowledge/ 內的 .md",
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
    departmentName: DEFAULT_DEPARTMENT_NAME,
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

  private async request(url: string, init: RequestInit): Promise<string> {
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
    if (!html.includes("元智大學課程查詢系統")) {
      throw new Error("回應不是預期的元智大學課程查詢頁，停止處理");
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
      instructor: cleanInstructor(instructorCell.text()),
      instructorUrl: absoluteUrl(instructorCell.find("a[href]").first().attr("href")),
      details: detailLines,
      syllabusUrl: absoluteUrl(nameLink.attr("href")),
      englishSyllabusUrl: absoluteUrl(englishLink.attr("href")),
    });
  }

  if (courses.length === 0) {
    throw new Error("查詢結果沒有可解析的課程，網站版型可能已變更或該學期尚無資料");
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
  const docId = `DEPT-OFFERING-${year}${semesterPart}`;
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
    "訪客查詢不提供選課人數與人數上限；本文件沒有擷取、推測或補造名額資訊。課程大綱只保留官方連結，未在本次匯入中繼續爬取其內文。",
    "",
    "這是自動產生檔案；更新資料請重新執行 `pnpm import:yzu-courses -- --semester " +
      options.semester +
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
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const knowledgeRoot = resolve(repoRoot, "knowledge");
  const output = resolve(
    repoRoot,
    options.output ?? `knowledge/course-offering-${year}-${semesterPart}.md`,
  );
  if (!output.startsWith(`${knowledgeRoot}${sep}`) || !output.endsWith(".md")) {
    throw new Error("輸出路徑必須是專案 knowledge/ 內的 .md 檔案");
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
  console.log(`網站選項：${normalizeText(departmentOption.text())}`);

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
  const markdown = renderMarkdown(options, courses, sourceSha256, new Date());
  const uniqueCourses = new Set(courses.map((course) => course.courseCode));
  console.log(`解析完成：${courses.length} 個班別、${uniqueCourses.size} 個不重複課號`);
  for (const grade of [1, 2, 3, 4, 0]) {
    const count = courses.filter((course) => course.grade === grade).length;
    if (count > 0) console.log(`  ${grade === 0 ? "未標示年級" : `${grade} 年級`}：${count} 個班別`);
  }

  if (options.debug) {
    console.log(JSON.stringify(courses.slice(0, 3), null, 2));
  }
  if (options.dryRun) {
    console.log("dry-run：驗證完成，未寫入檔案");
    return;
  }

  await writeFile(output, markdown, "utf8");
  console.log(`已寫入 ${output}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
