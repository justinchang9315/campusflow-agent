/**
 * 用 repo 裡**真實的 115-2 開課目錄**跑規劃器。
 *
 * 為什麼需要這一支，而不是靠合成課號的測試就好：
 * 這兩個 bug 是它抓出來的，合成資料全部漏掉（2026-12-06）。
 *
 *   1. **Plan C 把學生沒通過的必修丟掉。** 原本 lighter-load 用「分數 ÷ 學分」
 *      排序，於是一門 1 學分的實驗課（36/1＝36）壓過一門需要重修的 3 學分
 *      必修（76/3≈25）。合成測試裡每門課都是 3 學分，所以除法完全看不出問題。
 *   2. **學生指定必選的課被他自己的時段設定靜默排除。** EEB221 電機專題
 *      只開在星期五，而測試情境排除了星期五 —— 一門他親口說一定要修的課
 *      消失在折疊的「為什麼沒推薦」清單裡。合成測試的課號是均勻鋪在
 *      星期一到五的，不會撞到這種情況。
 *
 * 學生資料全部虛構；資料庫是 `:memory:`；不呼叫任何 API。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  importCatalogFromFile,
  listOfferings,
} from "../course-catalog/repository";
import { summarizeCredits } from "../student-records/calculate";
import { generateCoursePlans } from "./planner";
import type {
  CourseRecord,
  StudentAcademicProfile,
} from "../student-records/types";
import type { PlanningPreferences } from "./types";

const SEMESTER = "115-2";

/** 整個檔案共用一次匯入 —— 目錄是公開資料，不隨測試改變。 */
const imported = importCatalogFromFile(SEMESTER);

function record(
  courseCode: string,
  courseName: string,
  credits: number,
  status: CourseRecord["status"] = "passed",
): CourseRecord {
  return {
    academicYear: "114",
    semester: "1",
    courseCode,
    courseName,
    courseType: "departmentRequired",
    credits,
    grade: status === "passed" ? 80 : 40,
    status,
    department: "本系",
    remark: null,
  };
}

/** 虛構的大二學生：大一修過三門，微積分（二）沒過，訊號與系統還沒修。 */
function student(): StudentAcademicProfile {
  return {
    program: "電機工程學系乙組",
    entryYear: "114",
    records: [
      record("EEB118", "邏輯電路實驗", 1),
      record("EEB124", "普通物理實驗", 1),
      record("EEB110", "線性代數", 3),
      record("EEB102", "微積分（二）", 3, "failed"),
    ],
    untakenRequirements: [
      {
        courseCode: "EEB211",
        courseName: "訊號與系統",
        courseType: "departmentRequired",
        credits: 3,
      },
    ],
    auditFindings: [],
    officialEarnedCredits: 5,
    officialTotalRequired: 128,
    confirmedAt: new Date("2026-12-06T00:00:00Z").toISOString(),
    warnings: [],
  };
}

function preferences(
  overrides: Partial<PlanningPreferences> = {},
): PlanningPreferences {
  return {
    workspaceId: "ws-real",
    targetSemester: SEMESTER,
    currentGrade: 2,
    desiredCredits: null,
    workloadPreference: "balanced",
    careerGoals: ["smart-info"],
    unavailableWeekdays: [],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
    updatedAt: new Date("2026-12-06T00:00:00Z").toISOString(),
    ...overrides,
  };
}

function run(prefOverrides: Partial<PlanningPreferences> = {}) {
  const profile = student();
  return generateCoursePlans({
    workspaceId: "ws-real",
    profile,
    summary: summarizeCredits(profile),
    preferences: preferences(prefOverrides),
    version: 1,
    now: Date.parse("2026-12-06T00:00:00Z"),
  });
}

// --- 目錄本身 -----------------------------------------------------------

test("真實目錄匯入後的形狀與記載相符", () => {
  // §19.4 記的是 39 個課號、50 個班別、2 門沒有時間代碼、學分全部取得。
  // 這幾個數字若變了，表示目錄被重新抓過，方案的結論也要重新確認。
  assert.equal(imported.offeringCount, 50);
  assert.equal(imported.missingCreditCount, 0);
  assert.equal(imported.unscheduledOfferings.length, 2);
  assert.equal(imported.unparsedScheduleOfferings.length, 0);

  const offerings = listOfferings(SEMESTER);
  assert.equal(new Set(offerings.map((item) => item.courseCode)).size, 39);
});

