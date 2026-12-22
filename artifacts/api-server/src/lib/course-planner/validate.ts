/**
 * validateCoursePlan()：把一組 offeringId 組裝成一份已驗證的 CoursePlan
 * （11_18Agent.md §9.3、§11 的安全規則、§16 的規劃正確性）。
 *
 * 這個檔案是整個規劃器的單一出口。Plan A／B／C 的自動產生與學生手動修改
 * **都走這一支函式**，理由是驗收標準裡的兩條本來是各自獨立的要求：
 *
 *   「Plan A／Plan B 都通過後端驗證」
 *   「修改條件後會產生新版本並重新驗證」
 *
 * 讓兩條路共用同一個組裝器之後，這兩件事變成同一件事 —— 不可能出現
 * 「自動產生的有驗證、手動改過的沒驗證」這種漏洞。
 *
 * §11 的安全規則在這裡是這樣落實的：**輸入只有 offeringId 與 locked。**
 * 課名、班別、學分、時間一律由 findOffering() 從目錄重新取出覆寫，
 * 所以前端或模型送什麼值進來都不影響結果。要偽造一門不存在的課，
 * 唯一的辦法是讓它真的出現在目錄裡。
 */
import { findOffering } from "../course-catalog/repository";
import type { CatalogStatus } from "../course-catalog/types";
import { detectScheduleConflicts, parseScheduleCode, WEEKDAY_LABELS } from "../course-catalog/time-code";
import type { PrerequisiteCheck } from "../student-records/calculate";
import type { CreditSummary, StudentAcademicProfile } from "../student-records/types";
import {
  CREDIT_LIMIT_SOURCE_SEMESTER,
  PLANNER_SCOPE_CAVEATS,
  type CreditLimit,
} from "./rules";
import { RULES_UNAVAILABLE_MESSAGE } from "./prerequisites";
import type {
  CandidateCourse,
  CoursePlan,
  PlanSource,
  PlanStrategy,
  PlanWarning,
  PlannedCourse,
  PlanningPreferences,
} from "./types";
import { severityOf, type PlanWarningCode } from "./warnings";

/**
 * 方案引用的來源。
 *
 * 與 RAG 的引用編號刻意一致（DEPT-GRAD、DEPT-COURSE、DEPT-OFFERING-1152），
 * 這樣學生在聊天室看到的條文編號和在課表上看到的是同一套，
 * 不會變成兩個互相對不上的來源系統。
 */
const KNOWLEDGE_SOURCES: PlanSource[] = [
  {
    id: "DEPT-GRAD",
    title: "元智大學電機工程學系乙組 112～115 入學畢業條件說明",
    effectiveYear: "112-115",
    url: "https://eeb.ee.yzu.edu.tw/article/University?lang=Gallery",
  },
  {
    id: "DEPT-COURSE",
    title: "元智大學電機工程學系乙組 112～115 入學選課與學程說明",
    effectiveYear: "112-115",
    url: "https://www.yzu.edu.tw/admin/aa/index.php/tw/2016-03-11-06-34-34/2016-03-11-06-38-31",
  },
];

function catalogSource(
  semester: string,
  status: CatalogStatus | null,
): PlanSource {
  return {
    id: `COURSE-CATALOG-${semester}`,
    title: status
      ? `${semester} 結構化開課目錄（公開查詢頁鏡像，抓取於 ${status.fetchedAt.slice(0, 10)}）`
      : `${semester} 結構化開課目錄`,
    effectiveYear: semester,
    url: "https://portalfun.yzu.edu.tw/cosSelect/index.aspx?D=G",
  };
}

export type PlanningContext = {
  targetSemester: string;
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  preferences: PlanningPreferences;
  prerequisites: {
    rulesAvailable: boolean;
    checks: readonly PrerequisiteCheck[];
    scope: string;
  };
  catalogStatus: CatalogStatus | null;
  creditLimit: CreditLimit | null;
  /** 候選結果，用來取回標籤與推薦理由。手動加入的課不在裡面也沒關係。 */
  candidatesById: Map<string, CandidateCourse>;
};

