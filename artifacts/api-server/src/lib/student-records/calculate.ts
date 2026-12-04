/**
 * 確定性學分計算引擎（§8）。
 *
 * 這裡的每個數字都必須由程式算出。LLM 只負責把結果講成人話，
 * 不得改寫、重算或「修正」任何數值（§10）。
 *
 * 定位：**交叉驗證，不是取代學校的審查結果。**
 *
 * 報表第二頁已經有學校審查引擎的權威結論（審查未通過原因說明），
 * 第一頁的「累計」欄也有官方的學分累計。所以這支程式的價值不在
 * 「算出學校沒算的東西」，而在：
 *
 *   1. 對帳 —— 自己算的已取得學分若與報表累計不符，就是解析出錯，
 *      此時任何差額數字都不可信，必須讓使用者知道。
 *   2. 補充 —— 報表只說「哪些必修沒過」，不說「還缺幾學分、哪一類」。
 *   3. 先修條件 —— 報表完全沒有這項資訊。
 *
 * 兩個刻意的設計：
 *
 * 1. **重複修課按課號去重，並採用通過那一次的選別。** 同一門課可能
 *    在不同學期掛不同選別（實例：EEB111 先以「選」修、停修後再以「系必」
 *    修過；EEB112 先以「選」未過、後以「校際」通過）。採計應以通過的
 *    那一次為準。
 *
 * 2. **unknown 分類不分配。** 選別欄缺漏時分類是 unknown，這些學分
 *    會計入總數但不計入任何類別，並讓各類別差額標記為不可精確判定。
 */
import {
  ENTRY_115_EXTRA_REQUIREMENT,
  FEATURED_PROGRAM_VERSION_CAVEAT,
  LANGUAGE_REQUIREMENTS,
  UNVERIFIABLE_REQUIREMENTS,
  findRequirement,
} from "./graduation-requirements";
import type {
  CourseRecord,
  CourseType,
  CreditBreakdown,
  CreditSummary,
  StudentAcademicProfile,
} from "./types";

/**
 * 系必的分類界線。
 *
 * 畢業規定把專業必修分成「電機專業基礎共同必修 11」與「乙組必修 25 或 27」，
 * 但報表的選別欄一律只寫「系必」。這兩項無法由成績單分開 ——
 * 這是唯一仍需人工確認的分類，不再是先前假設的整個必修／通識對應。
 */
const DEPARTMENT_REQUIRED_SPLIT_CAVEAT =
  "報表的「系必」未區分電機專業基礎共同必修（11 學分）與乙組必修（112 為 25、113～115 為 27 學分），這兩項的個別達成情形須由系辦認定。";

/** 計入選修總額的類別。 */
const ELECTIVE_TYPES: CourseType[] = ["elective", "requiredElective", "interSchool"];

function emptyBreakdown(): CreditBreakdown {
  return {
    commonRequired: 0,
    generalEducation: 0,
    collegeRequired: 0,
    departmentRequired: 0,
    requiredElective: 0,
    elective: 0,
    interSchool: 0,
    unknown: 0,
  };
}

type CourseAttempts = { courseCode: string; records: CourseRecord[] };

function groupByCourseCode(records: CourseRecord[]): CourseAttempts[] {
  const groups = new Map<string, CourseRecord[]>();
  for (const record of records) {
    const existing = groups.get(record.courseCode);
    if (existing) existing.push(record);
    else groups.set(record.courseCode, [record]);
  }
  return [...groups.entries()].map(([courseCode, items]) => ({
    courseCode,
    records: items,
  }));
}

/** 把學年度學期組成可排序的鍵。暑修與其他學期碼排在同學年度之後。 */
function termKey(record: CourseRecord): string {
  const order =
    record.semester === "1" ? "1" : record.semester === "2" ? "2" : "3";
  return `${record.academicYear}${order}`;
}

/** 代表這門課的通過紀錄。取最後一次通過，因為重修以後一次為準。 */
function latestPassed(records: CourseRecord[]): CourseRecord | null {
  const passed = records.filter((item) => item.status === "passed");
  if (passed.length === 0) return null;
  return passed.reduce((latest, item) =>
    termKey(item) >= termKey(latest) ? item : latest,
  );
}

