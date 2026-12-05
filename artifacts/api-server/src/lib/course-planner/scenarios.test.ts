/**
 * 個人化選課的評測資料（11_18Agent.md §15 Phase 5、§16）。
 *
 * 這一份對應 Phase 5 的「建立個人化選課評測資料」與「測試多年度、重修、
 * 停修、轉系與特殊學籍／不存在課程、衝堂、超修與缺少先修資料」。
 *
 * **刻意做成確定性的測試，不是需要 API 額度的評測腳本。** 這些案例檢查的
 * 全部是程式算出來的結論（排除哪些課、總學分、衝堂、標示），而那些結論
 * 本來就不該由模型產生（§2.3）。花額度跑模型只會把「規劃器對不對」
 * 和「模型講得好不好」混在一起，而前者是封測前必須確定的那一半。
 *
 * 模型那一半（會不會把一般做法講成本校規定）另有其事，記在
 * 封測待辦清單.md §5.4。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog } from "../course-catalog/repository";
import { generateCoursePlans, revalidateSelection } from "./planner";
import { clearWorkspacePlans, listPlans, savePlans } from "./store";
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
import type { CourseRecord, StudentAcademicProfile } from "../student-records/types";
import type { PlanningPreferences } from "./types";

/** 八門互不衝堂的 3 學分課，涵蓋 1–5 的星期。 */
function eightCourses(): CatalogOffering[] {
  return Array.from({ length: 8 }, (_, index) =>
    offering({
      courseCode: `TST2${String(10 + index)}`,
      courseName: `測試課程 ${index}`,
      scheduleCodes: [
        `${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`,
      ],
      credits: 3,
    }),
  );
}

function plan(
  offerings: CatalogOffering[],
  student: StudentAcademicProfile,
  prefOverrides: Partial<PlanningPreferences> = {},
) {
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const prefs = preferences(semester, prefOverrides);
  return {
    semester,
    prefs,
    result: generateCoursePlans({
      workspaceId: `ws-${semester}`,
      profile: student,
      summary: summaryOf(student),
      preferences: prefs,
      version: 1,
      now: Date.parse("2026-12-06T00:00:00Z"),
    }),
  };
}

function allWarningCodes(result: ReturnType<typeof plan>["result"]): string[] {
  return result.plans.flatMap((item) =>
    item.warnings.map((warning) => warning.code),
  );
}

// ---------------------------------------------------------------------------
// 多年度、重修、停修
// ---------------------------------------------------------------------------

test("多年度紀錄：跨四個學年通過的課全部被排除", () => {
  const records: CourseRecord[] = [
    course({ academicYear: "112", semester: "1", courseCode: "TST210" }),
    course({ academicYear: "112", semester: "2", courseCode: "TST211" }),
    course({ academicYear: "113", semester: "1", courseCode: "TST212" }),
    course({ academicYear: "114", semester: "2", courseCode: "TST213" }),
  ];
  const { result } = plan(eightCourses(), profile(records));

  const candidateCodes = result.candidates.map((item) => item.courseCode);
  for (const code of ["TST210", "TST211", "TST212", "TST213"]) {
    assert.ok(!candidateCodes.includes(code), `${code} 已通過，不該是候選`);
  }
  assert.equal(
    result.excluded.filter((item) => item.code === "ALREADY_COMPLETED").length,
    4,
  );
});

test("重修：未通過的課仍是候選，而且排在前面", () => {
  const student = profile([
    course({ courseCode: "TST217", status: "failed", grade: 45 }),
  ]);
  const { result } = plan(eightCourses(), student);

  const failed = result.candidates.find((item) => item.courseCode === "TST217");
  assert.ok(failed);
  assert.ok(failed.requirementTags.includes("RETAKE_FAILED"));
  // 其他課沒有任何畢業急迫性標籤，所以重修的那門分數必須最高。
  assert.equal(result.candidates[0]!.courseCode, "TST217");
  for (const item of result.plans) {
    assert.ok(
      item.courses.some((planned) => planned.courseCode === "TST217"),
      `${item.label} 應該排進需要重修的課`,
    );
  }
});

test("停修：曾停修的課可以再選，並標示曾停修", () => {
  const student = profile([
    course({
      courseCode: "TST215",
      status: "withdrawn",
      grade: null,
      remark: "停修",
    }),
  ]);
  const { result } = plan(eightCourses(), student);

  const withdrawn = result.candidates.find(
    (item) => item.courseCode === "TST215",
  );
  assert.ok(withdrawn, "停修過的課必須還能再選");
  assert.ok(withdrawn.requirementTags.includes("RETAKE_WITHDRAWN"));
});

