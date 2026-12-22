/**
 * 確定性選課規劃器（11_18Agent.md §9.3、§9.4、§9.5）。
 *
 * 「確定性」在這裡有兩層意思，兩層都有測試鎖住：
 *
 *   1. **不呼叫模型。** 這個檔案沒有任何 LLM 依賴。課表是由畢業缺口、
 *      開課目錄與學生條件算出來的，不是生成出來的。模型稍後只負責把
 *      已經算好的理由講成人話（§2.3）。
 *   2. **同一份輸入永遠得到同一份輸出。** 貪心選課的每一步都有確定的
 *      排序鍵（分數 → 課號 → 班別），沒有隨機、沒有時間相依。學生回報
 *      「剛剛排出來不是這樣」時才有辦法追查。
 *
 * 硬限制在**選課的那一刻**就擋住（§9.3），不是先排好再驗證。validate.ts
 * 的那一次驗證是第二道防線，不是唯一防線 —— 兩道都要過。
 */
import { randomUUID } from "node:crypto";
import {
  getCatalogStatus,
  listOfferings,
} from "../course-catalog/repository";
import { checkPrerequisites } from "../student-records/calculate";
import type { CreditSummary, StudentAcademicProfile } from "../student-records/types";
import {
  generateCandidates,
  type CandidateResult,
  type CategoryGap,
} from "./candidates";
import {
  hasPrerequisiteData,
  listPrerequisiteRules,
  ruleScope,
  toPrerequisiteRules,
} from "./prerequisites";
import { findCreditLimit, type CreditLimit } from "./rules";
import type {
  CandidateCourse,
  CoursePlan,
  PlanStrategy,
  PlanningPreferences,
} from "./types";
import {
  validateCoursePlan,
  type PlanningContext,
  type PlanSelection,
} from "./validate";

/** 元智電機的系所代碼，與 course-catalog 的 departmentCode 一致。 */
const DEPARTMENT_CODE = "312";

export type GeneratePlansInput = {
  workspaceId: string;
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  preferences: PlanningPreferences;
  /** 重新規劃時由學生鎖定、不得被換掉的班別。 */
  lockedOfferingIds?: readonly string[];
  /** 從 0 開始；Workspace 的 planVersion 遞增後傳進來。 */
  version: number;
  now?: number;
};

export type RejectedPlan = {
  strategy: PlanStrategy;
  label: string;
  /** 為什麼這個方案沒有送出（§9.5：驗證失敗不得送到前端）。 */
  blockingCodes: string[];
};

export type GeneratePlansResult = {
  plans: CoursePlan[];
  candidates: CandidateCourse[];
  excluded: CandidateResult["excluded"];
  categoryGaps: CategoryGap[];
  creditLimit: CreditLimit | null;
  /** 目標總學分與它是怎麼決定的。 */
  creditTarget: { value: number; reason: string };
  prerequisitesAvailable: boolean;
  /**
   * 學生自己兩個條件互相矛盾的地方（例如指定必選的課排在他排除的星期）。
   *
   * 系統不替他裁決哪一邊才是真意，所以這些不是警告而是待他決定的衝突。
   */
  preferenceConflicts: CandidateResult["preferenceConflicts"];
  /** Plan B 保留給發展方向的學分。0 代表學生沒有選方向。 */
  careerQuotaCredits: number;
  /** 產生後因為驗證沒過而被丟掉的方案。空陣列是正常情況。 */
  rejected: RejectedPlan[];
};

// ---------------------------------------------------------------------------
// 目標學分
// ---------------------------------------------------------------------------

/**
 * 決定這份方案要排幾學分。
 *
 * 學生自己填的數字優先（§8 把它列為必填之一）。超出學則上下限時**不悄悄
 * 改掉它** —— 夾到合法區間並且回一句話說明為什麼，因為「系統把我填的 30
 * 改成 25」如果沒有說明，學生會以為自己填錯了。
 */
