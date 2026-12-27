/**
 * 提問者背景。
 *
 * 服務對象是元智大學電機工程學系乙組學生，涵蓋 112～115 四個入學年度。那四個年度的規定
 * 並不相同 —— 必修 112 是 67 學分、113～115 是 69；外語的主題式英語 112 要
 * 3 個主題共 5 學分、113～115 是 2 個主題共 4 學分。
 *
 * 所以這裡刻意不預設入學年度。寫死一個年度會讓 Agent 對所有人都用同一組數字
 * 回答，那跟「對使用者斷言未驗證的事實」是同一類錯誤 —— 系統並不知道提問者
 * 是哪一屆。
 *
 * 做法改成：告訴模型「對象是乙組學生，但入學年度未知」。答案因年度而異時，
 * 由模型分年列出或主動詢問；使用者自己在問題裡講了哪一屆，就用那一屆。
 *
 */
export type StudentContext = {
  /** 對外顯示的系組稱法 */
  program: string;
  /** 知識庫涵蓋的入學年度 */
  coveredEntryYears: string[];
  /** 已知的入學年度；null 代表未知，不得代為假設 */
  entryYear: string | null;
  /** 已知的年級；null 代表未知 */
  gradeLevel: string | null;
};

export const DEFAULT_STUDENT: StudentContext = {
  program: "元智大學電機工程學系乙組",
  coveredEntryYears: ["112", "113", "114", "115"],
  entryYear: null,
  gradeLevel: null,
};

/**
 * 已確認的私人修課摘要在回答裡的引用編號。
 *
 * 事實草稿的驗證器要求每一句敘述都必須有可追溯的來源（見 grounded-answer-utils
 * 的 parseStatement）。個人化結論的來源不是知識庫條文，而是學生自己上傳並確認的
 * 摘要，所以給它一個專屬編號，而不是讓這類敘述「免引用」—— 免引用會讓整份草稿
 * 被驗證器判為無來源而作廢，使用者只會看到「知識庫查詢失敗」。
 *
 * 編號從一個變成一組（MY-RECORD#1、#2、…）：私人資料現在會依問題切段檢索
 * （見 student-records/personal-index.ts），每段各自可引用，答案才看得出
 * 哪一句依據哪一筆紀錄。#1 固定是學分總覽。
 */
export const PERSONAL_CITATION_ID = "MY-RECORD#1";

export const PERSONAL_CITATION_TITLE =
  "你本人上傳並確認的修課摘要（不含姓名、學號與數值成績）";

/** 私人資料的一個可引用片段。來源清單只回傳 id 和 title。 */
export type PersonalCitation = {
  id: string;
  title: string;
  text: string;
};

/**
 * 交給生成階段的背景區塊。
 *
 * personalCitations 為空陣列代表這次回答沒有任何私人資料可用，模型也就沒有
 * 可引用的個人來源 —— 它必須改成分年度說明或主動詢問。
 */
export type StudentContextBlock = {
  text: string;
  personalCitations: PersonalCitation[];
};

export function withPlanningPreferences(
  context: StudentContextBlock,
  preferences: {
    targetSemester: string;
    currentGrade: number;
    desiredCredits: number | null;
    unavailableWeekdays: readonly number[];
  } | null,
): StudentContextBlock {
  if (!preferences || context.personalCitations.length === 0) return context;
  const { targetSemester, currentGrade, desiredCredits, unavailableWeekdays } = preferences;
  return {
    ...context,
    text: [
      context.text,
      "以下是學生自行設定的規劃偏好，只用於理解目標或提出下一步，不是校規：",
      `目標學期：${targetSemester}，年級：${currentGrade}，目標學分：${desiredCredits ?? "未指定"}。`,
      `不排課的星期代碼：${unavailableWeekdays.length ? unavailableWeekdays.join("、") : "未指定"}（1 為星期一）。`,
    ].join("\n"),
  };
}

/** 沒有上傳資料時的背景：只有系組與「年度未知」的告知。 */
export function defaultStudentContextBlock(): StudentContextBlock {
  return { text: buildStudentContext(), personalCitations: [] };
}

/**
 * 組成給生成階段的背景區塊。
 *
 * 刻意跟 <context>（規章條文）分開標記，而且明寫哪些欄位是未知的 ——
 * 模型不該替使用者補上它沒有的資訊。
 */
export function buildStudentContext(student: StudentContext = DEFAULT_STUDENT): string {
  const lines = [
    `系組：${student.program}`,
    `知識庫涵蓋入學年度：${student.coveredEntryYears.join("、")}`,
    `提問者入學年度：${student.entryYear ?? "未知"}`,
    `提問者年級：${student.gradeLevel ?? "未知"}`,
  ];

  if (!student.entryYear) {
    lines.push(
      "注意：系統不知道提問者是哪一屆，也沒有他的修課紀錄。" +
        "不得代為假設入學年度，也不得用任一年度的數字當成通用答案。",
    );
  }

  return lines.join("\n");
}
