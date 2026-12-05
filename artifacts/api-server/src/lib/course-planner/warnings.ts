/**
 * 方案警告的封閉集合與嚴重度（11_18Agent.md §11 的 PlanWarning）。
 *
 * 為什麼嚴重度要集中在一個表裡：`validation.passed` 的定義是
 * 「沒有任何 blocking 警告」，而前端的「確認方案」按鈕看的就是 passed。
 * 如果嚴重度散在各個產生警告的地方，日後新增一個代碼而忘記歸類，
 * 結果會是一個有硬違規的方案悄悄變成可確認 —— 那是這個系統最不能出的錯。
 *
 * 分級原則：
 *
 *   blocking  違反學則或違反學生自己設的硬條件，或讓數字無法驗證。
 *             不得送出、不得確認。
 *   warning   真實存在的問題，但擋下來會讓學生無法規劃。必須顯示。
 *   info      必須隨方案傳達的事實與出處，不是問題。
 */

export type PlanWarningCode =
  // --- blocking ---
  /** 兩門課的原始時間代碼相同。 */
  | "SCHEDULE_CONFLICT"
  /** 超過學則學分上限。 */
  | "ABOVE_MAX_CREDITS"
  /** 這門課已經通過且不可重複採計。 */
  | "ALREADY_COMPLETED"
  /** 方案裡的 offeringId 在目錄中不存在。 */
  | "OFFERING_NOT_FOUND"
  /** 方案裡的課不屬於目標學期。 */
  | "SEMESTER_MISMATCH"
  /** 排到學生標明不可上課的時段。 */
  | "UNAVAILABLE_SLOT"
  /** 學生明確表示不想選。 */
  | "AVOIDED_COURSE"
  /** 官方課綱頁沒給學分，總學分無法驗證。 */
  | "CREDITS_UNKNOWN"
  /** 有正式先修規則而學生未滿足。 */
  | "PREREQUISITE_MISSING"
  /** 同一門課在方案裡出現兩個班別。 */
  | "DUPLICATE_COURSE"
  // --- warning ---
  /** 低於學則學分下限。 */
  | "BELOW_MIN_CREDITS"
  /** 完全沒有時間代碼，無法參與衝堂判斷。 */
  | "SCHEDULE_UNKNOWN"
  /** 有無法解讀的時間代碼。 */
  | "SCHEDULE_UNPARSED"
  /** 沒有正式先修／擋修／限修規則可查（§9.2）。 */
  | "RULES_UNAVAILABLE"
  /** 開課系級與學生宣告的年級不同。 */
  | "GRADE_MISMATCH"
  /** 解析結果與報表「累計」欄對不上，差額數字不可信。 */
  | "RECONCILIATION_MISMATCH"
  /** 目錄抓取日期過舊。 */
  | "CATALOG_STALE"
  /** 這門課學生本學期還在修，成績未定。 */
  | "IN_PROGRESS_COURSE"
  // --- info ---
  /** 學分上下限的來源學期與目標學期不同。 */
  | "CREDIT_LIMIT_SOURCE"
  /** 目錄只含本系開課等範圍限制。 */
  | "CATALOG_SCOPE"
  /** 需要人工確認的畢業條件。 */
  | "MANUAL_CONFIRMATION";

export type PlanWarningSeverity = "info" | "warning" | "blocking";

/**
 * 代碼 → 嚴重度。新增代碼時 TypeScript 會強迫在這裡歸類。
 *
 * 兩個刻意不是 blocking 的決定：
 *
 *   BELOW_MIN_CREDITS —— 低於學則下限是真的違規（第二條：未達下限時
 *     「特殊原因經系主任同意得減修，否則以勒令休學方式處理」），但目錄
 *     只含電機系開課，一個大四學生系上剩下的課很可能加起來就不到 9 學分。
 *     擋死會讓那個學生完全無法使用規劃器，而他真正需要的是看到
 *     「還差幾學分、要去通識或其他系補、或申請減修」。所以顯示不擋。
 *
 *   SCHEDULE_UNKNOWN —— EEB332 畢業專題沒有時間代碼，而它是畢業條件之一。
 *     擋死等於讓規劃器無法安排必修。它不參與衝堂判斷，這一點必須說清楚。
 */
export const WARNING_SEVERITY: Record<PlanWarningCode, PlanWarningSeverity> = {
  SCHEDULE_CONFLICT: "blocking",
  ABOVE_MAX_CREDITS: "blocking",
  ALREADY_COMPLETED: "blocking",
  OFFERING_NOT_FOUND: "blocking",
  SEMESTER_MISMATCH: "blocking",
  UNAVAILABLE_SLOT: "blocking",
  AVOIDED_COURSE: "blocking",
  CREDITS_UNKNOWN: "blocking",
  PREREQUISITE_MISSING: "blocking",
  DUPLICATE_COURSE: "blocking",

  BELOW_MIN_CREDITS: "warning",
  SCHEDULE_UNKNOWN: "warning",
  SCHEDULE_UNPARSED: "warning",
  RULES_UNAVAILABLE: "warning",
  GRADE_MISMATCH: "warning",
  RECONCILIATION_MISMATCH: "warning",
  CATALOG_STALE: "warning",
  IN_PROGRESS_COURSE: "warning",

  CREDIT_LIMIT_SOURCE: "info",
  CATALOG_SCOPE: "info",
  MANUAL_CONFIRMATION: "info",
};

export function severityOf(code: PlanWarningCode): PlanWarningSeverity {
  return WARNING_SEVERITY[code];
}

export function isBlocking(code: PlanWarningCode): boolean {
  return WARNING_SEVERITY[code] === "blocking";
}

/** 這些代碼出現時，整份方案不得被確認。 */
export const BLOCKING_CODES: readonly PlanWarningCode[] = (
  Object.keys(WARNING_SEVERITY) as PlanWarningCode[]
).filter(isBlocking);