export function resolveCreditTarget(
  preferences: PlanningPreferences,
  limit: CreditLimit | null,
): { value: number; reason: string } {
  const min = limit?.minCredits ?? 0;
  const max = limit?.maxCredits ?? 25;

  if (preferences.desiredCredits !== null) {
    const wanted = preferences.desiredCredits;
    if (limit && wanted > max) {
      return {
        value: max,
        reason: `你填的是 ${wanted} 學分，但 ${preferences.currentGrade} 年級的學則上限是 ${max} 學分，所以照 ${max} 排。要超修需要資格與核可。`,
      };
    }
    if (limit && wanted < min) {
      return {
        value: wanted,
        reason: `你填的是 ${wanted} 學分，低於學則下限 ${min} 學分。方案照你填的排，但會標示低於下限。`,
      };
    }
    return { value: wanted, reason: `照你填的 ${wanted} 學分排。` };
  }

  const midpoint = Math.round((min + max) / 2);
  switch (preferences.workloadPreference) {
    case "light":
      return {
        value: min,
        reason: `你選了輕量負荷，所以照學則下限 ${min} 學分排。`,
      };
    case "heavy":
      return {
        value: max,
        reason: `你選了較重負荷，所以照學則上限 ${max} 學分排。`,
      };
    default:
      return {
        value: midpoint,
        reason: `你選了一般負荷，所以取學則上下限的中間值 ${midpoint} 學分。`,
      };
  }
}

function resolveStrategyCreditTarget(
  base: { value: number; reason: string },
  limit: CreditLimit | null,
  strategy: PlanStrategy,
): { value: number; reason: string } {
  if (strategy !== "lighter-load") return base;
  const value = Math.min(base.value, limit?.minCredits ?? base.value);
  return {
    value,
    reason: `依你設定的 ${base.value} 學分目標與目前學分限制，這份較低負荷方案以 ${value} 學分為目標。`,
  };
}

// ---------------------------------------------------------------------------
// 策略
// ---------------------------------------------------------------------------

/**
 * 策略只調整軟性分數與目標學分，**不放寬任何硬限制**。
 *
 * 三個方案的差別是「先補什麼」，不是「能不能選」。如果策略可以放寬硬限制，
 * 學生只要換一個 Plan 就能繞過衝堂或學分上限 —— 那會讓硬限制形同虛設。
 */
const STRATEGY_BONUS: Record<PlanStrategy, Partial<Record<string, number>>> = {
  "graduation-first": {},
  "career-balanced": { PROGRAM_REQUIRED: 30, CAREER_MATCH: 25, PROGRAM_LABEL: 10 },
  "lighter-load": {},
};

/**
 * Plan B 保留給發展方向的學分比例。
 *
 * **為什麼不是只靠加權。** 一門被報表點名的必修未修會同時拿到
 * UNTAKEN_REQUIRED(50) ＋ DEPT_REQUIRED(20) ＋ CATEGORY_GAP(12) ＋
 * GRADE_MATCH(8)＝90 分，而一門符合發展方向的選修加上 Plan B 的
 * 加權也只有 55 分。結果是加權再怎麼調都改不了選課結果，Plan B 會
 * 永遠等於 Plan A，然後被去重拿掉 —— 學生只會看到一個方案。
 *
 * 把權重調到能壓過必修更糟：那等於為了「兼顧興趣」而跳過必修。
 *
 * 所以 Plan B 的差異做在**額度**上，不是做在分數上：先用大約三分之一
 * 的目標學分填發展方向的課，剩下的照畢業缺口排。這個差異講得出來
 * （「Plan B 保留約 N 學分給你選的方向」），而且不會犧牲必修。
 *
 * 沒有選發展方向時額度是 0，Plan B 就會與 Plan A 相同並被去重 ——
 * 那是正確的：沒有方向就沒有「兼顧」可言，硬湊一個差異只是假的選擇。
 */
const CAREER_QUOTA_RATIO = 1 / 3;

/** 同一天已經有課時，再加一門課在同一天的小幅加分（減少到校天數）。 */
const SAME_DAY_BONUS = 3;

/**
 * 策略分數。
 *
 * **Plan C 刻意不改排序，只改目標學分。**
 *
 * 原本的寫法是把分數除以學分（「負荷低的時候每一學分都要值得」），
 * 用真實的 115-2 目錄一跑就看出那是錯的：一門 1 學分的實驗課拿到
 * 36/1＝36，而一門需要重修的 3 學分必修只有 76/3≈25，於是 Plan C
 * 把學生沒通過的必修丟掉、換成三門實驗課。
 *
 * 「較低負荷」的意思是**少修幾門**，不是**換一套優先順序**。
 * 優先順序一樣、目標學分較低，自然就會是 Plan A 的前幾門 ——
 * 那正是學生要的：「我這學期想輕一點，但該補的還是要補。」
 */
function strategyScore(
  candidate: CandidateCourse,
  strategy: PlanStrategy,
): number {
  const bonus = STRATEGY_BONUS[strategy];
  let score = candidate.score;
  for (const tag of candidate.requirementTags) {
    score += bonus[tag] ?? 0;
  }
  return score;
}

