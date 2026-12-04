/**
 * 個人化選課的資料型別。
 *
 * 分層原則（見 個人化選課.md §4）：這裡的型別全都屬於「私人學生資料」，
 * 不進共用 kb_chunks、不建全站向量、不寫入對話紀錄或執行日誌。
 *
 * 型別的形狀是照實際版型訂的。來源是「畢業資格審查個人詳細報表」
 * （Crystal Reports 產生，A3 橫式兩頁）。它比一般成績單多兩樣東西：
 *
 *   1. 選別欄分到「共同必修／通識／院必修／系必／必選／選」，
 *      不是只有必修與選修 —— 所以各類別學分可以分開驗證。
 *   2. 第二頁有「審查未通過原因說明」，是學校審查引擎的權威結論。
 *
 * 因此本系統的計算引擎定位是**交叉驗證**，不是取代學校的審查結果。
 */

/**
 * 學期。
 *
 * 1＝上、2＝下、3＝暑修。實際報表還出現過 5（校際課程），
 * 所以保留 other 這個出口，並把原值留在警告裡 ——
 * 把看不懂的學期碼硬塞成暑修會讓修課時序判斷錯誤。
 */
export type Semester = "1" | "2" | "summer" | "other";

/**
 * 修課類型，對應報表「選別」欄的實際值。
 *
 * 與畢業規定（DEPT-GRAD 第二條必修細分）的對應：
 *   commonRequired     共同必修 17
 *   generalEducation   通識教育 10
 *   collegeRequired    院必修 4
 *   departmentRequired 電機專業基礎共同必修 11 ＋ 乙組必修 25 或 27
 *                      （選別只寫「系必」，這兩項無法分開，是唯一仍需人工確認的分類）
 *   requiredElective   必選修。EEB221 電機專題屬此類：一定要選課，
 *                      不一定要及格，停修不算，111 學年度起入學為畢業條件之一
 *   elective           選修
 *   interSchool        校際課程，採計方式須確認
 *   unknown            選別欄缺漏或無法對應，不計入任何類別
 */
export type CourseType =
  | "commonRequired"
  | "generalEducation"
  | "collegeRequired"
  | "departmentRequired"
  | "requiredElective"
  | "elective"
  | "interSchool"
  | "unknown";

/**
 * 修課狀態。
 *
 * 判定順序很重要，不能只看「得分」欄（它只有通過／未過兩個值）：
 *   說明含「停修」            → withdrawn
 *   說明含「未送成績」或分數 * → inProgress（當期還在修，不是未通過）
 *   得分＝通過                → passed
 *   得分＝未過                → failed
 *
 * 少了前兩條，當期正在修的課會被誤判成「未通過」。
 */
export type CourseStatus = "passed" | "failed" | "withdrawn" | "inProgress";

export type CourseRecord = {
  academicYear: string;
  semester: Semester;
  courseCode: string;
  courseName: string;
  courseType: CourseType;
  credits: number;
  /** 數值成績；停修、未送成績或必修未修時為 null */
  grade: number | null;
  status: CourseStatus;
  /** 報表「系所」欄：本系／外系／校際／--（當期） */
  department: string | null;
  /** 報表「說明」欄原文，含停修、重修、替代、通識領域等資訊 */
  remark: string | null;
};

/**
 * 「必修未修」列。
 *
 * 報表用這種列表示「這門必修還沒修過」：沒有學年與學期，分數欄是 #。
 * 它不是修課紀錄，所以不進 records —— 但它帶著真正有用的資訊
 * （還缺哪些必修），獨立保留。
 */
export type UntakenRequirement = {
  courseCode: string;
  courseName: string;
  courseType: CourseType;
  credits: number;
};

/**
 * 第二頁「審查未通過原因說明」的一筆。
 *
 * 這是學校審查引擎的結論，權威性高於本系統的計算。
 * courseCode 為 null 的是非課程條件，例如「通識跨域任一領域 2 學分」。
 */
export type AuditFinding = {
  /** 報表「類別」欄：系必修／共同必修／通識教育 */
  category: string;
  courseCode: string | null;
  courseName: string | null;
  credits: number | null;
  /** 說明欄原文 */
  description: string;
};

/** 單列的解析警告。row 用來讓學生在預覽表格裡找到對應的那一列。 */
export type RowWarning = {
  row: number;
  field: string;
  message: string;
};

export type StudentAcademicProfile = {
  program: string | null;
  /** 來自報表「修業年度」欄，不需要學生自行輸入 */
  entryYear: string | null;
  records: CourseRecord[];
  untakenRequirements: UntakenRequirement[];
  auditFindings: AuditFinding[];
  /** 報表最後一筆「累計」值，作為本系統學分加總的對帳基準 */
  officialEarnedCredits: number | null;
  /** 報表「註：最低畢業學分」 */
  officialTotalRequired: number | null;
  /** null 代表學生還沒確認；未確認的資料不得進入 LLM 提示詞（§7） */
  confirmedAt: string | null;
  warnings: string[];
};

/** 解析器的回傳。unparsedRows 保留無法辨識的原文，不自行補值（§5-9）。 */
export type ParseResult = {
  profile: StudentAcademicProfile;
  warnings: string[];
  rowWarnings: RowWarning[];
  /** 無法重建成課程列的原始文字，交給學生自行判斷 */
  unparsedRows: Array<{ row: number; text: string }>;
  /** 0–1。計算方式見 validate.ts 的 scoreConfidence() */
  confidence: number;
};

/** 依分類加總的學分。鍵與 CourseType 一致。 */
export type CreditBreakdown = Record<CourseType, number>;

/**
 * 計算引擎的輸出。
 *
 * 這整個物件都由程式算出，LLM 不得改寫其中任何數字（§10）。
 */
export type CreditSummary = {
  entryYear: string | null;
  /** 所有修課紀錄的學分總和，含未通過與停修 */
  attemptedCredits: number;
  /** 實際取得的學分；重複修課只計一次 */
  earnedCredits: number;
  /** 依分類的已取得學分 */
  earned: CreditBreakdown;
  /** 當期還在修、尚無結果的學分 */
  inProgressCredits: number;
  failedCourseCodes: string[];
  withdrawnCourseCodes: string[];
  completedCourseCodes: string[];
  /** 修過不只一次的課號，附通過與否 */
  repeatedCourses: Array<{ courseCode: string; attempts: number; passed: boolean }>;
  /**
   * 與報表「累計」欄的對帳結果。
   *
   * 這是解析正確性的內建檢查：對不上就表示解析漏了或多算了課程，
   * 此時任何差額數字都不可信，必須讓學生知道。
   */
  reconciliation: {
    officialEarnedCredits: number | null;
    matches: boolean | null;
    difference: number | null;
  };
  /** 尚缺的畢業條件敘述；空陣列不代表可以畢業，見 requiresManualConfirmation */
  missingRequirements: string[];
  /**
   * 無法由現有資料判定的項目。
   *
   * 這個欄位存在的理由：系必無法分出基礎與乙組必修、特色學程認定、
   * 抵免與學籍特殊狀況都不是程式能斷定的。
   * 有內容時回答必須明說尚待人工確認。
   */
  requiresManualConfirmation: string[];
};
