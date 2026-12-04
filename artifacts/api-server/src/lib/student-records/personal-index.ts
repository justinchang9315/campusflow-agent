/**
 * 學生私人修課資料的專屬檢索（個人 RAG）。
 *
 * 為什麼需要這一層：
 *
 * 之前的做法是把整份 toLlmSummary() 當成一個區塊塞進提示詞，一個引用編號
 * （MY-RECORD#1）代表「我的全部紀錄」。問「通識還差幾學分」時，模型會連同
 * 四年所有課程、所有不及格與停修紀錄一起看到。那同時是兩個問題：
 *
 *   隱私  §7 寫的「不得主動揭露與問題無關的私人修課資料」只靠提示詞約束。
 *         資料已經送出去了，約束的是模型要不要說出來，不是它看不看得到。
 *   可追溯  整份摘要共用一個編號，答案裡的 [MY-RECORD#1] 無法對應到
 *         「哪一句是依據哪一筆紀錄」。
 *
 * 所以把私人資料切成有編號的片段，依問題檢索後只送相關的幾段。檢索在這裡
 * 同時是精度手段與隱私手段 —— 不相關的紀錄根本沒有離開這個行程。
 *
 * 為什麼用詞彙比對而不是向量檢索：
 *
 *   1. 不多一次外部呼叫。建向量要把私人紀錄送去 embedding API，那是對外傳輸
 *      的第二個出口，而學生同意書上的「外部 LLM」指的是回答生成。
 *   2. 不多一份資料。向量索引要存起來才有意義，而私人摘要的承諾是只留在
 *      記憶體、隨工作區到期消失。
 *   3. 這裡的檢索鍵是課號與課名 —— 精確字串。向量會讓 EEB102 去模糊匹配
 *      EEB103，那不是改善，是退步。
 *   4. 確定性，可單元測試。跟學分計算同一個理由（§8）。
 *
 * 片段是每次回答時從記憶體中的已確認摘要即時組出來的，用完就丟。
 * 刻意不另外存一份索引：多一份複本就多一個要記得清掉的地方。
 */
import { findRequirement } from "./graduation-requirements";
import type {
  CourseRecord,
  CourseStatus,
  CourseType,
  CreditSummary,
  Semester,
  StudentAcademicProfile,
} from "./types";

export type PersonalChunkKind =
  | "overview"
  | "category"
  | "missing"
  | "untaken"
  | "audit"
  | "semester"
  | "attention"
  | "manual";

export type PersonalChunk = {
  /** 回答裡的引用編號，例如 MY-RECORD#3。 */
  id: string;
  kind: PersonalChunkKind;
  title: string;
  /** 送進提示詞的內容。全部由程式產生，不經模型改寫。 */
  text: string;
  /** 比對用關鍵詞，已正規化（大寫、去空白）。 */
  keywords: string[];
  /**
   * true＝每次回答都附上。
   *
   * 只有兩種片段會釘住：學分總覽（答案要對上的是哪個人、哪一屆）與
   * 待人工確認事項（這份資料算不出來的部分）。後者釘住的理由是誠實性 ——
   * 它只在使用者剛好問到時才出現，等於只在對系統有利時才說出限制。
   */
  pinned: boolean;
};

export const PERSONAL_ID_PREFIX = "MY-RECORD";

const CATEGORY_LABELS: Record<CourseType, string> = {
  commonRequired: "共同必修",
  generalEducation: "通識教育",
  collegeRequired: "院必修",
  departmentRequired: "系必修",
  requiredElective: "必選修",
  elective: "選修",
  interSchool: "校際課程",
  unknown: "選別無法對應",
};

/**
 * 各類別的別稱。
 *
 * 需要這張表的理由很具體：學生寫的是「通識還差幾學分」，不是「通識教育」。
 * 只用正式名稱當關鍵詞的話，那個問題會一個類別都比不到，然後六個類別
 * 各拿到相同的意圖分數 —— 等於沒有檢索。
 *
 * 刻意不把「必修」放進系必修：那兩個字橫跨共同必修、院必修與系必修，
 * 指向任何單一類別都是猜的。只有意圖分數會接手，結果是給出廣角視圖，
 * 那才是「必修還差多少」該得到的答案。
 */
const CATEGORY_ALIASES: Record<CourseType, string[]> = {
  commonRequired: ["共同必修", "共必"],
  generalEducation: ["通識教育", "通識"],
  collegeRequired: ["院必修", "院必"],
  departmentRequired: ["系必修", "系必", "專業必修"],
  requiredElective: ["必選修", "必選"],
  elective: ["選修"],
  interSchool: ["校際"],
  unknown: [],
};

