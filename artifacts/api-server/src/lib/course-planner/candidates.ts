/**
 * 候選課程產生與軟性排序（11_18Agent.md §9.2、§9.4）。
 *
 * 這一層的職責邊界：**只排序，不決定能不能選。**
 * 硬限制（衝堂、學分上下限、已修過、先修）由 planner.ts 與 validate.ts 判定。
 * 分開的理由是可測性 —— 排序是偏好問題，可以調；硬限制是對錯問題，不能調。
 * 混在一起時，調整一個權重可能悄悄讓一條硬限制失效。
 *
 * 另一條界線：這裡產生的 scoreReasons 是**程式寫的句子**，不是模型生成的。
 * §2.3 要求 LLM 不負責判斷學分與修課狀態；推薦理由如果交給模型寫，
 * 它就會開始解釋自己沒看到的資料。模型只負責把這些句子講得順。
 */
import { parseScheduleCodes } from "../course-catalog/time-code";
import type { StoredOffering } from "../course-catalog/types";
import { findRequirement } from "../student-records/graduation-requirements";
import type {
  CourseType,
  CreditSummary,
  StudentAcademicProfile,
} from "../student-records/types";
import type { PrerequisiteCheck } from "../student-records/calculate";
import type {
  CandidateCourse,
  PlanningPreferences,
  PlannedMeeting,
  RequirementTag,
} from "./types";
import type { PlanWarningCode } from "./warnings";

// ---------------------------------------------------------------------------
// 選別 → 修課類型
// ---------------------------------------------------------------------------

/**
 * 目錄的「選別」欄只有三個值（115-2 實測：系必修、選修、必選修），
 * 對應成成績單的 CourseType 才能跟已取得學分比對。
 *
 * 認不出來的選別回 null，不猜 —— 猜錯會讓某個類別的差額算錯。
 */
export function categoryToCourseType(category: string): CourseType | null {
  const text = category.trim();
  if (!text) return null;
  if (text.includes("必選")) return "requiredElective";
  if (text.includes("系必") || text === "必修") return "departmentRequired";
  if (text.includes("選修")) return "elective";
  return null;
}

// ---------------------------------------------------------------------------
// 類別差額
// ---------------------------------------------------------------------------

export type CategoryGap = {
  courseType: CourseType;
  label: string;
  earned: number;
  required: number;
  remaining: number;
  note?: string;
};

const GAP_LABELS: Partial<Record<CourseType, string>> = {
  departmentRequired: "系必修（電機專業基礎共同必修＋乙組必修）",
  elective: "選修",
  requiredElective: "必選修",
};

/**
 * 可由目錄排課的那幾個類別還差多少學分。
 *
 * 只算 departmentRequired 與 elective：通識、共同必修、院必修與外語
 * 的課程不在這份目錄裡（rules.ts 的 PLANNER_SCOPE_CAVEATS 已說明），
 * 算出差額卻排不出課只會讓學生以為系統壞了。
 *
 * 系必修刻意用「電機專業基礎共同必修 ＋ 乙組必修」的合計：成績單的選別欄
 * 只寫「系必」，這兩項分不開（見 student-records/types.ts 的 CourseType 註解）。
 */
export function computeCategoryGaps(summary: CreditSummary): CategoryGap[] {
  const requirement = findRequirement(summary.entryYear);
  if (!requirement) return [];

  const deptRequired =
    requirement.requiredBreakdown.eeFoundation +
    requirement.requiredBreakdown.groupRequired;

  const gaps: CategoryGap[] = [
    {
      courseType: "departmentRequired",
      label: GAP_LABELS.departmentRequired!,
      earned: summary.earned.departmentRequired,
      required: deptRequired,
      remaining: Math.max(0, deptRequired - summary.earned.departmentRequired),
      note: "成績單的選別欄只寫「系必」，無法分出基礎共同必修與乙組必修，所以這是兩項的合計。",
    },
    {
      courseType: "elective",
      label: GAP_LABELS.elective!,
      earned: summary.earned.elective,
      required: requirement.electiveCredits,
      remaining: Math.max(0, requirement.electiveCredits - summary.earned.elective),
      note: `其中本組專業選修至少 ${requirement.majorElectiveMinimum} 學分，且這個數字是選修總額的一部分，不另外加到總學分上。`,
    },
  ];

  return gaps;
}

// ---------------------------------------------------------------------------
// 發展方向
// ---------------------------------------------------------------------------

