/**
 * 把報表欄位正規化成 CourseRecord（§5-6、§5-7）。
 *
 * 設計原則：**不確定就回 null 或 unknown，絕不猜測。**
 *
 * 理由是這些值會流進學分加總。把無法辨識的選別欄預設成「選修」
 * 會讓總額看起來合理，但分類是錯的 —— 而學生會拿這個數字去決定要不要選課。
 * 回 unknown 會讓那一列帶著警告出現在預覽表格裡，由學生自己補，這才是對的。
 */
import type { CourseStatus, CourseType, Semester } from "./types";

/** 大學部及格標準。研究所為 70，本功能只服務學士班。 */
export const PASSING_GRADE = 60;

/**
 * 學年度。
 *
 * 報表的「學年」欄是獨立的三碼民國年。仍接受「1141」連寫是為了
 * 容忍說明欄裡的重修標記（例如「1141 重修 (63)」）共用這個函式。
 *
 * 合理範圍抓 90～130，超出就當無法辨識 —— 寧可讓學生自己填，
 * 也不要把頁碼或學分數誤認成學年度。
 */
export function normalizeAcademicYear(raw: string): string | null {
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length === 0) return null;

  const candidate = digits.length === 4 ? digits.slice(0, 3) : digits;
  if (candidate.length !== 3) return null;

  const value = Number(candidate);
  if (value < 90 || value > 130) return null;
  return candidate;
}

/**
 * 學期。
 *
 * 報表實際出現過 1、2、3、5。3 是暑修；5 出現在校際課程上，
 * 含意不明，所以回 other 並由呼叫端留下警告，不臆測成暑修。
 */
export function normalizeSemester(raw: string): Semester | null {
  const text = raw.trim();
  if (/暑/.test(text) || /summer/i.test(text)) return "summer";
  if (/^(1|上|上學期)$/.test(text)) return "1";
  if (/^(2|下|下學期)$/.test(text)) return "2";
  if (/^3$/.test(text)) return "summer";

  // 其他純數字學期碼（報表出現過 5）：保留為 other
  if (/^\d$/.test(text)) return "other";

  const digits = text.replace(/[^0-9]/g, "");
  if (digits.length === 4) {
    const last = digits.slice(3);
    if (last === "1") return "1";
    if (last === "2") return "2";
    if (last === "3") return "summer";
    return "other";
  }
  return null;
}

/**
 * 課號。
 *
 * 只收斂大小寫與空白，不改變內容 —— 課號是比對先修條件與科目表的鍵，
 * 自行「修正」會比缺漏更危險。
 */
export function normalizeCourseCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9]{3,12}$/.test(code)) return null;
  return code;
}

/** 課名。壓掉連續空白，保留原文（含 (*E)、(*D) 這類授課語言標記）。 */
export function normalizeCourseName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim();
  return name.length === 0 ? null : name;
}

/**
 * 學分。
 *
 * 允許 0（體育與服務學習是 0 學分必修），上限抓 10 作為明顯異常的界線。
 */
export function normalizeCredits(raw: string): number | null {
  const match = raw.match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const value = Number(match[0]);
  if (!Number.isFinite(value) || value < 0 || value > 10) return null;
  return value;
}

/**
 * 選別欄 → CourseType。
 *
 * 判定順序是刻意的：「共同必修」「院必修」都含「必」字，
 * 若先判「必」就會全部落到同一類，各類別學分就再也分不開。
 * 所以從最具體的字串往最寬鬆的排。
 */
export function normalizeCourseType(raw: string): CourseType {
  const text = raw.replace(/\s+/g, "");
  if (text.length === 0) return "unknown";

  if (/^通識/.test(text)) return "generalEducation";
  if (/^院必/.test(text)) return "collegeRequired";
  if (/^(共同必修|共必)/.test(text)) return "commonRequired";
  if (/^系必/.test(text)) return "departmentRequired";
  // 必選修要在「選」之前判，否則會被當成普通選修
  if (/^必選/.test(text)) return "requiredElective";
  if (/^校際/.test(text)) return "interSchool";
  if (/^選/.test(text)) return "elective";
  return "unknown";
}