const STATUS_LABELS: Record<CourseStatus, string> = {
  passed: "通過",
  failed: "未通過",
  withdrawn: "停修",
  inProgress: "當期修課中",
};

const SEMESTER_LABELS: Record<Semester, string> = {
  "1": "上學期",
  "2": "下學期",
  summer: "暑修",
  other: "其他（學期碼非 1／2／3）",
};

/** 問題中出現這些詞時，加權對應類型的片段。 */
const INTENT_KEYWORDS: Array<{ kinds: PersonalChunkKind[]; words: string[] }> = [
  {
    kinds: ["missing", "untaken", "audit"],
    words: [
      "還差",
      "差幾",
      "差多少",
      "缺",
      "不足",
      "未修",
      "沒修",
      "沒有修",
      "畢業",
      "畢不了",
      "資格",
      "門檻",
      "審查",
    ],
  },
  {
    kinds: ["category"],
    words: [
      "學分",
      "類別",
      "通識",
      "外語",
      "英語",
      "體育",
      "選修",
      "必修",
      "共同必修",
      "院必",
      "系必",
      "必選",
    ],
  },
  {
    kinds: ["attention"],
    words: ["不及格", "未過", "沒過", "被當", "重修", "停修", "退選", "擋修"],
  },
  {
    kinds: ["semester"],
    words: [
      "修過",
      "上過",
      "修了",
      "學期",
      "暑修",
      "哪一年",
      "什麼時候修",
      "何時修",
      "成績",
    ],
  },
  {
    kinds: ["manual"],
    words: ["學程", "專題", "檢定", "認定", "抵免", "替代", "確認"],
  },
];

/** 課號長相。用來決定關鍵詞要用精確比對還是子字串比對。 */
const COURSE_CODE_PATTERN = /^[A-Z]{1,4}\d{2,5}[A-Z]?$/;

/**
 * 正規化比對用字串。
 *
 * 全形英數與空白在貼上的課號裡很常見（從 Portal 複製），不處理會讓
 * 「ＥＥＢ１０２」比不到 EEB102。
 */
export function normalizeForMatch(value: string): string {
  return value
    .replace(/[！-～]/g, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0),
    )
    .replace(/\s+/g, "")
    .toUpperCase();
}

