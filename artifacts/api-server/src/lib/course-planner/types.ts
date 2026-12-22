/**
 * 選課規劃器的型別（11_18Agent.md §6.3、§9、§11）。
 *
 * 與 §11 建議形狀的三處刻意不同，理由都是同一個 ——
 * 「永遠是 null 的欄位會被讀成已確認沒有」（§19.2 已經用同樣理由拿掉
 * course_meetings 的 classroom）：
 *
 *   1. PlannedCourse 不含 classroom。公開查詢頁的時間欄只有代碼沒有教室。
 *   2. meetings 另帶 rawCode，並新增 scheduleKnown —— 衝堂判斷用的是原始代碼，
 *      不是解讀後的星期節次（見 course-catalog/time-code.ts）。
 *   3. warnings 的 code 收斂成封閉的字串聯集，不是自由字串。前端要依 code
 *      決定能不能按「確認方案」，自由字串會讓那個判斷悄悄失效。
 */
import type { PlanWarningCode } from "./warnings";

// ---------------------------------------------------------------------------
// 規劃偏好（§6.3、§8）
// ---------------------------------------------------------------------------

/**
 * §8 選填的「發展方向」。
 *
 * 前三個不是泛稱的興趣領域，是**乙組三個特色學程的正式名稱**
 * （graduation-114.md 第三條：電信工程學程、智慧資訊學程、高頻技術學程，
 * 畢業前至少完成一項）。改成學程而不是「軟體／AI／IC」那種分類有兩個理由：
 *
 *   1. 學程是畢業條件，興趣分類不是。
 *   2. 一門課屬於哪個學程**寫在公開查詢的選課訊息裡**，比對得到答案；
 *      興趣分類只能猜課名，而猜錯沒有人會發現。
 *
 * graduate-school 不是學程，是另一種目標（研究所考科），只能比對課名。
 * undecided 不是缺值，是學生明確表示還沒決定。
 */
export type CareerGoal =
  | "telecom"
  | "smart-info"
  | "high-frequency"
  | "graduate-school"
  | "undecided";

export const CAREER_GOALS: readonly CareerGoal[] = [
  "telecom",
  "smart-info",
  "high-frequency",
  "graduate-school",
  "undecided",
];

/**
 * 前三個的字串就是**學程的正式名稱**，candidates.ts 直接拿它去比對選課訊息。
 * 改這裡等於改比對條件，不只是改畫面上的字。
 */
export const CAREER_GOAL_LABELS: Record<CareerGoal, string> = {
  telecom: "電信工程學程",
  "smart-info": "智慧資訊學程",
  "high-frequency": "高頻技術學程",
  "graduate-school": "研究所準備",
  undecided: "尚未決定",
};

export type WorkloadPreference = "light" | "balanced" | "heavy";

export const WORKLOAD_LABELS: Record<WorkloadPreference, string> = {
  light: "輕量",
  balanced: "一般",
  heavy: "較重",
};

/**
 * §6.3 的 planning_preferences。
 *
 * currentGrade 是**學生宣告**的年級，不是由入學年度推算的
 * （DEPT-COURSE 第二條明寫不能只用入學年度推算，見 rules.ts 的 suggestGrade）。
 */
export type PlanningPreferences = {
  workspaceId: string;
  targetSemester: string;
  currentGrade: number;
  /** 希望的總學分。null＝只給負荷偏好，由規劃器依上下限取一個值。 */
  desiredCredits: number | null;
  workloadPreference: WorkloadPreference;
  careerGoals: CareerGoal[];
  /** 整天不排課的星期，1＝一 … 7＝日。 */
  unavailableWeekdays: number[];
  /** 不可上課的個別時段，存**原始時間代碼**，與衝堂判斷同一套比對。 */
  unavailableSlots: string[];
  preferredCourseCodes: string[];
  avoidedCourseCodes: string[];
  /** 學生自己補的說明。不參與任何計算，只顯示並交給模型解讀語意。 */
  notes: string | null;
  updatedAt: string;
};

/** PUT 偏好的輸入。workspaceId 與 updatedAt 由伺服器決定。 */
export type PlanningPreferencesInput = Omit<
  PlanningPreferences,
  "workspaceId" | "updatedAt"
>;

// ---------------------------------------------------------------------------
// 候選課程（§9.2）
// ---------------------------------------------------------------------------

/**
 * 一門候選課被選上的理由標籤。
 *
 * 封閉集合而不是自由字串：這些標籤會變成學生看到的「為什麼推薦」，
 * 也是 Plan A／Plan B 排序的輸入，兩邊都需要能被測試鎖住。
 */
export type RequirementTag =
  /** 報表「必修未修」列點名的必修。 */
  | "UNTAKEN_REQUIRED"
  /** 報表第二頁「審查未通過原因」點名的課。 */
  | "AUDIT_FINDING"
  /** 修過但未通過，需要重修。 */
  | "RETAKE_FAILED"
  /** 曾經停修。 */
  | "RETAKE_WITHDRAWN"
  /** 系必修。 */
  | "DEPT_REQUIRED"
  /** 必選修（例如電機專題）。 */
  | "REQUIRED_ELECTIVE"
  /** 補某個類別的學分差額。 */
  | "CATEGORY_GAP"
  /** 選課訊息把這門課列為學生所選學程的**學程必修**。 */
  | "PROGRAM_REQUIRED"
  /** 符合學生宣告的發展方向（學程選修，或研究所考科）。 */
  | "CAREER_MATCH"
  /** 掛了學程標籤。 */
  | "PROGRAM_LABEL"
  /** 學生自己指定必選。 */
  | "STUDENT_PREFERRED"
  /** 開課系級與學生宣告的年級相同。 */
  | "GRADE_MATCH";