/**
 * 「必修未修」列的判別。
 *
 * 報表用它表示「這門必修還沒修過」：沒有學年學期，分數欄是 #。
 * 這種列不是修課紀錄，必須在進 records 之前分流掉，
 * 否則會因為缺學年度而被當成解析失敗，白白丟掉「還缺哪些必修」的資訊。
 */
export function isUntakenRequirementRow(score: string, remark: string): boolean {
  return score.trim() === "#" || /必修未修/.test(remark);
}

export type StatusInterpretation = {
  grade: number | null;
  status: CourseStatus;
  /** 無法判定或需要提醒時的說明，會成為該列的警告 */
  note: string | null;
};

/**
 * 得分欄＋分數欄＋說明欄 → 修課狀態與數值成績。
 *
 * 為什麼需要三個欄位一起看：「得分」欄只有通過／未過兩個值，
 * 當期正在修的課在報表上是「未過」＋說明「未送成績」＋分數「*」。
 * 只看得分欄就會把本學期所有課都報成未通過。
 *
 * 判定順序（前者優先）：
 *   停修 → withdrawn（不留成績）
 *   未送成績或分數 * → inProgress
 *   得分 通過 → passed
 *   得分 未過 → failed
 */
export function interpretStatus(
  passFail: string,
  score: string,
  remark: string,
): StatusInterpretation {
  const pf = passFail.replace(/\s+/g, "");
  const sc = score.trim();
  const rm = remark.replace(/\s+/g, "");

  const numericGrade = (): number | null => {
    if (!/^\d+(?:\.\d+)?$/.test(sc)) return null;
    const value = Number(sc);
    if (value < 0 || value > 100) return null;
    return value;
  };

  // 停修：分數欄雖然印 0，那不是成績
  if (/停修|撤選/.test(rm)) {
    return { grade: null, status: "withdrawn", note: null };
  }

  // 當期未結算
  if (sc === "*" || /未送成績/.test(rm)) {
    return { grade: null, status: "inProgress", note: null };
  }

  if (/抵免|抵修|採認|免修/.test(rm)) {
    return {
      grade: numericGrade(),
      status: "passed",
      note: "抵免或採認課程，是否列入畢業學分須系辦確認",
    };
  }

  if (/^通過$/.test(pf)) {
    return { grade: numericGrade(), status: "passed", note: null };
  }

  if (/^未過$/.test(pf)) {
    const note = /重修/.test(rm)
      ? `說明欄記載「${remark.trim()}」，後續重修紀錄請一併確認`
      : null;
    return { grade: numericGrade(), status: "failed", note };
  }

  return {
    grade: numericGrade(),
    status: "inProgress",
    note: `得分欄「${passFail.trim()}」無法辨識，已視為尚未結算，請自行確認`,
  };
}

/**
 * 去識別化（§5-7、§12）。
 *
 * 在解析階段就把身分欄位抹掉，讓後面每一層都拿不到 ——
 * 比在輸出前過濾安全，因為中途的日誌與錯誤訊息也看不到。
 *
 * 報表的身分資料集中在頁首：學號與姓名在標題列，沒有欄位標籤。
 * 所以解析器的做法是**整列不取**（見 pdf-parser.ts 的 HEADER_BAND），
 * 這個函式是第二道防線，用於任何仍需輸出原始文字的地方。
 *
 * 注意這不是萬無一失的遮蔽。真正的防線是不保存原始 PDF、
 * 不把 PDF 原文送進 LLM（§2）。
 */
export function stripIdentifiers(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[已移除]")
    .replace(/(學號|學生證號|Student\s*ID|ID\s*No\.?)\s*[:：]?\s*\S+/gi, "$1：[已移除]")
    .replace(/(姓\s*名|學生姓名|Name)\s*[:：]?\s*\S+/gi, "$1：[已移除]")
    .replace(/(身分證|身份證|統一編號)\s*[:：]?\s*\S+/g, "$1：[已移除]")
    .replace(/\b[A-Z][12]\d{8}\b/g, "[已移除]")
    // 報表頁首的 7 碼學號，前後無標籤
    .replace(/\b\d{7}\b/g, "[已移除]");
}