/**
 * 發展方向 → 課名關鍵詞。
 *
 * 關鍵詞是照 115-2 實際課名訂的，不是通用詞表。這是軟性分數，比錯了
 * 只會讓排序差一點，不會產生錯誤的學分或時間結論。
 *
 * graduate-school 對的是研究所考科（工數、電子學、電磁學、訊號與系統），
 * 不是「跟研究所有關的課」—— 那樣幾乎每一門都會中。
 */
const CAREER_KEYWORDS: Record<string, string[]> = {
  software: [
    "程式",
    "資料結構",
    "軟體",
    "雲端",
    "演算法",
    "視窗",
    "遊戲",
    "CPE",
  ],
  ai: [
    "人工智慧",
    "深度學習",
    "機器學習",
    "智慧資訊",
    "智慧醫療",
    "AI",
    "信號處理",
    "數位信號",
  ],
  communication: [
    "通訊",
    "電磁",
    "射頻",
    "高頻",
    "衛星",
    "天線",
    "網路",
    "太空",
  ],
  ic: [
    "積體電路",
    "電子學",
    "硬體描述語言",
    "邏輯電路",
    "電路",
    "PCB",
    "FPGA",
    "半導體",
  ],
  embedded: [
    "嵌入式",
    "微電腦",
    "計算機組織",
    "控制",
    "韌體",
    "FPGA",
    "PCB",
    "微處理",
  ],
  "graduate-school": ["工程數學", "電子學", "電磁學", "訊號與系統", "線性代數"],
  undecided: [],
};

/** 學程標籤。「英語授課」是授課語言，不是學程，必須排除。 */
const NON_PROGRAM_LABELS = ["英語授課"];

export function isProgramLabel(label: string): boolean {
  const text = label.replace(/^\*/, "").trim();
  if (!text) return false;
  return !NON_PROGRAM_LABELS.some((skip) => text.includes(skip));
}

function matchedCareers(
  offering: StoredOffering,
  goals: readonly string[],
): string[] {
  const haystack = `${offering.courseName} ${offering.englishName}`;
  return goals.filter((goal) => {
    const words = CAREER_KEYWORDS[goal] ?? [];
    return words.some((word) =>
      haystack.toUpperCase().includes(word.toUpperCase()),
    );
  });
}

// ---------------------------------------------------------------------------
// 權重
// ---------------------------------------------------------------------------

/**
 * §9.4 的軟性權重。
 *
 * 排序原則：學生自己指定的課永遠在最前面（STUDENT_PREFERRED 最高）。
 * 系統對「什麼對你比較好」的判斷不應該蓋過學生明示的意願 —— 這是
 * §8「不能由系統靜默修改規劃條件」在排序層的對應。
 *
 * 其餘由畢業急迫性遞減：報表點名的必修未修 ＞ 審查未通過原因 ＞ 重修 ＞
 * 系必修 ＞ 必選修 ＞ 補類別學分 ＞ 發展方向 ＞ 學程標籤。
 */
export const TAG_WEIGHTS: Record<RequirementTag, number> = {
  STUDENT_PREFERRED: 60,
  UNTAKEN_REQUIRED: 50,
  AUDIT_FINDING: 45,
  RETAKE_FAILED: 40,
  RETAKE_WITHDRAWN: 25,
  DEPT_REQUIRED: 20,
  REQUIRED_ELECTIVE: 18,
  CATEGORY_GAP: 12,
  CAREER_MATCH: 10,
  GRADE_MATCH: 8,
  PROGRAM_LABEL: 4,
};

/** 年級越高，補畢業條件越急。 */
const GRADE_URGENCY_PER_YEAR = 2;

// ---------------------------------------------------------------------------
// 產生
// ---------------------------------------------------------------------------

export type ExclusionCode =
  | "ALREADY_COMPLETED"
  | "IN_PROGRESS"
  | "AVOIDED"
  | "UNAVAILABLE_WEEKDAY"
  | "UNAVAILABLE_SLOT";

export type ExcludedCandidate = {
  offeringId: string;
  courseCode: string;
  courseName: string;
  code: ExclusionCode;
  reason: string;
};

export type CandidateInput = {
  offerings: readonly StoredOffering[];
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  preferences: PlanningPreferences;
  /** 先修檢查結果。rulesAvailable 為 false 時 checks 一律是空的。 */
  prerequisites: {
    rulesAvailable: boolean;
    checks: readonly PrerequisiteCheck[];
  };
};

