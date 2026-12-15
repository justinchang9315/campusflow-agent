/**
 * 選課硬規則的結構化轉錄（11_18Agent.md §9.3 的「學分上下限」那一條）。
 *
 * ⚠️ 唯一來源是 knowledge/course-selection-114.md 第二條（文件 id：DEPT-COURSE）。
 * 這裡是那份文件的轉錄，不是獨立事實 —— 定位與 graduation-requirements.ts 相同：
 * RAG 回傳的是自然語言段落，程式無法拿它做加總與比較，所以需要一份機器可讀的鏡像。
 *
 * 那一條本身帶兩個限制，程式必須照著傳遞下去，不得擅自推廣：
 *
 *   1. 「本節依已收錄的 115-1 選課公告整理，不能自動套用到未收錄的其他學期。」
 *      → 上下限帶 sourceSemester。目標學期不是 115-1 時，方案必須附一條說明
 *        這個出處的警告，而不是沉默套用。
 *   2. 「年級應依學生當期實際身分確認，不能只用入學年度推算。」
 *      → 年級一律由學生自己宣告（§8 的必填項）。本檔只提供一個填表用的
 *        建議值，而且回傳值明確標示它是建議。
 */

/** 轉錄的來源學期。上下限只在這個學期被官方公告確認過。 */
export const CREDIT_LIMIT_SOURCE_SEMESTER = "115-1";
export const CREDIT_LIMIT_SOURCE_DOCUMENT = "DEPT-COURSE";

export type CreditLimit = {
  /** 學則下限。低於此數需申請減修並經系主任同意。 */
  minCredits: number;
  /** 學則上限。 */
  maxCredits: number;
  /**
   * 超修可再加的學分。
   *
   * 條件是「前學期學業平均 80 分以上，或修習學分學程／輔系／雙主修並經核可」。
   * 成績單不含學業平均，本系統也看不到核可紀錄，所以**程式不得預設學生符合**；
   * 這個數字只用於向學生說明「符合資格時上限可以到多少」。
   */
  overloadExtraCredits: number;
  sourceSemester: string;
  sourceDocumentId: string;
};

const OVERLOAD_EXTRA_CREDITS = 6;

/**
 * 依年級取學分上下限。
 *
 * 大一至大三 16～25、大四 9～25（第二條）。
 * 年級大於 4（延修生）沿用大四那一組 —— 學則原文是「第四學年每學期不得少於
 * 九學分」，延修生的下限不會比大四更嚴格，取同一組是保守且不會誤擋的選擇。
 *
 * 年級不明（0 或非正整數）回 null。回 null 不是「沒有上下限」，
 * 而是「無法確定上下限」—— 呼叫端必須據此說明無法檢查，不得當作通過。
 */
export function findCreditLimit(grade: number): CreditLimit | null {
  if (!Number.isInteger(grade) || grade < 1) return null;

  const base = {
    overloadExtraCredits: OVERLOAD_EXTRA_CREDITS,
    sourceSemester: CREDIT_LIMIT_SOURCE_SEMESTER,
    sourceDocumentId: CREDIT_LIMIT_SOURCE_DOCUMENT,
  };

  return grade <= 3
    ? { minCredits: 16, maxCredits: 25, ...base }
    : { minCredits: 9, maxCredits: 25, ...base };
}

/**
 * 填表用的年級建議值。
 *
 * **只是建議。** 休學、延畢、轉系、提前畢業都會讓這個推算錯，而第二條明寫
 * 「不能只用入學年度推算」。所以回傳值一定要在 UI 上標示為可改的預設，
 * 規劃器讀的是學生宣告的那個值，不是這個。
 *
 * 推算方式：目標學期的學年 − 入學年度 + 1。
 * 例：114 入學、目標 115-2 → 115 − 114 + 1 = 2 年級。
 */
export function suggestGrade(
  entryYear: string | null,
  targetSemester: string,
): number | null {
  if (!entryYear) return null;
  const entry = Number(entryYear);
  const academicYear = Number(targetSemester.split("-")[0]);
  if (!Number.isInteger(entry) || !Number.isInteger(academicYear)) return null;

  const grade = academicYear - entry + 1;
  return grade >= 1 && grade <= 8 ? grade : null;
}

/**
 * 規劃器照不到的範圍。
 *
 * 這些不是「待辦」，是必須隨每一份方案送到學生眼前的事實。寫成常數而不是
 * 散在組裝程式裡，是為了讓「系統知道自己看不到什麼」這件事可以被測試。
 */
export const PLANNER_SCOPE_CAVEATS = [
  "結構化開課目錄目前只含電機工程學系的開課班別。通識、共同必修、院必修、" +
    "外語與體育課程不在目錄裡，所以方案不會排到那些課，也不能用來判斷那些類別還缺多少。",
  "公開查詢頁沒有名額資料，方案無法判斷課程是否已額滿；實際能不能選到仍以 Portal 為準。",
  "體育是必修 0 學分課程，同一學期不得同時修兩門；這類課不在目錄內，需自行確認。",
  "「學程必修／學程選修」的標記來自公開查詢的選課訊息，只說明這門課屬於哪個特色學程，" +
    "不代表學程已修畢。學程已取得幾學分、是否適用舊版學程或替代課程，成績單看不出來，依系辦認定。",
] as const;