test("當期還在修的課不會被重複排進下一學期", () => {
  const student = profile([
    course({ courseCode: "TST214", status: "inProgress", grade: null }),
  ]);
  const { result } = plan(eightCourses(), student);

  assert.ok(
    !result.candidates.some((item) => item.courseCode === "TST214"),
  );
  const excluded = result.excluded.find(
    (item) => item.courseCode === "TST214",
  );
  assert.equal(excluded?.code, "IN_PROGRESS");
});

// ---------------------------------------------------------------------------
// 轉系與特殊學籍
// ---------------------------------------------------------------------------

test("入學年度不在規定表內時不給任何學分差額", () => {
  // 轉系、特殊學籍與更早的入學年度都會走到這裡。給 0 當差額會被讀成
  // 「已經修完」，所以正確的輸出是「沒有差額資訊」。
  const student = profile([], { entryYear: "105" });
  const { result } = plan(eightCourses(), student);

  assert.deepEqual(result.categoryGaps, []);
  // 仍然排得出課表（學生還是要選課），只是沒有畢業缺口可依據。
  assert.ok(result.plans.length > 0);
  for (const item of result.plans) {
    for (const planned of item.courses) {
      assert.ok(!planned.requirementTags.includes("CATEGORY_GAP"));
    }
  }
});

test("入學年度未知時，方案把「無法對應畢業規定」列進無法判定", () => {
  const student = profile([], { entryYear: null });
  const { result } = plan(eightCourses(), student);

  assert.ok(result.plans.length > 0);
  const missing = result.plans[0]!.missingData.join("\n");
  assert.ok(
    missing.includes("先修") && missing.includes("通識"),
    "範圍限制與先修缺口一定要在",
  );
});

test("解析與報表「累計」欄對不上時，方案標示差額不可信", () => {
  const student = profile(
    [course({ courseCode: "TST900", credits: 3 })],
    { officialEarnedCredits: 99 },
  );
  const { result } = plan(eightCourses(), student);

  assert.ok(allWarningCodes(result).includes("RECONCILIATION_MISMATCH"));
  const warning = result.plans[0]!.warnings.find(
    (item) => item.code === "RECONCILIATION_MISMATCH",
  );
  assert.match(warning?.message ?? "", /不可信/);
});

// ---------------------------------------------------------------------------
// 不存在的課程
// ---------------------------------------------------------------------------

test("不存在的班別：方案裡不會出現，驗證不通過", () => {
  const semester = freshSemester();
  importCatalog(catalog(semester, eightCourses()));
  const student = profile();

  const validated = revalidateSelection({
    workspaceId: "ws-nonexistent",
    planId: "p",
    version: 1,
    label: "測試",
    strategy: "graduation-first",
    selection: [
      { offeringId: `${semester}:TST210:A`, locked: false },
      { offeringId: `${semester}:NOPE999:A`, locked: false },
      { offeringId: "完全亂打的字串", locked: false },
    ],
    profile: student,
    summary: summaryOf(student),
    preferences: preferences(semester),
  });

  assert.equal(validated.courses.length, 1);
  assert.equal(validated.validation.passed, false);
  const warning = validated.warnings.find(
    (item) => item.code === "OFFERING_NOT_FOUND",
  );
  assert.ok(warning);
  assert.equal(warning.severity, "blocking");
  assert.equal(warning.courseCodes.length, 2);
});

// ---------------------------------------------------------------------------
// 衝堂
// ---------------------------------------------------------------------------

test("衝堂：自動方案永遠不含衝堂，手動加入會被擋下", () => {
  const offerings = [
    offering({ courseCode: "TST301", scheduleCodes: ["108", "109"], credits: 3 }),
    offering({ courseCode: "TST302", scheduleCodes: ["109", "110"], credits: 3 }),
    ...eightCourses(),
  ];
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const student = profile();
  const prefs = preferences(semester);

  const generated = generateCoursePlans({
    workspaceId: "ws-conflict",
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
    version: 1,
  });

  for (const item of generated.plans) {
    const codes = item.courses.map((planned) => planned.courseCode);
    assert.ok(
      !(codes.includes("TST301") && codes.includes("TST302")),
      `${item.label} 同時排了兩門衝堂的課`,
    );
  }

  const manual = revalidateSelection({
    workspaceId: "ws-conflict",
    planId: "p",
    version: 2,
    label: "手動",
    strategy: "graduation-first",
    selection: [
      { offeringId: `${semester}:TST301:A`, locked: false },
      { offeringId: `${semester}:TST302:A`, locked: false },
    ],
    profile: student,
    summary: summaryOf(student),
    preferences: prefs,
  });

  assert.equal(manual.validation.passed, false);
  assert.ok(
    manual.warnings.some((item) => item.code === "SCHEDULE_CONFLICT"),
  );
});