export type PlanSelection = {
  offeringId: string;
  locked: boolean;
};

export type AssembleInput = {
  planId: string;
  workspaceId: string;
  version: number;
  label: string;
  strategy: PlanStrategy;
  selection: readonly PlanSelection[];
  context: PlanningContext;
  creditTarget?: { value: number; reason: string };
  generation?: {
    careerQuotaCredits: number;
    selectionReasons: ReadonlyMap<string, string>;
  };
  previousPlan?: CoursePlan;
  now?: number;
};

type WarningAccumulator = Map<PlanWarningCode, Set<string>>;

function note(acc: WarningAccumulator, code: PlanWarningCode, ...codes: string[]) {
  const existing = acc.get(code) ?? new Set<string>();
  for (const value of codes) existing.add(value);
  acc.set(code, existing);
}

function explainPlan(
  input: AssembleInput,
  courses: PlannedCourse[],
  totalCredits: number,
  warnings: PlanWarning[],
): string[] {
  const { generation, creditTarget } = input;
  const explanation: string[] = [];
  if (generation) {
    const strategyReasons: Record<PlanStrategy, string> = {
      "graduation-first": "以畢業缺口為主要排序依據，優先考量尚未修完的必修、重修及需要補足的類別學分。",
      "career-balanced": "考量畢業缺口，同時提高符合所選發展方向及學程要求的課程優先度。",
      "lighter-load": "以較低的學分目標減輕本學期負荷，沿用畢業需求的優先順序。",
    };
    explanation.push(strategyReasons[input.strategy]);
  } else {
    explanation.push(`這份課表目前由 ${courses.length} 門已選課程組成，已依最新規劃條件重新驗證。`);
  }
  if (creditTarget) explanation.push(creditTarget.reason);
  if (courses.some((course) => course.credits === null)) {
    explanation.push(`目前已知學分合計 ${totalCredits} 學分，仍有課程的學分待確認。`);
  } else if (creditTarget) {
    const difference = totalCredits - creditTarget.value;
    if (difference === 0) {
      explanation.push(`目前共 ${totalCredits} 學分，達到這份方案的目標。`);
    } else if (difference > 0) {
      explanation.push(`目前共 ${totalCredits} 學分，比目標多 ${difference} 學分。`);
    } else {
      const nextStep = generation
        ? "在目前目錄、選課條件與既有安排下，已沒有能繼續加入的班別。"
        : "可依候選課程與警告繼續調整。";
      explanation.push(`目前共 ${totalCredits} 學分，距離目標還差 ${-difference} 學分。${nextStep}`);
    }
  } else {
    explanation.push(`目前共 ${totalCredits} 學分。`);
  }
  if (generation && generation.careerQuotaCredits > 0) {
    explanation.push(`發展方向階段以累計 ${generation.careerQuotaCredits} 學分為安排門檻，實際入選仍取決於可用班別及已安排的課程。`);
  }

  const explainCourses = (tags: PlannedCourse["requirementTags"], label: string) => {
    const matched = courses.filter((course) =>
      tags.some((tag) => course.requirementTags.includes(tag)),
    );
    if (matched.length > 0) {
      const names = matched.slice(0, 3).map((course) => course.courseName).join("、");
      explanation.push(`${label}有 ${matched.length} 門，包括${names}${matched.length > 3 ? "等課程" : ""}。`);
    }
  };
  explainCourses(["UNTAKEN_REQUIRED", "AUDIT_FINDING", "RETAKE_FAILED"], "修課紀錄中待補的課程");
  explainCourses(["CATEGORY_GAP"], "對應學分類別缺口的課程");
  explainCourses(["PROGRAM_REQUIRED", "CAREER_MATCH"], "符合發展方向或學程的課程");
  explainCourses(["STUDENT_PREFERRED"], "你指定必選的課程");

  const days = new Set<number>();
  for (const course of courses) {
    for (const code of course.scheduleCodes) {
      const slot = parseScheduleCode(code);
      if (slot) days.add(slot.weekday);
    }
  }
  if (days.size > 0) {
    const labels = [...days].sort((a, b) => a - b).map((day) => WEEKDAY_LABELS[day]);
    explanation.push(`依已知時間代碼，目前安排在每週 ${days.size} 天（${labels.join("、")}）。`);
  }
  if (generation) explanation.push("排課時會避開你設定的不可上課時段與已選課程的衝堂，並對已有上課的星期給予小幅優先度。");
  const hasConflict = warnings.some((warning) => warning.code === "SCHEDULE_CONFLICT" || warning.code === "UNAVAILABLE_SLOT");
  if (hasConflict) {
    explanation.push("目前仍有衝堂或不可上課時段的問題，請依警告調整。");
  } else if (days.size > 0) {
    explanation.push("已知的時間代碼通過衝堂及不可上課時段檢查。");
  }
  if (warnings.some((warning) => warning.code === "SCHEDULE_UNKNOWN" || warning.code === "SCHEDULE_UNPARSED")) {
    explanation.push("部分課程的上課時間尚待確認，可能影響實際到校天數及衝堂結果。");
  }
  if (warnings.some((warning) => warning.code === "RECONCILIATION_MISMATCH")) {
    explanation.push("修課紀錄與報表累計學分尚未核對一致，畢業缺口相關理由請先確認。");
  }
  return explanation;
}

