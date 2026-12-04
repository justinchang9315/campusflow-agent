/**
 * 「畢業資格審查個人詳細報表」PDF 解析器（§5）。
 *
 * 版型來源：Crystal Reports 產生的 A3 橫式兩頁報表。欄位座標固定，
 * 所以解析方式是**宣告式欄位表＋表頭驗證**：
 *
 *   COURSE_COLUMNS 定義每個欄位的 x 範圍，
 *   verifyHeader() 檢查表頭標籤是否真的落在預期的欄位裡。
 *
 * 這個組合是為了滿足 §2「只接受同版型 PDF」。表頭對不上就整份拒絕，
 * 而不是硬解出一堆錯位的資料 —— 錯位的學分表比解析失敗危險得多。
 * 以後版型改版，只要改 COURSE_COLUMNS 那張表，不用動解析邏輯。
 *
 * 隱私處理（§5-7、§12）：
 *   頁首 y >= PII_Y_MIN 的整列只取系組名稱，學號與姓名**從不進入回傳值**。
 *   不是輸出前過濾，而是從不收下 —— 中途的日誌與錯誤訊息也就看不到。
 */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { logger } from "../logger";
import {
  interpretStatus,
  isUntakenRequirementRow,
  normalizeAcademicYear,
  normalizeCourseCode,
  normalizeCourseName,
  normalizeCourseType,
  normalizeCredits,
  normalizeSemester,
} from "./normalize";
import { scoreConfidence, validateRow, type RawRow } from "./validate";
import type {
  AuditFinding,
  ParseResult,
  RowWarning,
  StudentAcademicProfile,
  UntakenRequirement,
} from "./types";

/** §2 的上限。超過就拒絕，不嘗試解析。 */
export const PDF_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxPages: 10,
  /** 解析時間上限，避免惡意構造的 PDF 佔住執行緒 */
  timeoutMs: 20_000,
};

/** 頁首含學號姓名的區域。這條線以上只取系組名稱。 */
const PII_Y_MIN = 1140;

/** 同一列的 y 容差（pt）。報表列距約 11pt，2.5 足夠分離相鄰列。 */
const ROW_TOLERANCE = 2.5;

type Cell = { x: number; text: string };
type Row = { y: number; cells: Cell[] };

/** 課程表格的欄位 x 範圍。數值取自實際報表，見檔頭說明。 */
const COURSE_COLUMNS = {
  department: [10, 45],
  courseCode: [45, 85],
  volume: [85, 99],
  academicYear: [99, 124],
  semester: [124, 146],
  courseName: [146, 362],
  courseType: [362, 403],
  passFail: [403, 438],
  credits: [438, 468],
  cumulative: [468, 498],
  score: [498, 527],
  remark: [527, 841],
} as const;

/** 第二頁「審查未通過原因說明」的欄位。右側 560 以後是免責聲明，不取。 */
const AUDIT_COLUMNS = {
  department: [10, 45],
  category: [45, 120],
  description: [120, 560],
} as const;

/**
 * 表頭標籤應該落在哪個欄位。
 *
 * 只檢查不會被拆開的標籤：「課名」與「說明」在報表裡被拆成
 * 「課」「名」「說」「明」兩個文字項，拿它們驗證會偽陰性。
 */
const HEADER_EXPECTATIONS: Array<[string, keyof typeof COURSE_COLUMNS]> = [
  ["系所", "department"],
  ["課號", "courseCode"],
  ["學年", "academicYear"],
  ["選別", "courseType"],
  ["得分", "passFail"],
  ["學分", "credits"],
  ["累計", "cumulative"],
  ["分數", "score"],
];

export class PdfRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfRejectedError";
  }
}

/**
 * 把同一欄的文字項合併。
 *
 * Crystal Reports 會把中文字串切成多個文字項，所以直接相接。
 * 只有兩側都是英數時才補空白 —— 否則「其餘」「部份」會被接成
 * 「其餘 部份」，而 "Python" "實務" 之類又需要分隔。
 */
function joinCells(cells: Cell[]): string {
  let out = "";
  for (const cell of cells) {
    if (
      out.length > 0 &&
      /[A-Za-z0-9]$/.test(out) &&
      /^[A-Za-z0-9]/.test(cell.text)
    ) {
      out += " ";
    }
    out += cell.text;
  }
  return out.trim();
}

/**
 * 累計欄的數值。
 *
 * 不能沿用 normalizeCredits() —— 它的上限是 10（單科學分的合理界線），
 * 會把累計到 97 的值整個擋掉，對帳就永遠不符。
 */
function parseCumulative(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}(?:\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 400) return null;
  return value;
}

function pick(row: Row, range: readonly [number, number]): string {
  return joinCells(row.cells.filter((cell) => cell.x >= range[0] && cell.x < range[1]));
}

