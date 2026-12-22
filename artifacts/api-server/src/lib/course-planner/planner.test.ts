/**
 * 確定性規劃器的端到端測試。
 *
 * 對應 §16「規劃正確性」那一整節。最重要的三項：
 *
 *   1. 自動產生的方案**全部**通過驗證（§9.5：驗證失敗不得送到前端）。
 *   2. 同一份輸入永遠得到同一份輸出。
 *   3. 學生明示的條件（指定必選、鎖定）不會被系統的判斷蓋過。
 *
 * 另外測一件容易被忽略的事：沒有開課資料時要安靜地回空方案，
 * 不是丟錯 —— 學生選到一個還沒匯入目錄的學期是正常操作。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog } from "../course-catalog/repository";
import {
  generateCoursePlans,
  resolveCreditTarget,
  revalidateSelection,
} from "./planner";
import { findCreditLimit } from "./rules";
import {
  catalog,
  course,
  freshSemester,
  offering,
  preferences,
  profile,
  summaryOf,
} from "./test-fixtures";
import type { CatalogOffering } from "../course-catalog/types";
import type { PlanningPreferences } from "./types";
import type { StudentAcademicProfile } from "../student-records/types";

/** 產生 n 門互不衝堂的課：每門課各佔一個獨立的時間代碼。 */
function spread(count: number, overrides: Partial<CatalogOffering> = {}) {
  return Array.from({ length: count }, (_, index) => {
    const weekday = (index % 5) + 1;
    const period = Math.floor(index / 5) + 2;
    return offering({
      courseCode: `TST${String(200 + index)}`,
      courseName: `測試課程 ${index}`,
      scheduleCodes: [`${weekday}${String(period).padStart(2, "0")}`],
      credits: 3,
      ...overrides,
    });
  });
}

function plan(
  offerings: CatalogOffering[],
  student: StudentAcademicProfile = profile(),
  prefOverrides: Partial<PlanningPreferences> = {},
  lockedOfferingIds: string[] = [],
) {
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const prefs = preferences(semester, prefOverrides);
  return {
    semester,
    prefs,
    result: generateCoursePlans({
      workspaceId: "ws-plan",
      profile: student,
      summary: summaryOf(student),
      preferences: prefs,
      lockedOfferingIds,
      version: 1,
      now: Date.parse("2026-12-06T00:00:00Z"),
    }),
  };
}

// --- 目標學分 -----------------------------------------------------------

test("學生填的學分優先；超過上限時夾住並說明原因", () => {
  const limit = findCreditLimit(2);
  const target = resolveCreditTarget(
    preferences("115-2", { currentGrade: 2, desiredCredits: 30 }),
    limit,
  );
  assert.equal(target.value, 25);
  // 不能悄悄改掉學生填的數字 —— 沒有說明的話他會以為自己填錯了。
  assert.match(target.reason, /30/);
  assert.match(target.reason, /25/);
});

test("低於下限時照學生填的排，但會說明會被標示", () => {
  const target = resolveCreditTarget(
    preferences("115-2", { currentGrade: 2, desiredCredits: 12 }),
    findCreditLimit(2),
  );
  assert.equal(target.value, 12);
  assert.match(target.reason, /低於學則下限/);
});

test("沒填學分時由負荷偏好決定：輕量取下限、較重取上限", () => {
  const limit = findCreditLimit(2);
  assert.equal(
    resolveCreditTarget(
      preferences("115-2", { workloadPreference: "light" }),
      limit,
    ).value,
    16,
  );
  assert.equal(
    resolveCreditTarget(
      preferences("115-2", { workloadPreference: "heavy" }),
      limit,
    ).value,
    25,
  );
  assert.equal(
    resolveCreditTarget(
      preferences("115-2", { workloadPreference: "balanced" }),
      limit,
    ).value,
    21,
  );
});

// --- 基本產出 -----------------------------------------------------------