const MESSAGES: Record<PlanWarningCode, string> = {
  SCHEDULE_CONFLICT: "這些課的上課時間代碼相同，衝堂，不能同時選。",
  ABOVE_MAX_CREDITS: "方案總學分超過學則上限。",
  ALREADY_COMPLETED: "這些課你已經通過，重複修不會再採計學分。",
  OFFERING_NOT_FOUND: "這些班別在目標學期的開課目錄裡找不到，無法排入方案。",
  SEMESTER_MISMATCH: "這些班別不屬於目標學期。",
  UNAVAILABLE_SLOT: "這些課的時間落在你標明不能上課的時段。",
  AVOIDED_COURSE: "這些課在你的「不想選」清單裡。",
  CREDITS_UNKNOWN:
    "官方課綱頁沒有給這些課的學分，所以方案總學分無法驗證 —— 學分不明等於上限無法檢查。",
  PREREQUISITE_MISSING: "依已核對的先修規則，這些課的先修條件還沒滿足。",
  DUPLICATE_COURSE: "同一門課在方案裡出現了兩個班別，只能留一個。",
  BELOW_MIN_CREDITS: "方案總學分低於學則下限。",
  SCHEDULE_UNKNOWN:
    "這些課沒有時間代碼（例如畢業專題、專業實習），所以不參與衝堂判斷；實際時間要跟授課教師確認。",
  SCHEDULE_UNPARSED: "這些課有無法解讀的時間代碼，它們的時間不可當作已知。",
  RULES_UNAVAILABLE: RULES_UNAVAILABLE_MESSAGE,
  GRADE_MISMATCH:
    "這些課的開課系級與你填的年級不同。不一定不能選，但可能有年級限修，要先確認。",
  RECONCILIATION_MISMATCH:
    "你的修課紀錄解析結果與報表「累計」欄對不上，所以所有學分差額都不可信，方案只能當成課表草稿看。",
  CATALOG_STALE:
    "開課目錄的抓取日期已經超過保鮮期，課程可能已經異動；實際開課請以 Portal 為準。",
  IN_PROGRESS_COURSE:
    "這些課你本學期還在修，成績還沒出來。如果通過就不需要再選。",
  CREDIT_LIMIT_SOURCE: "",
  CATALOG_SCOPE: "",
  MANUAL_CONFIRMATION: "",
};