/**
 * 學生自己兩個條件撞在一起的地方。
 *
 * 例：他把 EEB221 電機專題列為「一定要修」，同時把星期五整天排除 ——
 * 而那門課只開在星期五。這不是系統判斷錯誤，是他的兩個指示矛盾。
 *
 * 為什麼要單獨列出來而不是放進 excluded 就好：excluded 在介面上是一個
 * 折疊的「為什麼沒有推薦某些課」清單。一門**學生親口說一定要修**的課
 * 默默消失在那裡面，正是 §8 禁止的「系統靜默修改規劃條件」。
 * 所以它要被推到學生面前，而且由他決定放棄哪一邊。
 */
export type PreferenceConflict = {
  courseCode: string;
  courseName: string;
  reason: string;
};

export type CandidateResult = {
  candidates: CandidateCourse[];
  /** 被排除的課與理由。UI 用它回答「為什麼沒有推薦某門課」。 */
  excluded: ExcludedCandidate[];
  /** 學生自己的條件互相矛盾之處，需要他決定，系統不替他選。 */
  preferenceConflicts: PreferenceConflict[];
  categoryGaps: CategoryGap[];
};

function toMeetings(codes: readonly string[]): PlannedMeeting[] {
  return parseScheduleCodes(codes).slots.map((slot) => ({
    weekday: slot.weekday,
    period: slot.period,
    rawCode: slot.raw,
  }));
}