test("自動產生的每一份方案都通過驗證，而且沒有被丟掉的方案", () => {
  const { result } = plan(spread(12));

  assert.ok(result.plans.length > 0, "應該至少產生一份方案");
  for (const item of result.plans) {
    assert.equal(
      item.validation.passed,
      true,
      `${item.label} 沒通過驗證：${item.warnings
        .filter((warning) => warning.severity === "blocking")
        .map((warning) => warning.code)
        .join("、")}`,
    );
  }
  // rejected 非空代表選課階段與驗證階段對硬限制的判斷不一致 —— 那是程式的錯。
  assert.deepEqual(result.rejected, []);
});

test("方案裡沒有衝堂，也沒有重複的課號", () => {
  const { result } = plan(spread(12));

  for (const item of result.plans) {
    const slots = new Set<string>();
    const courseCodes = new Set<string>();
    for (const planned of item.courses) {
      assert.ok(
        !courseCodes.has(planned.courseCode),
        `${planned.courseCode} 在同一份方案裡出現兩次`,
      );
      courseCodes.add(planned.courseCode);
      for (const code of planned.scheduleCodes) {
        assert.ok(!slots.has(code), `時間代碼 ${code} 被排了兩次`);
        slots.add(code);
      }
    }
  }
});

test("總學分不超過學則上限", () => {
  const { result } = plan(spread(20));
  for (const item of result.plans) {
    assert.ok(
      item.totalCredits <= 25,
      `${item.label} 總學分 ${item.totalCredits} 超過上限`,
    );
  }
});

test("總學分等於每門課學分的加總", () => {
  const { result } = plan(spread(10));
  for (const item of result.plans) {
    const sum = item.courses.reduce(
      (total, planned) => total + (planned.credits ?? 0),
      0,
    );
    assert.equal(item.totalCredits, sum);
  }
});

// --- 優先順序 -----------------------------------------------------------

test("Plan A 會把報表點名的必修未修排進去", () => {
  const student = profile([], {
    untakenRequirements: [
      {
        courseCode: "TST205",
        courseName: "測試課程 5",
        courseType: "departmentRequired",
        credits: 3,
      },
    ],
  });
  const { result } = plan(spread(12), student);

  const planA = result.plans.find(
    (item) => item.strategy === "graduation-first",
  );
  assert.ok(planA);
  const target = planA.courses.find(
    (planned) => planned.courseCode === "TST205",
  );
  assert.ok(target, "必修未修的課應該出現在 Plan A");
  assert.ok(target.requirementTags.includes("UNTAKEN_REQUIRED"));
  assert.match(target.reason, /必修未修/);
  assert.match(target.reason, /排序入選/);
  assert.ok(planA.explanation?.some((reason) => reason.includes("畢業缺口")));
  assert.ok(planA.explanation?.some((reason) => reason.includes(target.courseName)));
  assert.ok(planA.explanation?.some((reason) => reason.includes("時間代碼")));
});

test("課表理由會區分集中時段、學分目標與手動新增的課程", () => {
  const student = profile();
  const { result, semester, prefs } = plan(
    [
      offering({ courseCode: "TST101", scheduleCodes: ["102"], credits: 3 }),
      offering({ courseCode: "TST102", scheduleCodes: ["103"], credits: 3 }),
      offering({ courseCode: "TST103", scheduleCodes: ["202"], credits: 3 }),
    ],
    student,
    { desiredCredits: 6 },
  );
  const original = result.plans[0]!;
  assert.equal(original.totalCredits, 6);
  assert.match(original.courses[1]!.reason, /集中上課/);
  assert.ok(original.explanation?.some((reason) => reason.includes("每週 1 天")));
  const modified = revalidateSelection({
    workspaceId: original.workspaceId,
    planId: original.planId,
    version: 2,
    label: original.label,
    strategy: original.strategy,
    previousPlan: original,
    selection: [
      { offeringId: original.courses[0]!.offeringId, locked: false },
      { offeringId: `${semester}:TST103:A`, locked: false },
    ],
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
  });
  assert.match(modified.courses[0]!.reason, /保留/);
  assert.equal(modified.courses[1]!.courseCode, "TST103");
  assert.match(modified.courses[1]!.reason, /手動加入/);
  assert.ok(modified.explanation?.some((reason) => reason.includes("每週 2 天")));
  assert.ok(modified.explanation?.every((reason) => !reason.includes("每週 1 天")));
});