export function validateCoursePlan(input: AssembleInput): CoursePlan {
  const { context, selection } = input;
  const now = input.now ?? Date.now();
  const acc: WarningAccumulator = new Map();

  const completed = new Set(context.summary.completedCourseCodes);
  const avoided = new Set(context.preferences.avoidedCourseCodes);
  const blockedWeekdays = new Set(context.preferences.unavailableWeekdays);
  const blockedSlots = new Set(context.preferences.unavailableSlots);
  const inProgress = new Set(
    context.profile.records
      .filter((record) => record.status === "inProgress")
      .map((record) => record.courseCode.toUpperCase()),
  );
  const prereqByCode = new Map(
    context.prerequisites.checks.map((check) => [
      check.courseCode.toUpperCase(),
      check,
    ]),
  );

  const courses: PlannedCourse[] = [];
  const previousOfferingIds = new Set(input.previousPlan?.courses.map((course) => course.offeringId));
  const seenCourseCodes = new Map<string, string>();

  for (const entry of selection) {
    const offering = findOffering(entry.offeringId);

    // §11：offeringId 必須存在於結構化課程目錄。模型或前端編造的 id 到此為止。
    if (!offering) {
      note(acc, "OFFERING_NOT_FOUND", entry.offeringId);
      continue;
    }
    if (offering.semester !== context.targetSemester) {
      note(acc, "SEMESTER_MISMATCH", offering.courseCode);
      continue;
    }

    const code = offering.courseCode.toUpperCase();
    const perCourse: PlanWarningCode[] = [];

    const duplicateOf = seenCourseCodes.get(code);
    if (duplicateOf) {
      note(acc, "DUPLICATE_COURSE", offering.courseCode);
      perCourse.push("DUPLICATE_COURSE");
    } else {
      seenCourseCodes.set(code, offering.classCode);
    }

    if (completed.has(code)) {
      note(acc, "ALREADY_COMPLETED", offering.courseCode);
      perCourse.push("ALREADY_COMPLETED");
    }
    if (inProgress.has(code)) {
      note(acc, "IN_PROGRESS_COURSE", offering.courseCode);
      perCourse.push("IN_PROGRESS_COURSE");
    }
    if (avoided.has(code)) {
      note(acc, "AVOIDED_COURSE", offering.courseCode);
      perCourse.push("AVOIDED_COURSE");
    }
    if (offering.credits === null) {
      note(acc, "CREDITS_UNKNOWN", offering.courseCode);
      perCourse.push("CREDITS_UNKNOWN");
    }

    const candidate = context.candidatesById.get(offering.id);
    const meetings =
      candidate?.meetings ??
      // 手動加入且不在候選清單裡的課，時間仍然從目錄重新解讀，不沿用輸入值。
      offering.scheduleCodes
        .map((raw) => raw.trim())
        .filter(Boolean)
        .map((raw) => ({
          weekday: Number(raw[0]),
          period: Number(raw.slice(1)),
          rawCode: raw,
        }));

    const scheduleUnknown =
      offering.scheduleCodes.filter((item) => item.trim()).length === 0;
    if (scheduleUnknown) {
      note(acc, "SCHEDULE_UNKNOWN", offering.courseCode);
      perCourse.push("SCHEDULE_UNKNOWN");
    }
    if (offering.unparsedScheduleCodes.length > 0) {
      note(acc, "SCHEDULE_UNPARSED", offering.courseCode);
      perCourse.push("SCHEDULE_UNPARSED");
    }

    const slotHit =
      meetings.some((meeting) => blockedWeekdays.has(meeting.weekday)) ||
      offering.scheduleCodes.some((slot) => blockedSlots.has(slot.trim()));
    if (slotHit) {
      note(acc, "UNAVAILABLE_SLOT", offering.courseCode);
      perCourse.push("UNAVAILABLE_SLOT");
    }

    if (offering.grade !== context.preferences.currentGrade) {
      note(acc, "GRADE_MISMATCH", offering.courseCode);
      perCourse.push("GRADE_MISMATCH");
    }

    const check = prereqByCode.get(code);
    if (context.prerequisites.rulesAvailable) {
      if (check && !check.satisfied) {
        note(acc, "PREREQUISITE_MISSING", offering.courseCode);
        perCourse.push("PREREQUISITE_MISSING");
      }
    } else {
      // §9.2 第 6 點：沒有正式規則時一律標記，不得當作已通過。
      note(acc, "RULES_UNAVAILABLE", offering.courseCode);
      perCourse.push("RULES_UNAVAILABLE");
    }

    const selectionReason = input.generation?.selectionReasons.get(offering.id)
      ?? (input.previousPlan && previousOfferingIds.has(offering.id)
        ? "本次調整保留了這個班別。"
        : "由你手動加入或指定驗證。");
    const academicReasons = candidate?.scoreReasons.join("") ?? "";
    courses.push({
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
      scheduleUnknown,
      requirementTags: candidate?.requirementTags ?? [],
      reason: selectionReason + academicReasons,
      warnings: perCourse,
      locked: entry.locked,
      syllabusUrl: offering.syllabusUrl,
    });
  }

  // --- 衝堂：只比對原始時間代碼，沒有時間代碼的課不參與（time-code.ts） ---
  const conflicts = detectScheduleConflicts(
    courses
      .filter((course) => !course.scheduleUnknown)
      .map((course) => ({
        key: course.courseCode,
        scheduleCodes: course.scheduleCodes,
      })),
  );
  for (const conflict of conflicts) {
    note(acc, "SCHEDULE_CONFLICT", conflict.a, conflict.b);
    for (const course of courses) {
      if (
        (course.courseCode === conflict.a || course.courseCode === conflict.b) &&
        !course.warnings.includes("SCHEDULE_CONFLICT")
      ) {
        course.warnings.push("SCHEDULE_CONFLICT");
      }
    }
  }

  // --- 學分上下限 ---
  const totalCredits = courses.reduce(
    (sum, course) => sum + (course.credits ?? 0),
    0,
  );
  const limit = context.creditLimit;
  const missingData: string[] = [];

  if (limit) {
    if (totalCredits > limit.maxCredits) {
      note(acc, "ABOVE_MAX_CREDITS");
    }
    if (totalCredits < limit.minCredits) {
      note(acc, "BELOW_MIN_CREDITS");
    }
    if (context.targetSemester !== CREDIT_LIMIT_SOURCE_SEMESTER) {
      note(acc, "CREDIT_LIMIT_SOURCE");
    }
  } else {
    missingData.push(
      "沒有可用的學分上下限：年級無法確定，所以方案沒有檢查學則的每學期學分上限與下限。",
    );
  }

  if (context.summary.reconciliation.matches === false) {
    note(acc, "RECONCILIATION_MISMATCH");
  }
  if (context.catalogStatus?.stale) {
    note(acc, "CATALOG_STALE");
  }
  note(acc, "CATALOG_SCOPE");
  if (context.summary.requiresManualConfirmation.length > 0) {
    note(acc, "MANUAL_CONFIRMATION");
  }

  // --- missingData ---
  missingData.push(...PLANNER_SCOPE_CAVEATS);
  if (!context.prerequisites.rulesAvailable) {
    missingData.push(
      `先修／擋修／限修規則：範圍 ${context.prerequisites.scope} 沒有經核對的資料，所有先修檢查都標為尚待人工確認。`,
    );
  }
  missingData.push(
    "學程標籤來自開課目錄，與畢業條件第三條的三項特色學程（高頻技術、電信工程、智慧資訊）不是同一套名稱，不能用來判斷特色學程是否完成。",
  );
  missingData.push(...context.summary.requiresManualConfirmation);

  // --- 組裝警告 ---
  const warnings: PlanWarning[] = [];
  for (const [code, codes] of acc) {
    warnings.push({
      code,
      severity: severityOf(code),
      message: buildMessage(code, [...codes].sort(), context, totalCredits, limit),
      courseCodes: [...codes].sort(),
    });
  }
  // blocking 先、info 最後，讓前端照順序顯示就是對的優先級。
  const order = { blocking: 0, warning: 1, info: 2 } as const;
  warnings.sort(
    (a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code),
  );

  const passed = warnings.every((warning) => warning.severity !== "blocking");

  return {
    planId: input.planId,
    workspaceId: input.workspaceId,
    version: input.version,
    targetSemester: context.targetSemester,
    label: input.label,
    strategy: input.strategy,
    totalCredits,
    courses,
    explanation: explainPlan(input, courses, totalCredits, warnings),
    warnings,
    missingData,
    sources: [
      ...KNOWLEDGE_SOURCES,
      catalogSource(context.targetSemester, context.catalogStatus),
    ],
    validation: {
      passed,
      checkedAt: new Date(now).toISOString(),
      rulesVersion: buildRulesVersion(context),
    },
    createdAt: new Date(now).toISOString(),
  };
}