export function summarizeCredits(profile: StudentAcademicProfile): CreditSummary {
  const grouped = groupByCourseCode(profile.records);

  let attemptedCredits = 0;
  for (const record of profile.records) attemptedCredits += record.credits;

  const earned = emptyBreakdown();
  let earnedCredits = 0;
  let inProgressCredits = 0;

  const completedCourseCodes: string[] = [];
  const failedCourseCodes: string[] = [];
  const withdrawnCourseCodes: string[] = [];
  const repeatedCourses: CreditSummary["repeatedCourses"] = [];
  const requiresManualConfirmation: string[] = [];

  for (const group of grouped) {
    const passedRecord = latestPassed(group.records);
    const passedCount = group.records.filter((item) => item.status === "passed").length;

    if (group.records.length > 1) {
      repeatedCourses.push({
        courseCode: group.courseCode,
        attempts: group.records.length,
        passed: passedRecord !== null,
      });
    }

    // 通過超過一次：可能是可重複採計的課（體育、主題式英語、專題），
    // 也可能是資料重複。程式無法分辨，交人工確認。
    if (passedCount > 1) {
      requiresManualConfirmation.push(
        `課號 ${group.courseCode} 有 ${passedCount} 筆通過紀錄，已只計一次學分。` +
          "若屬可重複採計課程（如體育、主題式英語、畢業專題），實際採計方式請與系辦確認。",
      );
    }

    if (passedRecord) {
      completedCourseCodes.push(group.courseCode);
      earnedCredits += passedRecord.credits;
      earned[passedRecord.courseType] += passedRecord.credits;
    }

    // 未通過與停修依「這門課最終沒有通過」認定；
    // 已經重修通過的課不再列為未通過。
    if (!passedRecord) {
      if (group.records.some((item) => item.status === "failed")) {
        failedCourseCodes.push(group.courseCode);
      }
      if (group.records.some((item) => item.status === "withdrawn")) {
        withdrawnCourseCodes.push(group.courseCode);
      }
    }

    for (const record of group.records) {
      if (record.status === "inProgress") inProgressCredits += record.credits;
    }
  }

  const official = profile.officialEarnedCredits;
  const summary: CreditSummary = {
    entryYear: profile.entryYear,
    attemptedCredits,
    earnedCredits,
    earned,
    inProgressCredits,
    failedCourseCodes: failedCourseCodes.sort(),
    withdrawnCourseCodes: withdrawnCourseCodes.sort(),
    completedCourseCodes: completedCourseCodes.sort(),
    repeatedCourses,
    reconciliation: {
      officialEarnedCredits: official,
      matches: official === null ? null : official === earnedCredits,
      difference: official === null ? null : earnedCredits - official,
    },
    missingRequirements: [],
    requiresManualConfirmation,
  };

  if (summary.reconciliation.matches === false) {
    requiresManualConfirmation.unshift(
      `對帳不符：本系統算出已取得 ${earnedCredits} 學分，報表累計欄是 ${official} 學分，` +
        `差 ${Math.abs(summary.reconciliation.difference ?? 0)} 學分。` +
        "這表示解析可能漏列或多列課程，以下所有差額數字都請以報表為準，不要採信本系統的計算。",
    );
  }

  applyRequirementGaps(summary, profile);
  return summary;
}

/**
 * 比對畢業規定，算出各類別差額。
 *
 * 一個重要的邊界：missingRequirements 為空**不代表可以畢業**。
 * 第二條明載「不能僅以 128 學分＋一個學程判定已可畢業」，而特色學程、
 * 體育、英語檢定、CPE 等門檻程式都無法判定，它們一律在
 * requiresManualConfirmation 裡。
 */