test("學生指定的課一定會進方案，即使畢業急迫性比它高的課排滿了額度", () => {
  // 這是「加權不能用來保證必須成立的事」那個設計決定的驗證。
  // 十一門課都被報表點名為必修未修（權重最高），指定的那一門
  // 在純排序下會落在最後面 —— 但它必須入選。
  const urgent = spread(12).map((item, index) =>
    index === 11 ? item : { ...item, category: "系必修" },
  );
  const student = profile([], {
    untakenRequirements: urgent
      .slice(0, 11)
      .map((item) => ({
        courseCode: item.courseCode,
        courseName: item.courseName,
        courseType: "departmentRequired" as const,
        credits: 3,
      })),
  });

  const chosen = urgent[11]!.courseCode;
  const { result } = plan(urgent, student, { preferredCourseCodes: [chosen] });

  for (const item of result.plans) {
    assert.ok(
      item.courses.some((planned) => planned.courseCode === chosen),
      `${item.label} 沒有包含學生指定的 ${chosen}`,
    );
  }
});

test("鎖定的課在重新規劃後仍然在方案裡，而且還是鎖定狀態", () => {
  const offerings = spread(12);
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const prefs = preferences(semester);
  const student = profile();

  const first = generateCoursePlans({
    workspaceId: "ws-lock",
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
    version: 1,
  });
  const lockedId = first.plans[0]!.courses[0]!.offeringId;

  const second = generateCoursePlans({
    workspaceId: "ws-lock",
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
    lockedOfferingIds: [lockedId],
    version: 2,
  });

  for (const item of second.plans) {
    const kept = item.courses.find(
      (planned) => planned.offeringId === lockedId,
    );
    assert.ok(kept, `${item.label} 把鎖定的課換掉了`);
    assert.equal(kept.locked, true);
  }
});

// --- 策略差異 -----------------------------------------------------------

test("畢業缺口與發展方向互相競爭時，Plan B 真的會留學分給發展方向", () => {
  // 六門被報表點名的必修未修（權重最高）加六門符合發展方向的選修，
  // 額度只夠排七門。純靠加權的話必修會全部佔滿，Plan B 就會等於 Plan A。
  const required = spread(6).map((item) => ({ ...item, category: "系必修" }));
  const career = Array.from({ length: 6 }, (_, index) =>
    offering({
      courseCode: `TST3${String(10 + index)}`,
      courseName: `智慧資訊選修 ${index}`,
      scheduleCodes: [`${(index % 5) + 1}${String(Math.floor(index / 5) + 6).padStart(2, "0")}`],
      credits: 3,
      category: "選修",
      details: ["選課訊息： 智慧資訊學程選修；"],
    }),
  );
  const student = profile([], {
    untakenRequirements: required.map((item) => ({
      courseCode: item.courseCode,
      courseName: item.courseName,
      courseType: "departmentRequired" as const,
      credits: 3,
    })),
  });

  const { result } = plan([...required, ...career], student, {
    careerGoals: ["smart-info"],
  });

  const planA = result.plans.find((item) => item.strategy === "graduation-first");
  const planB = result.plans.find((item) => item.strategy === "career-balanced");
  assert.ok(planA, "應該有 Plan A");
  assert.ok(planB, "應該有 Plan B：有發展方向時它必須與 Plan A 不同");

  const countCareer = (courses: typeof planA.courses) =>
    courses.filter((planned) =>
      planned.requirementTags.includes("CAREER_MATCH"),
    ).length;

  assert.ok(
    countCareer(planB.courses) > countCareer(planA.courses),
    `Plan B 的發展方向課程數（${countCareer(planB.courses)}）應該多於 Plan A（${countCareer(planA.courses)}）`,
  );
  assert.ok(result.careerQuotaCredits > 0);
});