// --- 核心不變量 ---------------------------------------------------------

test("真實目錄排出的每個方案都通過驗證，沒有衝堂與重複課號", () => {
  const result = run();
  assert.ok(result.plans.length >= 2, "應該排得出至少兩個不同的方案");
  assert.deepEqual(result.rejected, []);

  for (const plan of result.plans) {
    assert.equal(
      plan.validation.passed,
      true,
      `${plan.label}：${plan.warnings
        .filter((item) => item.severity === "blocking")
        .map((item) => item.code)
        .join("、")}`,
    );

    const slots = new Set<string>();
    const codes = new Set<string>();
    for (const course of plan.courses) {
      assert.ok(!codes.has(course.courseCode), `${plan.label} 重複排了 ${course.courseCode}`);
      codes.add(course.courseCode);
      for (const slot of course.scheduleCodes) {
        assert.ok(!slots.has(slot), `${plan.label} 時段 ${slot} 被排了兩次`);
        slots.add(slot);
      }
    }
    assert.ok(plan.totalCredits <= 25, `${plan.label} 超過學則上限`);
  }
});

test("已通過的課不會被重新排進任何方案", () => {
  const result = run();
  for (const plan of result.plans) {
    for (const passed of ["EEB118", "EEB124", "EEB110"]) {
      assert.ok(
        !plan.courses.some((course) => course.courseCode === passed),
        `${plan.label} 排了已通過的 ${passed}`,
      );
    }
  }
});

test("需要重修的必修出現在每一個方案裡，包含較低負荷的 Plan C", () => {
  // 這是 Plan C 原本的 bug：用「分數 ÷ 學分」排序時，1 學分的實驗課
  // 會壓過需要重修的 3 學分必修。「較低負荷」是少修幾門，
  // 不是換一套優先順序。
  const result = run();
  for (const plan of result.plans) {
    assert.ok(
      plan.courses.some((course) => course.courseCode === "EEB102"),
      `${plan.label} 沒有排進需要重修的 EEB102`,
    );
    assert.ok(
      plan.courses.some((course) => course.courseCode === "EEB211"),
      `${plan.label} 沒有排進必修未修的 EEB211`,
    );
  }

  const planC = result.plans.find((plan) => plan.strategy === "lighter-load");
  const planA = result.plans.find((plan) => plan.strategy === "graduation-first");
  assert.ok(planA && planC);
  assert.ok(
    planC.totalCredits <= planA.totalCredits,
    "Plan C 的學分不該高於 Plan A",
  );
});

test("畢業專題沒有時間代碼，排得進去而且標示不納入衝堂判斷", () => {
  const result = run();
  const planA = result.plans.find((plan) => plan.strategy === "graduation-first");
  assert.ok(planA);

  const project = planA.courses.find((course) => course.courseCode === "EEB332");
  assert.ok(project, "EEB332 畢業專題是系必修，應該排得進去");
  assert.equal(project.scheduleUnknown, true);
  assert.ok(project.warnings.includes("SCHEDULE_UNKNOWN"));
  assert.equal(planA.validation.passed, true);
});

// --- 學生自己的條件互相矛盾 ---------------------------------------------

test("指定必選的課被自己的時段設定排除時，會變成明確的條件衝突", () => {
  // EEB221 電機專題只開在星期五（代碼 503、504）。學生同時說
  // 「這門一定要修」和「星期五整天不排課」—— 系統不替他二選一，
  // 而是把矛盾推到他面前。放進折疊的「為什麼沒推薦」清單裡不夠：
  // 一門他親口說一定要修的課默默消失，正是 §8 禁止的靜默修改條件。
  const result = run({
    preferredCourseCodes: ["EEB221"],
    unavailableWeekdays: [5],
  });

  assert.equal(result.preferenceConflicts.length, 1);
  const conflict = result.preferenceConflicts[0]!;
  assert.equal(conflict.courseCode, "EEB221");
  assert.match(conflict.reason, /一定要修/);
  assert.match(conflict.reason, /排除的星期/);

  for (const plan of result.plans) {
    assert.ok(
      !plan.courses.some((course) => course.courseCode === "EEB221"),
      "星期五被排除時這門課不該被排進去",
    );
  }
});