function buildMessage(
  code: PlanWarningCode,
  courseCodes: string[],
  context: PlanningContext,
  totalCredits: number,
  limit: CreditLimit | null,
): string {
  switch (code) {
    case "ABOVE_MAX_CREDITS":
      return `方案總學分 ${totalCredits}，超過${context.preferences.currentGrade}年級的學則上限 ${limit?.maxCredits} 學分。符合超修資格並經核可時上限可再加 ${limit?.overloadExtraCredits} 學分，但系統看不到你的學業平均與核可紀錄，不能假設你符合。`;
    case "BELOW_MIN_CREDITS":
      return `方案總學分 ${totalCredits}，低於${context.preferences.currentGrade}年級的學則下限 ${limit?.minCredits} 學分，還差 ${(limit?.minCredits ?? 0) - totalCredits} 學分。要補的課可能在通識或其他系（不在這份目錄裡），或是要申請減修並經系主任同意。`;
    case "CREDIT_LIMIT_SOURCE":
      return `學分上下限是依已收錄的 ${limit?.sourceSemester} 選課公告整理的，目標學期是 ${context.targetSemester}。該公告明寫不能自動套用到未收錄的學期，所以這組上下限請向系辦或教務處再確認一次。`;
    case "CATALOG_SCOPE":
      return PLANNER_SCOPE_CAVEATS[0];
    case "MANUAL_CONFIRMATION":
      return `還有 ${context.summary.requiresManualConfirmation.length} 項畢業條件無法由成績單判定（特色學程、體育、英語檢定、各屆附註等），方案沒有把它們算進來。`;
    default: {
      const base = MESSAGES[code];
      return courseCodes.length > 0 ? `${base}（${courseCodes.join("、")}）` : base;
    }
  }
}

/**
 * 規則版本。
 *
 * 一份存起來的舊方案必須能看出它是用什麼資料算的 —— 目錄重新匯入或
 * 先修規則補上之後，舊方案的結論可能已經不成立。
 */
function buildRulesVersion(context: PlanningContext): string {
  const catalog = context.catalogStatus
    ? `catalog:${context.targetSemester}@${context.catalogStatus.sourceSha256.slice(0, 8)}`
    : `catalog:${context.targetSemester}@unknown`;
  const limits = context.creditLimit
    ? `limits:${context.creditLimit.sourceSemester}`
    : "limits:unavailable";
  const prereq = context.prerequisites.rulesAvailable
    ? `prereq:${context.prerequisites.scope}`
    : "prereq:unavailable";
  return [catalog, limits, prereq].join("/");
}
