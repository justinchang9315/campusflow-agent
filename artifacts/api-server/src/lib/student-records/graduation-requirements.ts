/**
 * 畢業條件的結構化版本，供確定性計算使用。
 *
 * ⚠️ 唯一來源是 knowledge/graduation-114.md（文件 id：DEPT-GRAD）第二、三、四條。
 * 這裡是那份文件的轉錄，不是獨立事實。
 *
 * 為什麼要轉錄一份：§8 要求學分必須由程式計算，不能讓 LLM 心算。RAG 回傳的
 * 是自然語言段落，程式無法拿它做加總，所以需要一份機器可讀的鏡像。
 *
 * 代價是數字存在兩個地方，可能漂移。對應的防線：
 *   1. requirements.test.ts 驗證各年度必修細項相加等於必修總額，
 *      知識庫改了數字而這裡沒跟上時，測試會先失敗。
 *   2. 回答時引用的條文仍然來自 RAG，不是這張表 —— 這張表只負責算，
 *      不負責對外宣稱依據。
 *
 * 改這個檔案之前請先確認 knowledge/graduation-114.md 的對應條文。
 */

export type RequirementProfile = {
  entryYear: string;
  /** 畢業總學分 */
  totalCredits: number;
  /** 必修總額 */
  requiredCredits: number;
  /** 選修總額 */
  electiveCredits: number;
  /**
   * 本組專業選修最低學分。
   *
   * 重要：這是選修總額的一部分，不另外加到總學分上（第二條明載）。
   */
  majorElectiveMinimum: number;
  /**
   * 必修細分。成績單無法分辨這些類別，所以它們只用於說明差額的組成，
   * 不用於斷定某一細項已滿足。
   */
  requiredBreakdown: {
    commonRequired: number;
    generalEducation: number;
    collegeRequired: number;
    eeFoundation: number;
    groupRequired: number;
  };
};

/** 第二條的表格，加上「必修細分」那段文字。 */
export const REQUIREMENTS: Record<string, RequirementProfile> = {
  "112": {
    entryYear: "112",
    totalCredits: 128,
    requiredCredits: 67,
    electiveCredits: 61,
    majorElectiveMinimum: 44,
    requiredBreakdown: {
      commonRequired: 17,
      generalEducation: 10,
      collegeRequired: 4,
      eeFoundation: 11,
      groupRequired: 25,
    },
  },
  "113": {
    entryYear: "113",
    totalCredits: 128,
    requiredCredits: 69,
    electiveCredits: 59,
    majorElectiveMinimum: 42,
    requiredBreakdown: {
      commonRequired: 17,
      generalEducation: 10,
      collegeRequired: 4,
      eeFoundation: 11,
      groupRequired: 27,
    },
  },
  "114": {
    entryYear: "114",
    totalCredits: 128,
    requiredCredits: 69,
    electiveCredits: 59,
    majorElectiveMinimum: 42,
    requiredBreakdown: {
      commonRequired: 17,
      generalEducation: 10,
      collegeRequired: 4,
      eeFoundation: 11,
      groupRequired: 27,
    },
  },
  "115": {
    entryYear: "115",
    totalCredits: 128,
    requiredCredits: 69,
    electiveCredits: 59,
    majorElectiveMinimum: 42,
    requiredBreakdown: {
      commonRequired: 17,
      generalEducation: 10,
      collegeRequired: 4,
      eeFoundation: 11,
      groupRequired: 27,
    },
  },
};

export const COVERED_ENTRY_YEARS = Object.keys(REQUIREMENTS);

/**
 * 三項特色學程（第三條）。至少完成一項，不是三項全修。
 *
 * 乙組官網已明載這三項學程適用乙組學生，且畢業前須完成任一項。不過成績單
 * 本身仍無法證明學生採用的版本、替代課程或系辦完成認定，所以程式不能單憑
 * 課程列判定學程「已完成」，仍要列入待人工確認。
 */
export const FEATURED_PROGRAMS = [
  { name: "高頻技術學程", requiredCredits: 11, electiveMinimum: 15 },
  { name: "電信工程學程", requiredCredits: 11, electiveMinimum: 15 },
  { name: "智慧資訊學程", requiredCredits: 13, electiveMinimum: 15 },
] as const;

export const FEATURED_PROGRAM_VERSION_CAVEAT =
  "公開三學程表為 2026-03-17 版本，乙組官網標示乙組學生皆適用；個人採用舊版、替代課程及完成認定仍須由系辦確認。";

/** 第四條的外語組成，依年度不同。 */
export const LANGUAGE_REQUIREMENTS: Record<string, string> = {
  "112": "外語 10 學分：英語（一）（二）4 學分、3 個不同主題的主題式英語共 5 學分、EL360 英語檢定 1 學分。",
  "113": "外語 10 學分：英語（一）（二）4 學分、2 個不同主題的主題式英語共 4 學分、EL160 英語檢定 2 學分。",
  "114": "外語 10 學分：英語（一）（二）4 學分、2 個不同主題的主題式英語共 4 學分、EL160 英語檢定 2 學分。",
  "115": "外語 10 學分：英語（一）（二）4 學分、2 個不同主題的主題式英語共 4 學分、EL160 英語檢定 2 學分。",
};

/**
 * 不分年度、程式無法由成績單判定的門檻（第三、四條）。
 *
 * 這些一律進 requiresManualConfirmation。把它們寫成常數而不是散在程式裡，
 * 是為了讓「系統知道自己不知道什麼」這件事可以被測試。
 */
export const UNVERIFIABLE_REQUIREMENTS = [
  "至少完成一項適用特色學程（電信工程、智慧資訊、高頻技術）",
  "4 學期體育（0 學分課程要求，0 學分不表示可以不修）",
  "英語檢定門檻與抵免、替代標準",
  "CPE 累計 2 題、2 門數位應用課程、實驗儀器檢定、畢業專題等各屆附註",
];

/** 115 入學專屬，與特色學程分開檢查，不可因完成學程就自動勾選。 */
export const ENTRY_115_EXTRA_REQUIREMENT =
  "115 入學另須符合跨域學習／國際交換／產業實習至少一項，此條與特色學程分開認定。";

export function findRequirement(entryYear: string | null): RequirementProfile | null {
  if (!entryYear) return null;
  return REQUIREMENTS[entryYear] ?? null;
}