test("沒有矛盾時，指定必選的課真的會進每一個方案", () => {
  const result = run({ preferredCourseCodes: ["EEB221"] });

  assert.deepEqual(result.preferenceConflicts, []);
  for (const plan of result.plans) {
    assert.ok(
      plan.courses.some((course) => course.courseCode === "EEB221"),
      `${plan.label} 沒有排進學生指定的 EEB221`,
    );
  }
});

test("排除星期五時，方案裡沒有任何星期五的課", () => {
  const result = run({ unavailableWeekdays: [5] });
  for (const plan of result.plans) {
    for (const course of plan.courses) {
      for (const code of course.scheduleCodes) {
        assert.ok(
          !code.trim().startsWith("5"),
          `${plan.label} 的 ${course.courseCode} 排在星期五（${code}）`,
        );
      }
    }
  }
});

// --- 發展方向 -----------------------------------------------------------

test("選了智慧資訊學程時，Plan B 真的把保留額度填滿學程課程，而且與 Plan A 不同", () => {
  // 這裡**不能**斷言「Plan B 的方向課程嚴格多於 Plan A」。
  // CAREER_MATCH 本來就在基礎分數裡，所以在真實目錄上，方向課程不與
  // 必修競爭時 Plan A 也會自然排進幾門 —— 兩邊同樣是 3 門是正常結果。
  //
  // 保留額度真正保證的是：Plan B 的方向課程學分不少於額度，而且兩個方案
  // 不會是同一組課。嚴格變多的那個情況（必修把額度佔滿時）由
  // planner.test.ts 用受控資料驗證。
  const result = run({ careerGoals: ["smart-info"] });
  const planA = result.plans.find((plan) => plan.strategy === "graduation-first");
  const planB = result.plans.find((plan) => plan.strategy === "career-balanced");
  assert.ok(planA && planB, "有選方向時 Plan B 必須與 Plan A 不同");
  assert.ok(result.careerQuotaCredits > 0);

  const careerCredits = (plan: typeof planA) =>
    plan.courses
      .filter(
        (course) =>
          course.requirementTags.includes("PROGRAM_REQUIRED") ||
          course.requirementTags.includes("CAREER_MATCH"),
      )
      .reduce((sum, course) => sum + (course.credits ?? 0), 0);

  assert.ok(
    careerCredits(planB) >= result.careerQuotaCredits,
    `Plan B 的方向課程只有 ${careerCredits(planB)} 學分，少於保留額度 ${result.careerQuotaCredits}`,
  );
  assert.ok(
    careerCredits(planB) >= careerCredits(planA),
    "Plan B 的方向課程學分不該少於 Plan A",
  );

  const signature = (plan: typeof planA) =>
    plan.courses.map((course) => course.offeringId).sort().join("|");
  assert.notEqual(
    signature(planA),
    signature(planB),
    "兩個方案一樣的話會被去重，不該同時出現",
  );
});

test("英語授課不會被當成學程標籤", () => {
  // EEB118 邏輯電路實驗掛的是「*英語授課」，那是授課語言不是學程。
  // 這個學生已經通過 EEB118，所以改看同樣只掛英語授課的 EEB222。
  const result = run();
  const candidate = result.candidates.find(
    (item) => item.courseCode === "EEB222",
  );
  assert.ok(candidate, "EEB222 雲端計算概論應該在候選裡");
  assert.deepEqual(candidate.labels, ["*英語授課"]);
  assert.ok(!candidate.requirementTags.includes("PROGRAM_LABEL"));
});

// --- 範圍限制 -----------------------------------------------------------

test("方案一定說明目錄只含本系開課，而且先修無法檢查", () => {
  const result = run();
  const planA = result.plans[0]!;

  assert.equal(result.prerequisitesAvailable, false);
  assert.ok(
    planA.warnings.some((item) => item.code === "RULES_UNAVAILABLE"),
  );
  assert.ok(
    planA.warnings.some((item) => item.code === "CATALOG_SCOPE"),
  );
  assert.ok(planA.missingData.some((text) => text.includes("通識")));
  // 學分上下限是依 115-1 公告整理的，目標是 115-2，所以一定要說明出處。
  assert.ok(
    planA.warnings.some((item) => item.code === "CREDIT_LIMIT_SOURCE"),
  );
});