test("沒有選發展方向時不硬湊一個 Plan B", () => {
  // 沒有方向就沒有「兼顧」可言。湊一個假的差異只是讓學生在兩個
  // 其實一樣的方案之間做選擇。
  const { result } = plan(spread(12), profile(), { careerGoals: [] });
  assert.equal(result.careerQuotaCredits, 0);

  const undecided = plan(spread(12), profile(), { careerGoals: ["undecided"] });
  assert.equal(undecided.result.careerQuotaCredits, 0);
});

test("Plan C 的總學分不會高於其他方案", () => {
  const { result } = plan(spread(14));
  const planC = result.plans.find((item) => item.strategy === "lighter-load");
  if (!planC) return; // 與其他方案重複時會被去重，那是正常的

  for (const item of result.plans) {
    assert.ok(
      planC.totalCredits <= item.totalCredits,
      `Plan C（${planC.totalCredits}）不該比 ${item.label}（${item.totalCredits}）重`,
    );
  }
});

test("Plan C 不會為了湊低學分而丟掉急迫的課", () => {
  // 原本 lighter-load 用「分數 ÷ 學分」排序，結果一門 1 學分的課
  // 會壓過一門需要重修的 3 學分必修 —— 真實目錄一跑就露出來
  // （見 real-catalog.test.ts）。「較低負荷」是少修幾門，
  // 不是換一套優先順序。
  //
  // 課程總學分要明顯多於 Plan A 的目標（21），否則三個策略會全部排到
  // 同一組課而被去重，Plan C 就根本不存在。
  let slot = 0;
  const nextCode = () => {
    const weekday = (slot % 5) + 1;
    const period = Math.floor(slot / 5) + 2;
    slot += 1;
    return `${weekday}${String(period).padStart(2, "0")}`;
  };

  const urgent = offering({
    courseCode: "TST500",
    courseName: "需要重修的必修",
    category: "系必修",
    credits: 3,
    scheduleCodes: [nextCode()],
  });
  const smallFillers = Array.from({ length: 10 }, (_, index) =>
    offering({
      courseCode: `TST6${String(10 + index)}`,
      courseName: `一學分小課 ${index}`,
      credits: 1,
      scheduleCodes: [nextCode()],
    }),
  );
  const bigFillers = Array.from({ length: 6 }, (_, index) =>
    offering({
      courseCode: `TST7${String(10 + index)}`,
      courseName: `三學分選修 ${index}`,
      credits: 3,
      scheduleCodes: [nextCode()],
    }),
  );

  const student = profile([
    course({ courseCode: "TST500", status: "failed", grade: 30 }),
  ]);
  const { result } = plan([urgent, ...smallFillers, ...bigFillers], student);

  const planC = result.plans.find((item) => item.strategy === "lighter-load");
  const planA = result.plans.find((item) => item.strategy === "graduation-first");
  assert.ok(planA, "應該有 Plan A");
  assert.ok(planC, "應該有 Plan C（總學分足夠時它必須與 Plan A 不同）");
  assert.ok(
    planC.totalCredits < planA.totalCredits,
    `Plan C（${planC.totalCredits}）應該比 Plan A（${planA.totalCredits}）輕`,
  );
  assert.ok(
    planC.courses.some((planned) => planned.courseCode === "TST500"),
    "Plan C 不該為了每學分分數而丟掉需要重修的必修",
  );
});

test("學生指定的課被自己的時段設定排除時，回報成條件衝突而不是悄悄消失", () => {
  const { result } = plan(
    [
      offering({ courseCode: "TST700", scheduleCodes: ["503", "504"] }),
      ...spread(8),
    ],
    profile(),
    { preferredCourseCodes: ["TST700"], unavailableWeekdays: [5] },
  );

  assert.equal(result.preferenceConflicts.length, 1);
  assert.equal(result.preferenceConflicts[0]!.courseCode, "TST700");
  assert.match(result.preferenceConflicts[0]!.reason, /一定要修/);
});