// ---------------------------------------------------------------------------
// 貪心選課
// ---------------------------------------------------------------------------

type Selected = {
  selection: PlanSelection[];
  credits: number;
  reasons: Map<string, string>;
};

/**
 * 貪心選課。
 *
 * 選課順序刻意分三輪，而不是單純按分數排：
 *
 *   1. 學生**鎖定**的班別。
 *   2. 學生**指定必選**的課號（preferredCourseCodes）。
 *   3. 其餘按策略分數補到目標學分。
 *
 * 前兩輪不受目標學分限制。理由：「我一定要修這門」是學生明示的條件，
 * 不是一個待排序的候選項。如果只靠加權，幾個畢業急迫性標籤疊起來
 * 就會蓋過它，結果是學生指定的課因為學分額度用完而落選 —— 那正是
 * §8 所說「不能由系統靜默修改規劃條件」。
 *
 * 但前兩輪仍然受**硬限制**約束：指定一門衝堂或已修過的課不會讓它變成
 * 合法。這一點與放寬限制是兩回事。
 */
function pickCourses(
  candidates: readonly CandidateCourse[],
  strategy: PlanStrategy,
  targetCredits: number,
  maxCredits: number,
  lockedIds: ReadonlySet<string>,
  careerQuotaCredits = 0,
): Selected {
  const selection: PlanSelection[] = [];
  const reasons = new Map<string, string>();
  const usedCodes = new Set<string>();
  const usedSlots = new Set<string>();
  const dayCount = new Map<number, number>();
  let credits = 0;

  const canTake = (candidate: CandidateCourse): boolean => {
    // 不能自動排入（學分不明、先修未滿足）—— §9.3 的硬限制。
    if (candidate.blockedReasons.length > 0) return false;
    // 同一門課只能一個班別。
    if (usedCodes.has(candidate.courseCode.toUpperCase())) return false;
    // 衝堂：只比對原始時間代碼（course-catalog/time-code.ts 的理由）。
    for (const code of candidate.scheduleCodes) {
      const slot = code.trim();
      if (slot && usedSlots.has(slot)) return false;
    }
    // 學分上限。
    if (credits + (candidate.credits ?? 0) > maxCredits) return false;
    return true;
  };

  const take = (candidate: CandidateCourse, locked: boolean, reason: string) => {
    selection.push({ offeringId: candidate.offeringId, locked });
    reasons.set(candidate.offeringId, reason);
    usedCodes.add(candidate.courseCode.toUpperCase());
    for (const code of candidate.scheduleCodes) {
      const slot = code.trim();
      if (slot) usedSlots.add(slot);
    }
    for (const meeting of candidate.meetings) {
      dayCount.set(meeting.weekday, (dayCount.get(meeting.weekday) ?? 0) + 1);
    }
    credits += candidate.credits ?? 0;
  };

  // 鎖定的課先放，而且不受目標學分限制 —— 學生鎖定的意思就是「不要動它」。
  // 仍然受硬限制約束：鎖定一門衝堂的課不會讓衝堂變成合法。
  for (const candidate of candidates) {
    if (!lockedIds.has(candidate.offeringId)) continue;
    if (!canTake(candidate)) continue;
    take(candidate, true, "你鎖定了這個班別，系統優先保留。");
  }

  // 學生指定必選的課號，同樣不受目標學分限制。同一門課有多個班別時
  // 取排序最前面的那一個（排序鍵是確定的，所以結果可重現）。
  for (const candidate of candidates) {
    if (lockedIds.has(candidate.offeringId)) continue;
    if (!candidate.requirementTags.includes("STUDENT_PREFERRED")) continue;
    if (!canTake(candidate)) continue;
    take(candidate, false, "依你的必選清單優先安排可用班別。");
  }

  // 發展方向的保留額度（只有 Plan B 會傳非 0 的值）。
  //
  // 兩個標籤都算：學程必修與學程選修都算在那個學程的學分裡。只收
  // CAREER_MATCH 的話，額度會被選修填滿而把真正擋住學程的必修擠掉。
  // 排序讓學程必修先進（PROGRAM_REQUIRED 的權重與加權都比較高）。
  if (careerQuotaCredits > 0) {
    const careerCandidates = candidates
      .filter(
        (candidate) =>
          !usedCodes.has(candidate.courseCode.toUpperCase()) &&
          (candidate.requirementTags.includes("PROGRAM_REQUIRED") ||
            candidate.requirementTags.includes("CAREER_MATCH")),
      )
      .sort(
        (a, b) =>
          strategyScore(b, strategy) - strategyScore(a, strategy) ||
          a.courseCode.localeCompare(b.courseCode),
      );

    for (const candidate of careerCandidates) {
      if (credits >= careerQuotaCredits) break;
      if (!canTake(candidate)) continue;
      take(candidate, false, "在發展方向優先安排的階段入選。");
    }
  }

  // 其餘按策略分數貪心取，直到達到目標學分。
  const rest = candidates.filter(
    (candidate) =>
      !lockedIds.has(candidate.offeringId) &&
      !usedCodes.has(candidate.courseCode.toUpperCase()),
  );

  while (credits < targetCredits) {
    let best: CandidateCourse | null = null;
    let bestScore = -Infinity;

    for (const candidate of rest) {
      if (!canTake(candidate)) continue;

      let score = strategyScore(candidate, strategy);
      // 集中度：同一天已經有課時小幅加分。權重刻意很小，不會蓋過必修。
      const sameDay = candidate.meetings.some((meeting) =>
        dayCount.has(meeting.weekday),
      );
      if (sameDay) score += SAME_DAY_BONUS;

      if (
        score > bestScore ||
        (score === bestScore &&
          best !== null &&
          candidate.courseCode.localeCompare(best.courseCode) < 0)
      ) {
        best = candidate;
        bestScore = score;
      }
    }

    if (!best) break;
    const sameDay = best.meetings.some((meeting) => dayCount.has(meeting.weekday));
    take(
      best,
      false,
      "依目前的修課需求及偏好排序入選。" +
        (sameDay ? "與當時已安排的課有共同上課日，因此獲得集中上課的小幅加分。" : ""),
    );
    const index = rest.indexOf(best);
    if (index >= 0) rest.splice(index, 1);
  }

  return { selection, credits, reasons };
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

const PLAN_DEFINITIONS: Array<{
  strategy: PlanStrategy;
  label: string;
}> = [
  { strategy: "graduation-first", label: "Plan A — 優先補足畢業條件" },
  { strategy: "career-balanced", label: "Plan B — 兼顧發展方向" },
  { strategy: "lighter-load", label: "Plan C — 較低負荷" },
];

export function generateCoursePlans(
  input: GeneratePlansInput,
): GeneratePlansResult {
  const now = input.now ?? Date.now();
  const { preferences, profile, summary } = input;
  const semester = preferences.targetSemester;

  const offerings = listOfferings(semester);
  const catalogStatus = getCatalogStatus(semester, now);
  const creditLimit = findCreditLimit(preferences.currentGrade);

  // --- 先修規則：有沒有資料與滿不滿足是兩件事（prerequisites.ts 的註解） ---
  const scope = ruleScope(DEPARTMENT_CODE, semester);
  const rulesAvailable = hasPrerequisiteData(scope);
  const storedRules = rulesAvailable
    ? listPrerequisiteRules(
        scope,
        offerings.map((offering) => offering.courseCode),
      )
    : [];
  const checks = rulesAvailable
    ? checkPrerequisites(summary, toPrerequisiteRules(storedRules))
    : [];

  const candidateResult = generateCandidates({
    offerings,
    profile,
    summary,
    preferences,
    prerequisites: { rulesAvailable, checks },
  });

  const context: PlanningContext = {
    targetSemester: semester,
    profile,
    summary,
    preferences,
    prerequisites: { rulesAvailable, checks, scope },
    catalogStatus,
    creditLimit,
    candidatesById: new Map(
      candidateResult.candidates.map((candidate) => [
        candidate.offeringId,
        candidate,
      ]),
    ),
  };

  const creditTarget = resolveCreditTarget(preferences, creditLimit);
  // 「尚未決定」不是一個方向，所以它不觸發 Plan B 的保留額度。
  const hasCareerDirection = preferences.careerGoals.some(
    (goal) => goal !== "undecided",
  );
  const lockedIds = new Set(input.lockedOfferingIds ?? []);
  const maxCredits = creditLimit?.maxCredits ?? creditTarget.value;

  const plans: CoursePlan[] = [];
  const rejected: RejectedPlan[] = [];
  const seenSignatures = new Set<string>();

  for (const definition of PLAN_DEFINITIONS) {
    const strategyTarget = resolveStrategyCreditTarget(creditTarget, creditLimit, definition.strategy);
    const target = strategyTarget.value;
    const careerQuotaCredits = definition.strategy === "career-balanced" && hasCareerDirection
      ? Math.round(target * CAREER_QUOTA_RATIO)
      : 0;

    const picked = pickCourses(
      candidateResult.candidates,
      definition.strategy,
      target,
      maxCredits,
      lockedIds,
      careerQuotaCredits,
    );

    if (picked.selection.length === 0) continue;

    // 兩個策略排出同一組課時只留第一個 —— 給學生兩個一模一樣的
    // 「Plan A／Plan B」只會讓他以為系統壞了。
    const signature = picked.selection
      .map((entry) => entry.offeringId)
      .sort()
      .join("|");
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);

    const plan = validateCoursePlan({
      planId: randomUUID(),
      workspaceId: input.workspaceId,
      version: input.version,
      label: definition.label,
      strategy: definition.strategy,
      selection: picked.selection,
      context,
      creditTarget: strategyTarget,
      generation: {
        careerQuotaCredits,
        selectionReasons: picked.reasons,
      },
      now,
    });

    // §9.5：驗證失敗不得送到前端。自動產生的方案走到這裡還不過，
    // 代表硬限制在選課階段與驗證階段的判斷不一致 —— 那是程式的錯，
    // 不是學生的錯，所以把它擋下來並回報代碼，而不是靜默送出。
    if (!plan.validation.passed) {
      rejected.push({
        strategy: definition.strategy,
        label: definition.label,
        blockingCodes: plan.warnings
          .filter((warning) => warning.severity === "blocking")
          .map((warning) => warning.code),
      });
      continue;
    }

    plans.push(plan);
  }

  return {
    plans,
    candidates: candidateResult.candidates,
    excluded: candidateResult.excluded,
    categoryGaps: candidateResult.categoryGaps,
    creditLimit,
    creditTarget,
    prerequisitesAvailable: rulesAvailable,
    preferenceConflicts: candidateResult.preferenceConflicts,
    careerQuotaCredits: hasCareerDirection
      ? Math.round(creditTarget.value * CAREER_QUOTA_RATIO)
      : 0,
    rejected,
  };
}

