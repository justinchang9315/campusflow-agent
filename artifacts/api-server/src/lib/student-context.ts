/**
 * 提問者背景。
 *
 * 服務對象是全體本系乙組學生，涵蓋 112～115 四個入學年度。那四個年度的規定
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
 * 匿名：對外一律用「本系乙組」，不出現校名。
 */
export type StudentContext = {
  /** 對外顯示的系組稱法，已匿名 */
  program: string;
  /** 知識庫涵蓋的入學年度 */
  coveredEntryYears: string[];
  /** 已知的入學年度；null 代表未知，不得代為假設 */
  entryYear: string | null;
  /** 已知的年級；null 代表未知 */
  gradeLevel: string | null;
};

export const DEFAULT_STUDENT: StudentContext = {
  program: "本系乙組",
  coveredEntryYears: ["112", "113", "114", "115"],
  entryYear: null,
  gradeLevel: null,
};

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