function applyRequirementGaps(
  summary: CreditSummary,
  profile: StudentAcademicProfile,
): void {
  const requirement = findRequirement(summary.entryYear);

  if (!requirement) {
    summary.requiresManualConfirmation.push(
      summary.entryYear
        ? `入學年度 ${summary.entryYear} 不在知識庫涵蓋範圍（112～115），無法比對畢業規定。`
        : "尚未確認入學年度，無法比對適用的畢業規定。不同年度的必修學分不同（112 為 67、113～115 為 69）。",
    );
    return;
  }

  const gaps: string[] = [];
  const breakdown = requirement.requiredBreakdown;

  // 總學分以報表記載的門檻為優先，它才是學校認定的數字
  const totalTarget = profile.officialTotalRequired ?? requirement.totalCredits;
  const totalGap = totalTarget - summary.earnedCredits;
  if (totalGap > 0) {
    gaps.push(
      `總學分尚缺 ${totalGap} 學分（畢業門檻 ${totalTarget}，已取得 ${summary.earnedCredits}）`,
    );
  }

  const categoryChecks: Array<[string, number, number]> = [
    ["共同必修", breakdown.commonRequired, summary.earned.commonRequired],
    ["通識教育", breakdown.generalEducation, summary.earned.generalEducation],
    ["院必修", breakdown.collegeRequired, summary.earned.collegeRequired],
  ];

  for (const [label, target, actual] of categoryChecks) {
    const gap = target - actual;
    if (gap > 0) {
      gaps.push(`${label}尚缺 ${gap} 學分（門檻 ${target}，已取得 ${actual}）`);
    }
  }

  // 系必無法分出基礎與乙組，只能比對兩者合計
  const departmentTarget = breakdown.eeFoundation + breakdown.groupRequired;
  const departmentGap = departmentTarget - summary.earned.departmentRequired;
  if (departmentGap > 0) {
    gaps.push(
      `系必修尚缺 ${departmentGap} 學分（電機專業基礎 ${breakdown.eeFoundation} ＋ 乙組必修 ${breakdown.groupRequired} 合計 ${departmentTarget}，已取得 ${summary.earned.departmentRequired}）`,
    );
  }

  const electiveEarned = ELECTIVE_TYPES.reduce(
    (total, type) => total + summary.earned[type],
    0,
  );
  const electiveGap = requirement.electiveCredits - electiveEarned;
  if (electiveGap > 0) {
    gaps.push(
      `選修尚缺 ${electiveGap} 學分（門檻 ${requirement.electiveCredits}，已取得 ${electiveEarned}）`,
    );
  }

  summary.missingRequirements = gaps;

  // --- 無法由程式判定的部分 -------------------------------------------

  if (summary.earned.departmentRequired > 0 || departmentGap > 0) {
    summary.requiresManualConfirmation.push(DEPARTMENT_REQUIRED_SPLIT_CAVEAT);
  }

  if (summary.earned.unknown > 0) {
    summary.requiresManualConfirmation.push(
      `有 ${summary.earned.unknown} 學分的選別無法辨識，已計入總學分但未計入任何類別，` +
        "各類別差額因此不是精確值。請在預覽表格補上選別後重新計算。",
    );
  }

  if (summary.earned.interSchool > 0) {
    summary.requiresManualConfirmation.push(
      `有 ${summary.earned.interSchool} 學分是校際課程，已計入選修，實際採計方式須系辦確認。`,
    );
  }

  if (summary.earned.requiredElective > 0) {
    summary.requiresManualConfirmation.push(
      "必選修課程（如 EEB221 電機專題）已計入選修學分。該課一定要選課、不一定要及格，" +
        "停修不算，111 學年度起入學學生以此為畢業條件之一，實際認定請洽系辦。",
    );
  }

  summary.requiresManualConfirmation.push(
    `本組專業選修最低 ${requirement.majorElectiveMinimum} 學分無法由選別欄判定` +
      "（它是選修總額的一部分，不另計入總學分）。",
  );

  // 報表自己列出的未通過原因，權威性高於本系統計算
  if (profile.auditFindings.length > 0) {
    summary.requiresManualConfirmation.push(
      `報表第二頁已列出 ${profile.auditFindings.length} 項審查未通過原因，` +
        "那是學校審查引擎的結論，應優先於本系統的差額計算。",
    );
  }

  const language = LANGUAGE_REQUIREMENTS[requirement.entryYear];
  if (language) summary.requiresManualConfirmation.push(language);

  summary.requiresManualConfirmation.push(...UNVERIFIABLE_REQUIREMENTS);
  summary.requiresManualConfirmation.push(FEATURED_PROGRAM_VERSION_CAVEAT);

  if (requirement.entryYear === "115") {
    summary.requiresManualConfirmation.push(ENTRY_115_EXTRA_REQUIREMENT);
  }
}

export type PrerequisiteRule = {
  /** 目標課程 */
  courseCode: string;
  /** 建議或要求的先修課號；全部通過才算滿足 */
  requires: string[];
  note?: string;
};

export type PrerequisiteCheck = {
  courseCode: string;
  satisfied: boolean;
  /** 尚未通過的先修課號 */
  missing: string[];
  note?: string;
};

/**
 * 先修條件檢查（§8）。
 *
 * 規則由外部傳入而不是寫死在這裡，因為先修條件屬於課程資料，
 * 來源應該是科目表與選課規則，而不是這支計算程式。
 *
 * 規則缺漏時回傳空陣列 —— 沒有規則不等於「沒有先修條件」，
 * 呼叫端必須據此說明無法判定，不得宣稱已滿足。
 */
export function checkPrerequisites(
  summary: CreditSummary,
  rules: PrerequisiteRule[],
): PrerequisiteCheck[] {
  const completed = new Set(summary.completedCourseCodes);
  return rules.map((rule) => {
    const missing = rule.requires.filter((code) => !completed.has(code));
    return {
      courseCode: rule.courseCode,
      satisfied: missing.length === 0,
      missing,
      note: rule.note,
    };
  });
}

/**
 * 給 LLM 的必要摘要（§8 的範例形狀）。
 *
 * 刻意不包含課名與數值成績：建議不需要知道學生某科考幾分，
 * 只需要知道通過與否。§8 明載「優先傳送通過／未通過而不是完整分數」。
 *
 * 報表的審查未通過原因會帶課名進來 —— 那是「還缺什麼」的必要資訊，
 * 不是成績，且來自學校的權威結論，所以保留。
 */
export function toLlmSummary(
  summary: CreditSummary,
  profile: StudentAcademicProfile,
): Record<string, unknown> {
  return {
    entryYear: summary.entryYear,
    earnedCredits: summary.earnedCredits,
    creditsByCategory: summary.earned,
    inProgressCredits: summary.inProgressCredits,
    failedCourseCodes: summary.failedCourseCodes,
    withdrawnCourseCodes: summary.withdrawnCourseCodes,
    completedCourseCodes: summary.completedCourseCodes,
    missingRequirements: summary.missingRequirements,
    officialAuditFindings: profile.auditFindings.map((item) => ({
      category: item.category,
      courseCode: item.courseCode,
      courseName: item.courseName,
      credits: item.credits,
    })),
    untakenRequiredCourses: profile.untakenRequirements.map((item) => ({
      courseCode: item.courseCode,
      courseName: item.courseName,
      credits: item.credits,
    })),
    reconciliation: summary.reconciliation,
    requiresManualConfirmation: summary.requiresManualConfirmation,
  };
}