/**
 * pdfjs 的文字項。
 *
 * getTextContent() 回傳的是 TextItem 與 TextMarkedContent 的聯集，
 * 後者沒有 str 與 transform。這裡在執行期逐項檢查後收斂成需要的形狀，
 * 而不是用型別斷言硬轉 —— 標記項混進來會變成座標 undefined 的空列。
 */
type TextLike = { str: string; transform: number[] };

function toTextItems(items: unknown[]): TextLike[] {
  const out: TextLike[] = [];
  for (const item of items) {
    const candidate = item as Partial<TextLike>;
    if (
      typeof candidate.str === "string" &&
      Array.isArray(candidate.transform) &&
      typeof candidate.transform[4] === "number" &&
      typeof candidate.transform[5] === "number"
    ) {
      out.push({ str: candidate.str, transform: candidate.transform });
    }
  }
  return out;
}

function groupRows(items: TextLike[]): Row[] {
  const rows: Row[] = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const x = item.transform[4]!;
    const y = item.transform[5]!;

    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= ROW_TOLERANCE);
    if (!row) {
      row = { y, cells: [] };
      rows.push(row);
    }
    row.cells.push({ x, text: item.str });
  }

  for (const row of rows) row.cells.sort((a, b) => a.x - b.x);
  // 由上而下，與報表閱讀順序一致
  return rows.sort((a, b) => b.y - a.y);
}

function isColumnHeaderRow(row: Row): boolean {
  const text = joinCells(row.cells);
  return text.includes("系所") && text.includes("課號") && text.includes("選別");
}

/**
 * 第二頁審查表格的表頭（系所｜類別｜說明）。
 *
 * 它與課程表格的表頭不同欄位組合，isColumnHeaderRow() 抓不到，
 * 不另外排除就會變成第一筆「審查未通過原因」。
 */
function isAuditHeaderRow(row: Row): boolean {
  const text = joinCells(row.cells);
  return text.includes("類別") && text.includes("說明") && !text.includes("課號");
}

/**
 * 驗證表頭標籤是否落在預期欄位。
 *
 * 這是 §2「只接受同版型」的實際執行點。任何一個標籤錯位就整份拒絕。
 */
function verifyHeader(row: Row): string[] {
  const problems: string[] = [];
  for (const [label, field] of HEADER_EXPECTATIONS) {
    const range = COURSE_COLUMNS[field];
    const found = row.cells.some(
      (cell) => cell.text.includes(label) && cell.x >= range[0] && cell.x < range[1],
    );
    if (!found) {
      const actual = row.cells.find((cell) => cell.text.includes(label));
      problems.push(
        actual
          ? `表頭「${label}」出現在 x=${actual.x.toFixed(0)}，不在預期範圍 ${range[0]}–${range[1]}`
          : `表頭缺少「${label}」`,
      );
    }
  }
  return problems;
}

/** 頁首的系組名稱。學號與姓名同列，但只取符合系所樣式的那一項。 */
function extractProgram(rows: Row[]): string | null {
  for (const row of rows) {
    if (row.y < PII_Y_MIN) continue;
    for (const cell of row.cells) {
      if (/學系|學士班|學程/.test(cell.text)) {
        return cell.text.replace(/\s+/g, " ").trim();
      }
    }
  }
  return null;
}

/** 修業年度：頁首左側、x < 100 的三碼民國年。 */
function extractEntryYear(rows: Row[]): string | null {
  for (const row of rows) {
    if (row.y < 1100) continue;
    for (const cell of row.cells) {
      if (cell.x >= 100) continue;
      const year = normalizeAcademicYear(cell.text);
      if (year && /^\d{3}$/.test(cell.text.trim())) return year;
    }
  }
  return null;
}

/** 註：最低畢業學分。 */
function extractTotalRequired(rows: Row[]): number | null {
  for (const row of rows) {
    const text = joinCells(row.cells);
    if (!text.includes("最低畢業學分")) continue;
    for (const cell of row.cells) {
      if (cell.x < 90 || cell.x > 140) continue;
      const value = Number(cell.text.trim());
      if (Number.isInteger(value) && value > 0 && value < 400) return value;
    }
  }
  return null;
}

/** 審查未通過原因的一列：`EEB126(1)1學分/程式語言實驗（一）` */
function parseAuditDescription(description: string): {
  courseCode: string | null;
  credits: number | null;
  courseName: string | null;
} {
  const match = description.match(
    /^([A-Z]{2,4}\d{3,4})\s*(?:\(\d+\))?\s*(\d+(?:\.\d+)?)\s*學分\s*\/\s*(.+)$/,
  );
  if (!match) return { courseCode: null, credits: null, courseName: null };
  return {
    courseCode: normalizeCourseCode(match[1]!),
    credits: normalizeCredits(match[2]!),
    courseName: normalizeCourseName(match[3]!),
  };
}

