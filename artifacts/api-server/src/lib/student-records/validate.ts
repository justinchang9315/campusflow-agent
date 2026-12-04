/**
 * 欄位驗證與解析信心分數（§5-8、§5-9）。
 *
 * 核心規則：**驗證不過的列不進資料，但也不被丟掉。**
 *
 * 丟掉會讓學生以為那門課系統沒看到；靜默補值會讓學分加總錯得無聲無息。
 * 所以每一列只有兩個去處 —— 通過驗證成為 CourseRecord，或帶著明確原因
 * 進 rowWarnings 與 unparsedRows，由學生在預覽表格裡自己處理（§7）。
 */
import {
  normalizeAcademicYear,
  normalizeCourseCode,
  normalizeCourseName,
  normalizeCourseType,
  normalizeCredits,
  normalizeSemester,
  type StatusInterpretation,
} from "./normalize";
import type { CourseRecord, RowWarning } from "./types";

/**
 * 解析器重建出的一列。
 *
 * status 已經由 interpretStatus() 算好才傳進來，因為修課狀態要同時看
 * 得分、分數、說明三個欄位，那是解析器才有的完整上下文。
 */
export type RawRow = {
  academicYear: string;
  semester: string;
  courseCode: string;
  courseName: string;
  courseType: string;
  credits: string;
  department: string;
  remark: string;
  status: StatusInterpretation;
};

export type RowValidation = {
  record: CourseRecord | null;
  warnings: RowWarning[];
};

/**
 * 驗證單列。
 *
 * 五個必要欄位（學年度、學期、課號、課名、學分）任一無法辨識就退回 null ——
 * 缺了其中任何一個，這列都無法參與學分計算，也無法讓學生辨認是哪門課。
 *
 * 選別不在必要欄位內：它可以是 unknown 並由學生在預覽頁補上。
 */
export function validateRow(row: number, raw: RawRow): RowValidation {
  const warnings: RowWarning[] = [];
  const reject = (field: string, message: string): RowValidation => {
    warnings.push({ row, field, message });
    return { record: null, warnings };
  };

  const academicYear = normalizeAcademicYear(raw.academicYear);
  if (!academicYear) {
    return reject("academicYear", `學年度「${raw.academicYear.trim()}」無法辨識`);
  }

  const semester = normalizeSemester(raw.semester);
  if (!semester) {
    return reject("semester", `學期「${raw.semester.trim()}」無法辨識`);
  }
  if (semester === "other") {
    warnings.push({
      row,
      field: "semester",
      message: `學期代碼「${raw.semester.trim()}」非上下學期或暑修，修課時序判斷請自行確認`,
    });
  }

  const courseCode = normalizeCourseCode(raw.courseCode);
  if (!courseCode) {
    return reject("courseCode", `課號「${raw.courseCode.trim()}」不符格式`);
  }

  const courseName = normalizeCourseName(raw.courseName);
  if (!courseName) {
    return reject("courseName", "課程名稱為空");
  }

  const credits = normalizeCredits(raw.credits);
  if (credits === null) {
    return reject("credits", `學分「${raw.credits.trim()}」無法辨識或超出合理範圍`);
  }

  const courseType = normalizeCourseType(raw.courseType);
  if (courseType === "unknown") {
    warnings.push({
      row,
      field: "courseType",
      message: `選別「${raw.courseType.trim()}」無法辨識，不計入任何類別，請自行補選`,
    });
  }

  if (raw.status.note) {
    warnings.push({ row, field: "status", message: raw.status.note });
  }

  const department = raw.department.trim();

  return {
    record: {
      academicYear,
      semester,
      courseCode,
      courseName,
      courseType,
      credits,
      grade: raw.status.grade,
      status: raw.status.status,
      department: department.length === 0 || department === "--" ? null : department,
      remark: raw.remark.trim().length === 0 ? null : raw.remark.trim(),
    },
    warnings,
  };
}

export type ConfidenceInput = {
  /** 通過驗證的列數 */
  acceptedRows: number;
  /** 完全沒有警告的列數 */
  cleanRows: number;
  /** 無法重建成課程列的原始列數 */
  unparsedRows: number;
};

/**
 * 解析信心分數。
 *
 * 定義刻意保守：分母是**偵測到的所有列**，分子只算完全乾淨的列。
 * 有警告的列即使成功解析也不計入分子 —— 那些列需要學生看過，
 * 把它們算成「有信心」會讓信心分數失去意義。
 *
 * 回 0 的情況：一列都沒偵測到。那通常表示版型不符，不是「解析完美」。
 */
export function scoreConfidence(input: ConfidenceInput): number {
  const total = input.acceptedRows + input.unparsedRows;
  if (total === 0) return 0;
  return Math.round((input.cleanRows / total) * 100) / 100;
}