export function generateCandidates(input: CandidateInput): CandidateResult {
  const { offerings, profile, summary, preferences, prerequisites } = input;

  const completed = new Set(summary.completedCourseCodes);
  const failed = new Set(summary.failedCourseCodes);
  const withdrawn = new Set(summary.withdrawnCourseCodes);
  const inProgress = new Set(
    profile.records
      .filter((record) => record.status === "inProgress")
      .map((record) => record.courseCode.toUpperCase()),
  );
  const untaken = new Set(
    profile.untakenRequirements.map((item) => item.courseCode.toUpperCase()),
  );
  const auditCodes = new Set(
    profile.auditFindings
      .map((item) => item.courseCode?.toUpperCase())
      .filter((code): code is string => Boolean(code)),
  );
  const preferred = new Set(preferences.preferredCourseCodes);
  const avoided = new Set(preferences.avoidedCourseCodes);
  const blockedWeekdays = new Set(preferences.unavailableWeekdays);
  const blockedSlots = new Set(preferences.unavailableSlots);

  const gaps = computeCategoryGaps(summary);
  const gapByType = new Map(gaps.map((gap) => [gap.courseType, gap]));
  const checkByCode = new Map(
    prerequisites.checks.map((check) => [check.courseCode.toUpperCase(), check]),
  );

  const candidates: CandidateCourse[] = [];
  const excluded: ExcludedCandidate[] = [];

  for (const offering of offerings) {
    const code = offering.courseCode.toUpperCase();
    const base = {
      offeringId: offering.id,
      courseCode: offering.courseCode,
      courseName: offering.courseName,
    };

    // §9.2 第 2 點：已通過且不可重複採計的課直接排除。
    if (completed.has(code)) {
      excluded.push({
        ...base,
        code: "ALREADY_COMPLETED",
        reason: "你已經通過這門課，重複修不會再採計學分。",
      });
      continue;
    }

    // 本學期還在修的課：結果未定，先不排。真的沒通過時會在下一份報表變成
    // 「未通過」，那時才會以重修的身分被推薦。
    if (inProgress.has(code)) {
      excluded.push({
        ...base,
        code: "IN_PROGRESS",
        reason: "這門課你目前還在修，成績還沒出來，所以沒有排進方案。",
      });
      continue;
    }

    if (avoided.has(code)) {
      excluded.push({
        ...base,
        code: "AVOIDED",
        reason: "你把這門課列在不想選的清單裡。",
      });
      continue;
    }

    const meetings = toMeetings(offering.scheduleCodes);
    const hitWeekday = meetings.find((meeting) =>
      blockedWeekdays.has(meeting.weekday),
    );
    if (hitWeekday) {
      excluded.push({
        ...base,
        code: "UNAVAILABLE_WEEKDAY",
        reason: `上課時間落在你排除的星期（代碼 ${hitWeekday.rawCode}）。`,
      });
      continue;
    }

    const hitSlot = offering.scheduleCodes.find((slot) =>
      blockedSlots.has(slot.trim()),
    );
    if (hitSlot) {
      excluded.push({
        ...base,
        code: "UNAVAILABLE_SLOT",
        reason: `上課時間落在你排除的時段（代碼 ${hitSlot}）。`,
      });
      continue;
    }

    // --- 標籤與分數 ---
    const tags: RequirementTag[] = [];
    const reasons: string[] = [];
    let score = 0;

    const add = (tag: RequirementTag, reason: string) => {
      if (!tags.includes(tag)) {
        tags.push(tag);
        score += TAG_WEIGHTS[tag];
      }
      reasons.push(reason);
    };

    if (preferred.has(code)) {
      add("STUDENT_PREFERRED", "你把這門課列為必選。");
    }
    if (untaken.has(code)) {
      add("UNTAKEN_REQUIRED", "報表的「必修未修」有列這門課。");
    }
    if (auditCodes.has(code)) {
      add("AUDIT_FINDING", "學校的審查未通過原因點名了這門課。");
    }
    if (failed.has(code)) {
      add("RETAKE_FAILED", "你修過但沒通過，需要重修。");
    }
    if (withdrawn.has(code)) {
      add("RETAKE_WITHDRAWN", "你曾經停修這門課。");
    }

    const courseType = categoryToCourseType(offering.category);
    if (courseType === "departmentRequired") {
      add("DEPT_REQUIRED", `選別是${offering.category}。`);
    } else if (courseType === "requiredElective") {
      add(
        "REQUIRED_ELECTIVE",
        `選別是${offering.category}：一定要選課，但不一定要及格（停修不算）。`,
      );
    }

    if (courseType) {
      const gap = gapByType.get(courseType);
      if (gap && gap.remaining > 0) {
        add(
          "CATEGORY_GAP",
          `${gap.label}還差 ${gap.remaining} 學分（已取得 ${gap.earned} / ${gap.required}）。`,
        );
      }
    }

    const careers = matchedCareers(offering, preferences.careerGoals);
    if (careers.length > 0) {
      add("CAREER_MATCH", `課名符合你選的發展方向：${careers.join("、")}。`);
    }

    const programLabels = offering.labels.filter(isProgramLabel);
    if (programLabels.length > 0) {
      add(
        "PROGRAM_LABEL",
        `掛了學程標籤：${programLabels.map((label) => label.replace(/^\*/, "")).join("、")}。`,
      );
    }

    if (offering.grade === preferences.currentGrade) {
      add("GRADE_MATCH", `開課系級是 ${offering.grade} 年級，與你填的年級相同。`);
    }

    score += preferences.currentGrade * GRADE_URGENCY_PER_YEAR;

    // --- 不能自動排入的理由 ---
    const blockedReasons: PlanWarningCode[] = [];

    if (offering.credits === null) {
      blockedReasons.push("CREDITS_UNKNOWN");
    }

    const check = checkByCode.get(code);
    if (prerequisites.rulesAvailable && check && !check.satisfied) {
      blockedReasons.push("PREREQUISITE_MISSING");
    }

    candidates.push({
      offeringId: offering.id,
      courseCode: offering.courseCode,
      classCode: offering.classCode,
      courseName: offering.courseName,
      credits: offering.credits,
      category: offering.category,
      instructor: offering.instructor,
      grade: offering.grade,
      scheduleCodes: offering.scheduleCodes,
      meetings,
      scheduleUnknown:
        offering.scheduleCodes.filter((item) => item.trim()).length === 0,
      unparsedScheduleCodes: offering.unparsedScheduleCodes,
      labels: offering.labels,
      syllabusUrl: offering.syllabusUrl,
      requirementTags: tags,
      score,
      scoreReasons: reasons,
      blockedReasons,
    });
  }

  // 分數相同時用課號排序，讓同一份輸入永遠得到同一份輸出。
  // 規劃結果不可重現的話，學生回報「剛剛不是這樣」就無法追查。
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.courseCode.localeCompare(b.courseCode) ||
      a.classCode.localeCompare(b.classCode),
  );

  // 學生指定必選、卻被他自己其他條件排除掉的課。
  const preferenceConflicts: PreferenceConflict[] = excluded
    .filter(
      (item) =>
        preferred.has(item.courseCode.toUpperCase()) &&
        (item.code === "UNAVAILABLE_WEEKDAY" ||
          item.code === "UNAVAILABLE_SLOT" ||
          item.code === "ALREADY_COMPLETED" ||
          item.code === "IN_PROGRESS"),
    )
    .map((item) => ({
      courseCode: item.courseCode,
      courseName: item.courseName,
      reason: `你把這門課列為一定要修，但${item.reason}`,
    }));

  return { candidates, excluded, preferenceConflicts, categoryGaps: gaps };
}