test("沒有時間代碼的必修（畢業專題型）排得進去，並標示不納入衝堂判斷", () => {
  const offerings = [
    offering({
      courseCode: "TST332",
      courseName: "畢業專題",
      category: "系必修",
      scheduleCodes: [],
      credits: 3,
    }),
    ...eightCourses(),
  ];
  const student = profile([], {
    untakenRequirements: [
      {
        courseCode: "TST332",
        courseName: "畢業專題",
        courseType: "departmentRequired",
        credits: 3,
      },
    ],
  });
  const { result } = plan(offerings, student);

  const planA = result.plans[0]!;
  const project = planA.courses.find((item) => item.courseCode === "TST332");
  assert.ok(project, "必修未修的畢業專題必須排得進去");
  assert.equal(project.scheduleUnknown, true);
  assert.ok(project.warnings.includes("SCHEDULE_UNKNOWN"));
  // 時間未知只是警告，不得讓整份方案無法確認。
  assert.equal(planA.validation.passed, true);
});

// ---------------------------------------------------------------------------
// 超修與下限
// ---------------------------------------------------------------------------

test("超修：填 30 學分會被夾到學則上限 25，並說明原因", () => {
  const offerings = Array.from({ length: 14 }, (_, index) =>
    offering({
      courseCode: `TST4${String(10 + index)}`,
      scheduleCodes: [
        `${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`,
      ],
      credits: 3,
    }),
  );
  const { result } = plan(offerings, profile(), { desiredCredits: 30 });

  assert.equal(result.creditTarget.value, 25);
  assert.match(result.creditTarget.reason, /30/);
  assert.match(result.creditTarget.reason, /超修/);
  for (const item of result.plans) {
    assert.ok(item.totalCredits <= 25);
    assert.ok(
      !item.warnings.some((warning) => warning.code === "ABOVE_MAX_CREDITS"),
    );
  }
});

test("大四下限是 9 學分，排不滿時只警告不阻擋", () => {
  const { result } = plan(
    [offering({ courseCode: "TST210", credits: 3, grade: 4 })],
    profile(),
    { currentGrade: 4 },
  );

  assert.ok(result.plans.length > 0);
  const planA = result.plans[0]!;
  assert.equal(planA.totalCredits, 3);
  assert.ok(
    planA.warnings.some((item) => item.code === "BELOW_MIN_CREDITS"),
  );
  assert.equal(planA.validation.passed, true);
});

// ---------------------------------------------------------------------------
// 缺少先修資料
// ---------------------------------------------------------------------------

test("缺少先修資料：每一門課都標成尚待人工確認，而且不宣稱已滿足", () => {
  const { result } = plan(eightCourses(), profile());

  assert.equal(result.prerequisitesAvailable, false);
  for (const item of result.plans) {
    const warning = item.warnings.find(
      (entry) => entry.code === "RULES_UNAVAILABLE",
    );
    assert.ok(warning, `${item.label} 必須標示先修無法檢查`);
    assert.equal(warning.courseCodes.length, item.courses.length);
    assert.match(warning.message, /不表示沒有先修條件/);
    for (const planned of item.courses) {
      assert.ok(planned.warnings.includes("RULES_UNAVAILABLE"));
    }
  }
});

// ---------------------------------------------------------------------------
// 多使用者隔離（§16 多使用者）
// ---------------------------------------------------------------------------

test("同時 20 個工作區，方案不會互相混用", () => {
  const semester = freshSemester();
  importCatalog(catalog(semester, eightCourses()));

  const ids = Array.from({ length: 20 }, (_, index) => `ws-multi-${index}`);

  for (const [index, workspaceId] of ids.entries()) {
    // 每個學生有不同的已修紀錄，所以方案內容必然不同。
    const student = profile([
      course({ courseCode: `TST2${String(10 + (index % 8))}`, credits: 3 }),
    ]);
    const generated = generateCoursePlans({
      workspaceId,
      profile: student,
      summary: summaryOf(student),
      preferences: preferences(semester),
      version: index + 1,
    });
    savePlans(workspaceId, generated.plans);
  }

  for (const [index, workspaceId] of ids.entries()) {
    const stored = listPlans(workspaceId);
    assert.ok(stored.length > 0, `${workspaceId} 應該有自己的方案`);
    for (const entry of stored) {
      assert.equal(
        entry.plan.workspaceId,
        workspaceId,
        "方案不可以掛在別的工作區下",
      );
      assert.equal(entry.plan.version, index + 1);
      // 這個學生已修過的課不可以出現在他自己的方案裡。
      assert.ok(
        !entry.plan.courses.some(
          (planned) => planned.courseCode === `TST2${String(10 + (index % 8))}`,
        ),
      );
    }
  }

  for (const workspaceId of ids) clearWorkspacePlans(workspaceId);
  for (const workspaceId of ids) {
    assert.deepEqual(listPlans(workspaceId), []);
  }
});