export const REQUIREMENT_TAG_LABELS: Record<RequirementTag, string> = {
  UNTAKEN_REQUIRED: "必修未修",
  AUDIT_FINDING: "審查未通過點名",
  RETAKE_FAILED: "需重修（曾未通過）",
  RETAKE_WITHDRAWN: "曾停修",
  DEPT_REQUIRED: "系必修",
  REQUIRED_ELECTIVE: "必選修",
  CATEGORY_GAP: "補類別學分",
  PROGRAM_REQUIRED: "學程必修",
  CAREER_MATCH: "符合發展方向",
  PROGRAM_LABEL: "學程課程",
  STUDENT_PREFERRED: "你指定的課",
  GRADE_MATCH: "本年級開課",
};

export type CandidateCourse = {
  offeringId: string;
  courseCode: string;
  classCode: string;
  courseName: string;
  /** null＝官方課綱頁沒給。不得推測，也不得當成 0。 */
  credits: number | null;
  category: string;
  instructor: string;
  /** 開課系級解析出的年級。 */
  grade: number;
  /** 原始時間代碼，未經解讀。 */
  scheduleCodes: string[];
  /** 解讀後的星期節次，僅供顯示。 */
  meetings: PlannedMeeting[];
  /** 完全沒有時間代碼（例如畢業專題）→ 不參與衝堂判斷。 */
  scheduleUnknown: boolean;
  /** 有無法解讀的代碼 → 時間不可當作已知。 */
  unparsedScheduleCodes: string[];
  labels: string[];
  syllabusUrl: string;
  requirementTags: RequirementTag[];
  /** §9.4 的軟性分數。只影響排序，不影響硬限制。 */
  score: number;
  /** 分數的組成，逐項附理由；學生點課程時顯示的就是這個。 */
  scoreReasons: string[];
  /**
   * 不能自動排進方案的理由。非空表示它只會出現在候選清單裡，
   * 由學生自己決定要不要加 —— 加進去會帶著對應的警告。
   */
  blockedReasons: PlanWarningCode[];
};

// ---------------------------------------------------------------------------
// CoursePlan（§11）
// ---------------------------------------------------------------------------

export type PlanStrategy =
  | "graduation-first"
  | "career-balanced"
  | "lighter-load";

export const PLAN_STRATEGY_LABELS: Record<PlanStrategy, string> = {
  "graduation-first": "優先補足畢業條件",
  "career-balanced": "兼顧發展方向",
  "lighter-load": "較低負荷",
};

export type PlannedMeeting = {
  /** 1＝星期一 … 7＝星期日。依時間代碼推導，不宣稱鐘點時間。 */
  weekday: number;
  period: number;
  /** 網站原始代碼。衝堂判斷用的是這個，不是上面兩個欄位。 */
  rawCode: string;
};

export type PlannedCourse = {
  offeringId: string;
  courseCode: string;
  classCode: string;
  courseName: string;
  /** 由後端從目錄覆寫，不接受輸入值（§11 安全規則）。 */
  credits: number | null;
  category: string;
  instructor: string;
  grade: number;
  scheduleCodes: string[];
  meetings: PlannedMeeting[];
  scheduleUnknown: boolean;
  requirementTags: RequirementTag[];
  /** 給學生看的推薦理由，由標籤與分數組成，不是模型生成的句子。 */
  reason: string;
  /** 這一門自己的警告代碼。 */
  warnings: PlanWarningCode[];
  /** 學生鎖定後，重新規劃不得把它換掉。 */
  locked: boolean;
  syllabusUrl: string;
};

export type PlanWarning = {
  code: PlanWarningCode;
  severity: "info" | "warning" | "blocking";
  message: string;
  courseCodes: string[];
};

export type PlanSource = {
  id: string;
  title: string;
  effectiveYear: string;
  url: string | null;
};

export type CoursePlan = {
  planId: string;
  workspaceId: string;
  version: number;
  targetSemester: string;
  label: string;
  strategy: PlanStrategy;
  /**
   * 方案總學分。
   *
   * 任何一門課的 credits 是 null 時這個數字就不可信，所以那種情況
   * 一律是 blocking 警告（見 warnings.ts 的 CREDITS_UNKNOWN）：
   * 無法驗證的上限等於沒有上限。
   */
  totalCredits: number;
  courses: PlannedCourse[];
  /** 這份方案的安排依據，隨方案保存與重新驗證。 */
  explanation?: string[];
  warnings: PlanWarning[];
  /** 無法由現有資料判定的項目。空陣列不代表全部都確認過。 */
  missingData: string[];
  sources: PlanSource[];
  validation: {
    passed: boolean;
    checkedAt: string;
    /** 目錄版本＋上下限來源學期，讓一份舊方案能被看出是用什麼規則算的。 */
    rulesVersion: string;
  };
  createdAt: string;
};

/** §6.7 的 course_plans.status。 */
export type PlanStatus = "DRAFT" | "CONFIRMED" | "SUPERSEDED";