export async function parseStudentRecordPdf(buffer: Uint8Array): Promise<ParseResult> {
  // --- §5-1、§5-2：檔頭與大小 -----------------------------------------
  if (buffer.length === 0) throw new PdfRejectedError("檔案是空的。");
  if (buffer.length > PDF_LIMITS.maxBytes) {
    throw new PdfRejectedError(
      `檔案 ${(buffer.length / 1024 / 1024).toFixed(1)} MB 超過上限 ${PDF_LIMITS.maxBytes / 1024 / 1024} MB。`,
    );
  }

  const header = new TextDecoder("latin1").decode(buffer.subarray(0, 5));
  if (header !== "%PDF-") {
    throw new PdfRejectedError("這不是 PDF 檔案（檔頭不是 %PDF-）。");
  }

  // 保留 loading task：pdfjs v6 的資源釋放掛在 task 上，不是 document 上
  const loadingTask = getDocument({
    data: buffer,
    useWorkerFetch: false,
    // 文字擷取不需要字型檔，關掉可省時間也少一個外部依賴
    disableFontFace: true,
  });

  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    // 載入失敗也要釋放，否則壞檔案會在伺服器上累積未回收的 pdfjs 實例
    await loadingTask.destroy().catch(() => {});
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) {
      throw new PdfRejectedError("這份 PDF 有密碼保護，請移除密碼後再上傳。");
    }
    throw new PdfRejectedError(`PDF 無法開啟：${message}`);
  }

  /**
   * 拒絕並釋放資源。
   *
   * 載入之後的每個拒絕點都要走這裡 —— 直接 throw 會留下未釋放的
   * pdfjs 文件與它對上傳 buffer 的引用，在伺服器上就是慢性洩漏。
   */
  const reject = async (message: string): Promise<never> => {
    await loadingTask.destroy();
    throw new PdfRejectedError(message);
  };

  if (doc.numPages > PDF_LIMITS.maxPages) {
    return reject(`共 ${doc.numPages} 頁，超過上限 ${PDF_LIMITS.maxPages} 頁。`);
  }

  const warnings: string[] = [];
  const rowWarnings: RowWarning[] = [];
  const unparsedRows: Array<{ row: number; text: string }> = [];
  const records: StudentAcademicProfile["records"] = [];
  const untakenRequirements: UntakenRequirement[] = [];
  const auditFindings: AuditFinding[] = [];

  let program: string | null = null;
  let entryYear: string | null = null;
  let officialTotalRequired: number | null = null;
  let officialEarnedCredits: number | null = null;
  let headerVerified = false;
  let cleanRows = 0;
  let rowIndex = 0;

  for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();

    // --- §5-3：沒有文字層就是掃描檔 -----------------------------------
    const textItems = toTextItems(content.items);
    if (textItems.length === 0) {
      return reject(
        `第 ${pageNo} 頁沒有文字層，可能是掃描或截圖。第一版不支援 OCR。`,
      );
    }

    const rows = groupRows(textItems);

    program ??= extractProgram(rows);
    entryYear ??= extractEntryYear(rows);
    officialTotalRequired ??= extractTotalRequired(rows);

    let auditMode = false;

    for (const row of rows) {
      // 頁首：只取系組，學號姓名從不收下
      if (row.y >= PII_Y_MIN) continue;

      const rowText = joinCells(row.cells);
      if (rowText.length === 0) continue;

      if (rowText.includes("審查未通過原因說明")) {
        auditMode = true;
        continue;
      }

      if (isColumnHeaderRow(row)) {
        if (!auditMode && !headerVerified) {
          const problems = verifyHeader(row);
          if (problems.length > 0) {
            return reject(
              [
                "PDF 版型與預期不符，為避免解析出錯位的學分資料，已拒絕這份檔案：",
                ...problems.map((item) => `· ${item}`),
              ].join("\n"),
            );
          }
          headerVerified = true;
        }
        continue;
      }

      // 說明與免責聲明列
      if (
        /本表僅供參考|書面審查結果|請洽系秘書|請自行檢核|最低畢業學分/.test(rowText) ||
        // 頁首的修業年度列：x=68 的「112」剛好符合課號格式，必須在課號判斷前排除
        /修業年度|畢審編號|列印日期|審查日/.test(rowText)
      ) {
        continue;
      }

      if (auditMode) {
        if (isAuditHeaderRow(row)) continue;
        const description = pick(row, AUDIT_COLUMNS.description);
        const category = pick(row, AUDIT_COLUMNS.category);
        if (!description || !category) continue;

        const parsed = parseAuditDescription(description);
        auditFindings.push({ category, ...parsed, description });
        continue;
      }

      // --- 課程列 -------------------------------------------------------
      const courseCodeRaw = pick(row, COURSE_COLUMNS.courseCode);
      if (!normalizeCourseCode(courseCodeRaw)) {
        // 課號欄不是課號 → 這列不是課程，也不是已知的說明列
        if (rowText.length > 4) unparsedRows.push({ row: ++rowIndex, text: rowText });
        continue;
      }

      rowIndex += 1;

      const scoreRaw = pick(row, COURSE_COLUMNS.score);
      const remarkRaw = pick(row, COURSE_COLUMNS.remark);
      const creditsRaw = pick(row, COURSE_COLUMNS.credits);
      const courseTypeRaw = pick(row, COURSE_COLUMNS.courseType);

      // 累計欄是報表自己的學分累計，拿來對帳
      const cumulative = parseCumulative(pick(row, COURSE_COLUMNS.cumulative));
      if (cumulative !== null) {
        officialEarnedCredits = Math.max(officialEarnedCredits ?? 0, cumulative);
      }

      // 「必修未修」列不是修課紀錄，但帶著「還缺哪些必修」的資訊
      if (isUntakenRequirementRow(scoreRaw, remarkRaw)) {
        const code = normalizeCourseCode(courseCodeRaw);
        const name = normalizeCourseName(pick(row, COURSE_COLUMNS.courseName));
        const credits = normalizeCredits(creditsRaw);
        if (code && name && credits !== null) {
          untakenRequirements.push({
            courseCode: code,
            courseName: name,
            courseType: normalizeCourseType(courseTypeRaw),
            credits,
          });
        } else {
          rowWarnings.push({
            row: rowIndex,
            field: "untakenRequirement",
            message: `必修未修列解析不完整：${rowText}`,
          });
        }
        continue;
      }

      const status = interpretStatus(
        pick(row, COURSE_COLUMNS.passFail),
        scoreRaw,
        remarkRaw,
      );

      const raw: RawRow = {
        academicYear: pick(row, COURSE_COLUMNS.academicYear),
        semester: pick(row, COURSE_COLUMNS.semester),
        courseCode: courseCodeRaw,
        courseName: pick(row, COURSE_COLUMNS.courseName),
        courseType: courseTypeRaw,
        credits: creditsRaw,
        department: pick(row, COURSE_COLUMNS.department),
        remark: remarkRaw,
        status,
      };

      const validation = validateRow(rowIndex, raw);
      rowWarnings.push(...validation.warnings);

      if (validation.record) {
        records.push(validation.record);
        if (validation.warnings.length === 0) cleanRows += 1;
      } else {
        unparsedRows.push({ row: rowIndex, text: rowText });
      }
    }

    page.cleanup();
  }

  if (!headerVerified) {
    return reject(
      "找不到課程表格的表頭列，無法確認版型。請確認上傳的是「畢業資格審查個人詳細報表」。",
    );
  }

  if (records.length === 0) {
    return reject("表頭正確但沒有解析出任何修課紀錄，請確認檔案內容。");
  }

  if (!entryYear) {
    warnings.push("報表的修業年度無法辨識，請在預覽頁自行選擇入學年度。");
  }

  if (officialTotalRequired !== null && officialTotalRequired !== 128) {
    warnings.push(
      `報表記載的最低畢業學分是 ${officialTotalRequired}，與知識庫的 128 不同，差額計算請以報表為準。`,
    );
  }

  if (unparsedRows.length > 0) {
    warnings.push(`有 ${unparsedRows.length} 列無法辨識，已列出原文供確認。`);
  }

  // --- §5-10：釋放原始 PDF -------------------------------------------
  // destroy() 會清掉 pdfjs 內部對這塊 buffer 的引用。buffer 本身由
  // 呼叫端（路由層）持有，必須在回應後讓它離開作用域；Node 無法強制
  // 立即釋放記憶體，這裡只能確保沒有殘留引用。
  await loadingTask.destroy();

  logger.info(
    {
      records: records.length,
      untaken: untakenRequirements.length,
      auditFindings: auditFindings.length,
      unparsed: unparsedRows.length,
    },
    // 刻意只記數量。§12 禁止日誌記錄 PDF 原文、完整成績或結構化學生資料。
    "Student record PDF parsed",
  );

  return {
    profile: {
      program,
      entryYear,
      records,
      untakenRequirements,
      auditFindings,
      officialEarnedCredits,
      officialTotalRequired,
      confirmedAt: null,
      warnings,
    },
    warnings,
    rowWarnings,
    unparsedRows,
    confidence: scoreConfidence({
      acceptedRows: records.length,
      cleanRows,
      unparsedRows: unparsedRows.length,
    }),
  };
}