function formatCredits(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * 一門課在提示詞裡的樣子。
 *
 * 含課名、不含成績與「說明」欄原文，三件事都是刻意的：
 *
 *   課名要有    舊版只送課號。學生問的是「我修過電路學嗎」，不是
 *               「我修過 EEB102 嗎」—— 沒有課名這個功能就不成立。
 *               對學生的告知寫的是「不含姓名、學號及數值成績」，
 *               課名從來不在排除清單裡。
 *   成績不要    record.grade 一律不出現。這是對外承諾的那一項。
 *   說明欄不要  那是 PDF 的原文，內容不受控。狀態（停修／未通過／當期）
 *               已經由解析器正規化過，原文再放一次只是多一份未經檢查的
 *               文字進提示詞。
 */
function courseLine(record: CourseRecord): string {
  return `- ${[
    `${record.courseCode} ${record.courseName}`,
    CATEGORY_LABELS[record.courseType],
    `${formatCredits(record.credits)} 學分`,
    STATUS_LABELS[record.status],
  ].join("／")}`;
}

/** 本系統對各類別的規定學分。無法對應入學年度時回傳 null。 */
function categoryRequirement(
  courseType: CourseType,
  entryYear: string | null,
): number | null {
  const requirement = findRequirement(entryYear);
  if (!requirement) return null;

  switch (courseType) {
    case "commonRequired":
      return requirement.requiredBreakdown.commonRequired;
    case "generalEducation":
      return requirement.requiredBreakdown.generalEducation;
    case "collegeRequired":
      return requirement.requiredBreakdown.collegeRequired;
    case "departmentRequired":
      return (
        requirement.requiredBreakdown.eeFoundation +
        requirement.requiredBreakdown.groupRequired
      );
    case "elective":
      return requirement.electiveCredits;
    default:
      // 必選修、校際、選別不明沒有獨立的規定額度。
      return null;
  }
}

/**
 * 把已確認的私人資料切成可檢索的片段。
 *
 * 所有差額都在這裡算完才寫進文字。理由有兩個：§8 要求學分由程式計算，
 * 而且生成階段的數字驗證器只允許來源文字裡出現過的數字 —— 把「10」與「6」
 * 給模型讓它自己減出「4」，那個 4 會被驗證器當成憑空新增的數字而整份作廢。
 */
export function buildPersonalChunks(
  profile: StudentAcademicProfile,
  summary: CreditSummary,
): PersonalChunk[] {
  const chunks: PersonalChunk[] = [];
  let sequence = 0;
  const add = (chunk: Omit<PersonalChunk, "id">): void => {
    sequence += 1;
    chunks.push({ ...chunk, id: `${PERSONAL_ID_PREFIX}#${sequence}` });
  };

  const requirement = findRequirement(summary.entryYear);

  // --- 1. 總覽（釘住）---------------------------------------------------
  const overviewLines = [
    `入學年度：${summary.entryYear ?? "未知"}`,
    `系組：${profile.program ?? "未知"}`,
    `本系統加總的已取得學分：${formatCredits(summary.earnedCredits)}`,
    `當期還在修、尚無結果的學分：${formatCredits(summary.inProgressCredits)}`,
  ];

  if (requirement) {
    const gap = requirement.totalCredits - summary.earnedCredits;
    overviewLines.push(
      `畢業總學分規定：${requirement.totalCredits}`,
      gap > 0
        ? `總學分差額：${formatCredits(gap)} 學分（僅總額，不代表各類別都已達標）`
        : "總學分已達規定額度，但總額達標不等於各類別都已達標。",
    );
  } else {
    overviewLines.push(
      "無法對應畢業總學分規定：入學年度未知或不在 112～115 範圍內，不得代為假設。",
    );
  }

  if (profile.officialEarnedCredits !== null) {
    overviewLines.push(
      `報表「累計」欄的已取得學分：${formatCredits(profile.officialEarnedCredits)}`,
    );
  }
  if (profile.officialTotalRequired !== null) {
    overviewLines.push(
      `報表註記的最低畢業學分：${formatCredits(profile.officialTotalRequired)}`,
    );
  }

  const { reconciliation } = summary;
  if (reconciliation.matches === true) {
    overviewLines.push("對帳結果：本系統加總與報表累計欄一致。");
  } else if (reconciliation.matches === false) {
    overviewLines.push(
      `對帳結果：不一致，差 ${formatCredits(Math.abs(reconciliation.difference ?? 0))} 學分。` +
        "解析可能漏算或多算，此時任何差額數字都不可信，回答必須提醒學生以報表為準。",
    );
  } else {
    overviewLines.push("對帳結果：報表沒有累計欄可比對，無法驗證加總正確性。");
  }

  add({
    kind: "overview",
    title: "學分總覽與對帳結果",
    text: overviewLines.join("\n"),
    keywords: ["總學分", "已取得", "學分", "畢業", "累計"].map(normalizeForMatch),
    pinned: true,
  });

  // --- 2. 各類別學分 ----------------------------------------------------
  const categoryOrder: CourseType[] = [
    "commonRequired",
    "generalEducation",
    "collegeRequired",
    "departmentRequired",
    "requiredElective",
    "elective",
    "interSchool",
    "unknown",
  ];

  for (const courseType of categoryOrder) {
    const earned = summary.earned[courseType];
    const required = categoryRequirement(courseType, summary.entryYear);
    if (earned === 0 && required === null) continue;

    const label = CATEGORY_LABELS[courseType];
    const lines = [`類別：${label}`, `已取得：${formatCredits(earned)} 學分`];

    if (required === null) {
      lines.push("這個類別沒有獨立的規定額度，或入學年度未知而無法對應。");
    } else {
      const gap = required - earned;
      lines.push(
        `規定額度：${required} 學分`,
        gap > 0
          ? `差額：${formatCredits(gap)} 學分`
          : "已達這個類別的規定額度。",
      );
    }

    if (courseType === "departmentRequired") {
      lines.push(
        "注意：報表的「系必」沒有區分電機專業基礎共同必修與乙組必修，" +
          "這兩項的個別達成情形無法由程式判定，須由系辦認定。",
      );
    }
    if (courseType === "requiredElective") {
      lines.push(
        "注意：必選修（如 EEB221 電機專題）計入選修學分；該課一定要選課、不一定要及格。",
      );
    }

    add({
      kind: "category",
      title: `${label}學分`,
      text: lines.join("\n"),
      keywords: [label, `${label}學分`, ...CATEGORY_ALIASES[courseType]].map(
        normalizeForMatch,
      ),
      pinned: false,
    });
  }

  // --- 3. 尚缺的畢業條件 ------------------------------------------------
  if (summary.missingRequirements.length > 0) {
    add({
      kind: "missing",
      title: "本系統算出的尚缺畢業條件",
      text: [
        "以下是依入學年度規定計算的差額：",
        ...summary.missingRequirements.map((item) => `- ${item}`),
        "這份清單是空的也不代表可以畢業，仍有程式無法判定的項目。",
      ].join("\n"),
      keywords: ["尚缺", "還差", "差額", "畢業條件", "不足"].map(
        normalizeForMatch,
      ),
      pinned: false,
    });
  }

  // --- 4. 報表的「必修未修」列 -------------------------------------------
  if (profile.untakenRequirements.length > 0) {
    add({
      kind: "untaken",
      title: "報表列為「必修未修」的課程",
      text: [
        "這些是報表直接標示還沒修過的必修課：",
        ...profile.untakenRequirements.map(
          (item) =>
            `- ${item.courseCode} ${item.courseName}（${CATEGORY_LABELS[item.courseType]}，${formatCredits(item.credits)} 學分）`,
        ),
      ].join("\n"),
      keywords: [
        "必修未修",
        "沒修",
        "未修",
        ...profile.untakenRequirements.flatMap((item) => [
          item.courseCode,
          item.courseName,
        ]),
      ].map(normalizeForMatch),
      pinned: false,
    });
  }

  // --- 5. 學校審查未通過原因（權威性高於本系統計算）----------------------
  if (profile.auditFindings.length > 0) {
    add({
      kind: "audit",
      title: "學校審查未通過原因說明",
      text: [
        "這是學校審查引擎的結論，權威性高於本系統的計算；兩者衝突時以這裡為準：",
        ...profile.auditFindings.map((item) => {
          const course = item.courseCode
            ? `${item.courseCode} ${item.courseName ?? ""}`.trim()
            : "（非課程條件）";
          const credits =
            item.credits === null ? "" : `，${formatCredits(item.credits)} 學分`;
          return `- ${item.category}／${course}${credits}：${item.description}`;
        }),
      ].join("\n"),
      keywords: [
        "審查",
        "未通過",
        "原因",
        ...profile.auditFindings.flatMap((item) =>
          [item.category, item.courseCode ?? "", item.courseName ?? ""].filter(
            Boolean,
          ),
        ),
      ].map(normalizeForMatch),
      pinned: false,
    });
  }

  // --- 6. 需要注意的修課狀態 --------------------------------------------
  const attentionLines: string[] = [];
  if (summary.failedCourseCodes.length > 0) {
    attentionLines.push(
      `目前仍未通過的課號：${summary.failedCourseCodes.join("、")}`,
    );
  }
  if (summary.withdrawnCourseCodes.length > 0) {
    attentionLines.push(
      `曾停修的課號：${summary.withdrawnCourseCodes.join("、")}（停修不計入學分）`,
    );
  }
  for (const repeated of summary.repeatedCourses) {
    attentionLines.push(
      `${repeated.courseCode} 修過 ${repeated.attempts} 次，` +
        `${repeated.passed ? "已通過（重複修課只計一次學分）" : "尚未通過"}`,
    );
  }
  if (attentionLines.length > 0) {
    add({
      kind: "attention",
      title: "未通過、停修與重複修課",
      text: attentionLines.join("\n"),
      keywords: [
        "未通過",
        "不及格",
        "被當",
        "重修",
        "停修",
        ...summary.failedCourseCodes,
        ...summary.withdrawnCourseCodes,
        ...summary.repeatedCourses.map((item) => item.courseCode),
      ].map(normalizeForMatch),
      pinned: false,
    });
  }

  // --- 7. 逐學期修課紀錄 ------------------------------------------------
  // 按學期分組而不是一門課一段：問到某一門課時，同學期的其他課是有用的
  // 上下文（例如判斷當期負擔），而且段數不會隨修課數線性成長。
  const bySemester = new Map<string, CourseRecord[]>();
  for (const record of profile.records) {
    const key = `${record.academicYear}-${record.semester}`;
    const list = bySemester.get(key);
    if (list) list.push(record);
    else bySemester.set(key, [record]);
  }

  for (const [key, records] of [...bySemester.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const first = records[0]!;
    const label = `${first.academicYear} 學年度${SEMESTER_LABELS[first.semester]}`;
    let credits = 0;
    for (const record of records) credits += record.credits;

    add({
      kind: "semester",
      title: `${label}修課紀錄`,
      text: [
        `${label}，共 ${records.length} 門、${formatCredits(credits)} 學分（含未通過與停修）：`,
        ...records.map(courseLine),
      ].join("\n"),
      keywords: [
        key,
        first.academicYear,
        label,
        SEMESTER_LABELS[first.semester],
        ...records.flatMap((record) => [record.courseCode, record.courseName]),
      ].map(normalizeForMatch),
      pinned: false,
    });
  }

  // --- 8. 待人工確認（釘住）--------------------------------------------
  if (summary.requiresManualConfirmation.length > 0) {
    add({
      kind: "manual",
      title: "這份資料無法判定的項目",
      text: [
        "以下項目無法由成績單判定，回答時必須明說尚待人工確認，不得當成已達成：",
        ...summary.requiresManualConfirmation.map((item) => `- ${item}`),
      ].join("\n"),
      keywords: ["待確認", "人工確認", "學程", "檢定", "抵免"].map(
        normalizeForMatch,
      ),
      pinned: true,
    });
  }

  return chunks;
}

export type PersonalRetrieval = {
  chunks: PersonalChunk[];
  /** true＝問題沒有命中任何片段，改用預設的畢業進度視角。 */
  usedFallback: boolean;
  /**
   * true＝這次把全部學期的修課紀錄都給了。
   *
   * 這個旗標是為了讓「你沒修過這門課」變成可以安全說出口的話。
   * 檢索有個本質問題：少了某門課，可能是沒修過，也可能只是沒被取出來。
   * 兩者對學生的意義完全相反 —— 一個是「去修」，一個是「別白修第二次」。
   *
   * 所以修課紀錄採全有或全無：一旦問題和修課史有關，就把所有學期都給，
   * 模型才有資格做否定判斷；沒有關係時一個學期都不給。
   */
  historyComplete: boolean;
};

/**
 * 依問題挑出相關片段。
 *
 * 命中規則刻意分成三級，分數差距拉大是為了讓「問到某一門課」永遠勝過
 * 「問題裡剛好有『學分』兩個字」：
 *
 *   課號精確命中     12
 *   課名／類別命中    6
 *   意圖詞命中        3
 */
export function retrievePersonalChunks(
  question: string,
  chunks: PersonalChunk[],
  limit = 8,
): PersonalRetrieval {
  const normalized = normalizeForMatch(question);
  const pinned = chunks.filter((chunk) => chunk.pinned);
  const rest = chunks.filter((chunk) => !chunk.pinned);

  const scored = rest.map((chunk, index) => {
    let score = 0;

    for (const keyword of chunk.keywords) {
      if (keyword.length < 2 || !normalized.includes(keyword)) continue;
      score += COURSE_CODE_PATTERN.test(keyword) ? 12 : 6;
    }

    for (const intent of INTENT_KEYWORDS) {
      if (!intent.kinds.includes(chunk.kind)) continue;
      for (const word of intent.words) {
        if (normalized.includes(normalizeForMatch(word))) score += 3;
      }
    }

    return { chunk, score, index };
  });

  const hit = scored.filter((item) => item.score > 0);

  if (hit.length > 0) {
    // 修課紀錄全有或全無，理由見 PersonalRetrieval.historyComplete。
    // 這一層不受 limit 約束：給一半的修課史比完全不給更糟，因為模型
    // 看不出自己手上是不是全部，而學生會把它的沉默當成答案。
    const wantsHistory = hit.some((item) => item.chunk.kind === "semester");
    const history = wantsHistory
      ? rest.filter((chunk) => chunk.kind === "semester")
      : [];

    const others = hit
      .filter((item) => item.chunk.kind !== "semester")
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limit)
      .map((item) => item.chunk);

    return {
      chunks: [...pinned, ...others, ...history],
      usedFallback: false,
      historyComplete: wantsHistory,
    };
  }

  // 沒命中時不是什麼都不給：問「我的狀況怎麼樣」這種沒有關鍵詞的問題時，
  // 畢業進度才是學生要的。但仍然不給逐學期紀錄 —— 那是最細、最敏感的部分。
  const fallbackOrder: PersonalChunkKind[] = [
    "missing",
    "untaken",
    "audit",
    "category",
  ];
  const fallback = rest
    .filter((chunk) => fallbackOrder.includes(chunk.kind))
    .sort(
      (a, b) => fallbackOrder.indexOf(a.kind) - fallbackOrder.indexOf(b.kind),
    )
    .slice(0, limit);

  return { chunks: [...pinned, ...fallback], usedFallback: true, historyComplete: false };
}

/** 組成提示詞裡的私人資料區塊。每段都帶自己的引用編號。 */
export function renderPersonalChunks(chunks: PersonalChunk[]): string {
  return chunks
    .map((chunk) => `[${chunk.id}]（${chunk.title}）\n${chunk.text}`)
    .join("\n\n---\n\n");
}