test("沒有矛盾時 preferenceConflicts 是空的", () => {
  const { result } = plan(spread(8), profile(), {
    preferredCourseCodes: ["TST210"],
  });
  assert.deepEqual(result.preferenceConflicts, []);
});

test("兩個策略排出同一組課時只留一份，不給學生兩個一模一樣的方案", () => {
  // 只有三門課時三個策略必然選到同一組。
  const { result } = plan(spread(3));
  const signatures = result.plans.map((item) =>
    item.courses
      .map((planned) => planned.offeringId)
      .sort()
      .join("|"),
  );
  assert.equal(new Set(signatures).size, signatures.length);
});

// --- 確定性 -------------------------------------------------------------

test("同一份輸入跑兩次得到同一組課", () => {
  const offerings = spread(12);
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const prefs = preferences(semester);
  const student = profile();
  const input = {
    workspaceId: "ws-determinism",
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
    version: 1,
  };

  const signature = (result: ReturnType<typeof generateCoursePlans>) =>
    result.plans.map((item) => ({
      strategy: item.strategy,
      courses: item.courses.map((planned) => planned.offeringId).sort(),
      totalCredits: item.totalCredits,
    }));

  assert.deepEqual(
    signature(generateCoursePlans(input)),
    signature(generateCoursePlans(input)),
  );
});

// --- 缺資料 -------------------------------------------------------------

test("目標學期沒有開課資料時回空方案，不丟錯", () => {
  const student = profile();
  const result = generateCoursePlans({
    workspaceId: "ws-empty",
    profile: student,
    summary: summaryOf(student),
    preferences: preferences("799-1"),
    version: 1,
  });

  assert.deepEqual(result.plans, []);
  assert.deepEqual(result.candidates, []);
  assert.equal(result.prerequisitesAvailable, false);
});

test("先修規則永遠標示為不可用，直到有人核對匯入", () => {
  const { result } = plan(spread(6));
  assert.equal(result.prerequisitesAvailable, false);
});

test("回傳值包含候選清單、排除理由與類別差額", () => {
  const student = profile([
    course({ courseCode: "TST200", status: "passed", credits: 3 }),
  ]);
  const { result } = plan(spread(6), student);

  assert.ok(result.candidates.length > 0);
  assert.ok(
    result.excluded.some(
      (item) => item.courseCode === "TST200" && item.code === "ALREADY_COMPLETED",
    ),
  );
  assert.ok(result.categoryGaps.length > 0);
  assert.ok(result.creditLimit);
  assert.ok(result.creditTarget.reason.length > 0);
});

// --- 手動修改後重新驗證 -------------------------------------------------

test("學生自己加一門衝堂的課，重新驗證會擋下來", () => {
  const offerings = [
    offering({ courseCode: "TST401", scheduleCodes: ["108"], credits: 3 }),
    offering({ courseCode: "TST402", scheduleCodes: ["108"], credits: 3 }),
  ];
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const student = profile();

  const revalidated = revalidateSelection({
    workspaceId: "ws-modify",
    planId: "plan-modify",
    version: 3,
    label: "我改過的方案",
    strategy: "graduation-first",
    selection: [
      { offeringId: `${semester}:TST401:A`, locked: false },
      { offeringId: `${semester}:TST402:A`, locked: false },
    ],
    profile: student,
    summary: summaryOf(student),
    preferences: preferences(semester),
  });

  assert.equal(revalidated.validation.passed, false);
  assert.ok(
    revalidated.warnings.some(
      (warning) => warning.code === "SCHEDULE_CONFLICT",
    ),
  );
  // 不替學生修正 —— 兩門都留著，由他決定移除哪一門。
  assert.equal(revalidated.courses.length, 2);
  assert.equal(revalidated.version, 3);
});