/**
 * 學生手動修改後重新驗證（§12.2 的「每次變更後顯示重新驗證結果」）。
 *
 * 與自動產生共用 validateCoursePlan()，所以手動方案不會繞過任何檢查。
 * 這裡**不替學生修正**他的選擇 —— 衝堂就回衝堂，由他自己決定移除哪一門。
 */
export function revalidateSelection(input: {
  workspaceId: string;
  planId: string;
  version: number;
  label: string;
  strategy: PlanStrategy;
  selection: readonly PlanSelection[];
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  preferences: PlanningPreferences;
  previousPlan?: CoursePlan;
  now?: number;
}): CoursePlan {
  const now = input.now ?? Date.now();
  const semester = input.preferences.targetSemester;
  const creditLimit = findCreditLimit(input.preferences.currentGrade);
  const offerings = listOfferings(semester);
  const scope = ruleScope(DEPARTMENT_CODE, semester);
  const rulesAvailable = hasPrerequisiteData(scope);
  const checks = rulesAvailable
    ? checkPrerequisites(
        input.summary,
        toPrerequisiteRules(
          listPrerequisiteRules(
            scope,
            offerings.map((offering) => offering.courseCode),
          ),
        ),
      )
    : [];

  const candidateResult = generateCandidates({
    offerings,
    profile: input.profile,
    summary: input.summary,
    preferences: input.preferences,
    prerequisites: { rulesAvailable, checks },
  });

  return validateCoursePlan({
    planId: input.planId,
    workspaceId: input.workspaceId,
    version: input.version,
    label: input.label,
    strategy: input.strategy,
    selection: input.selection,
    previousPlan: input.previousPlan,
    creditTarget: resolveStrategyCreditTarget(
      resolveCreditTarget(input.preferences, creditLimit),
      creditLimit,
      input.strategy,
    ),
    context: {
      targetSemester: semester,
      profile: input.profile,
      summary: input.summary,
      preferences: input.preferences,
      prerequisites: { rulesAvailable, checks, scope },
      catalogStatus: getCatalogStatus(semester, now),
      creditLimit,
      candidatesById: new Map(
        candidateResult.candidates.map((candidate) => [
          candidate.offeringId,
          candidate,
        ]),
      ),
    },
    now,
  });
}
