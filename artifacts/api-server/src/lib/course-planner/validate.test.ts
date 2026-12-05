/**
 * validateCoursePlan() 的測試。
 *
 * 這一支是整個規劃器的單一出口：自動產生與學生手動修改都走它。
 * 所以這裡測的是驗收標準裡「規劃正確性」那一整節 ——
 * 每門課都真的開在目標學期、不重複推薦已修過的、總學分正確、沒有衝堂、
 * 沒有正式先修規則時顯示無法確認。
 *
 * 另外測一件 §11 的安全規則：**方案欄位一律由後端從目錄覆寫。**
 * 輸入只有 offeringId 與 locked，所以沒有任何管道可以塞進一門
 * 「課名叫 X、學分 99」的假課。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog, listOfferings } from "../course-catalog/repository";
import { generateCandidates } from "./candidates";
import { findCreditLimit } from "./rules";
import { validateCoursePlan, type PlanningContext } from "./validate";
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
import type { StudentAcademicProfile } from "../student-records/types";
import type { CoursePlan } from "./types";
import type { PlanWarningCode } from "./warnings";

function build(
  offerings: CatalogOffering[],
  student: StudentAcademicProfile = profile(),
  prefOverrides: Parameters<typeof preferences>[1] = {},
) {
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const stored = listOfferings(semester);
  const prefs = preferences(semester, prefOverrides);
  const summary = summaryOf(student);

  const candidates = generateCandidates({
    offerings: stored,
    profile: student,
    summary,
    preferences: prefs,
    prerequisites: { rulesAvailable: false, checks: [] },
  });

  const context: PlanningContext = {
    targetSemester: semester,
    profile: student,
    summary,
    preferences: prefs,
    prerequisites: { rulesAvailable: false, checks: [], scope: `312:${semester}` },
    catalogStatus: null,
    creditLimit: findCreditLimit(prefs.currentGrade),
    candidatesById: new Map(
      candidates.candidates.map((candidate) => [candidate.offeringId, candidate]),
    ),
  };

  const assemble = (ids: string[], locked: string[] = []): CoursePlan =>
    validateCoursePlan({
      planId: "plan-test",
      workspaceId: "ws-test",
      version: 1,
      label: "測試方案",
      strategy: "graduation-first",
      selection: ids.map((offeringId) => ({
        offeringId,
        locked: locked.includes(offeringId),
      })),
      context,
      now: Date.parse("2026-12-06T00:00:00Z"),
    });

  return { semester, stored, context, assemble };
}

function codes(plan: CoursePlan): PlanWarningCode[] {
  return plan.warnings.map((warning) => warning.code);
}

function blocking(plan: CoursePlan): PlanWarningCode[] {
  return plan.warnings
    .filter((warning) => warning.severity === "blocking")
    .map((warning) => warning.code);
}

// --- 不存在的課 ---------------------------------------------------------

test("目錄裡沒有的 offeringId 不會進方案，而且驗證不通過", () => {
  // §11：所有 offeringId 必須存在於結構化課程目錄。
  // 這是「LLM 無法新增資料庫不存在的課程或班別」唯一的真實防線。
  const { assemble } = build([offering({ courseCode: "TST101" })]);
  const plan = assemble(["115-2:FAKE999:A"]);

  assert.equal(plan.courses.length, 0);
  assert.ok(blocking(plan).includes("OFFERING_NOT_FOUND"));
  assert.equal(plan.validation.passed, false);
});

test("別的學期的班別不會被排進目標學期", () => {
  const first = build([offering({ courseCode: "TST101" })]);
  const second = build([offering({ courseCode: "TST102" })]);
  const plan = second.assemble([first.stored[0]!.id]);

  assert.equal(plan.courses.length, 0);
  assert.ok(blocking(plan).includes("SEMESTER_MISMATCH"));
});

// --- 欄位由後端覆寫 -----------------------------------------------------

test("課名、學分、班別與時間全部來自目錄", () => {
  const { stored, assemble } = build([
    offering({
      courseCode: "TST101",
      courseName: "目錄裡的真名",
      credits: 2,
      classCode: "B",
      scheduleCodes: ["205", "206"],
    }),
  ]);
  const plan = assemble([stored[0]!.id]);
  const planned = plan.courses[0]!;

  assert.equal(planned.courseName, "目錄裡的真名");
  assert.equal(planned.credits, 2);
  assert.equal(planned.classCode, "B");
  assert.deepEqual(planned.scheduleCodes, ["205", "206"]);
  assert.deepEqual(
    planned.meetings.map((meeting) => meeting.rawCode),
    ["205", "206"],
  );
  assert.equal(plan.totalCredits, 2);
});

// --- 重複與已修過 -------------------------------------------------------

test("同一門課的兩個班別同時進方案會被擋下", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", classCode: "A", scheduleCodes: ["102"] }),
    offering({ courseCode: "TST101", classCode: "B", scheduleCodes: ["302"] }),
  ]);
  const plan = assemble(stored.map((item) => item.id));

  assert.ok(blocking(plan).includes("DUPLICATE_COURSE"));
  assert.equal(plan.validation.passed, false);
});

test("手動塞進已通過的課會被擋下", () => {
  // 候選階段已經排除它了，所以這條路只會在學生自己加的時候走到 ——
  // 必須擋，不能靠前端不給加。
  const student = profile([
    course({ courseCode: "TST101", status: "passed", credits: 3 }),
  ]);
  const { stored, assemble } = build([offering({ courseCode: "TST101" })], student);
  const plan = assemble([stored[0]!.id]);

  assert.ok(blocking(plan).includes("ALREADY_COMPLETED"));
  assert.ok(plan.courses[0]!.warnings.includes("ALREADY_COMPLETED"));
});

test("手動塞進本學期還在修的課只是警告，不是擋下", () => {
  const student = profile([
    course({ courseCode: "TST101", status: "inProgress", grade: null }),
  ]);
  const { stored, assemble } = build([offering({ courseCode: "TST101" })], student);
  const plan = assemble([stored[0]!.id]);

  assert.ok(codes(plan).includes("IN_PROGRESS_COURSE"));
  assert.ok(!blocking(plan).includes("IN_PROGRESS_COURSE"));
});

test("手動塞進自己列為不想選的課會被擋下", () => {
  const { stored, assemble } = build(
    [offering({ courseCode: "TST101" })],
    profile(),
    { avoidedCourseCodes: ["TST101"] },
  );
  const plan = assemble([stored[0]!.id]);
  assert.ok(blocking(plan).includes("AVOIDED_COURSE"));
});

// --- 衝堂 ---------------------------------------------------------------

test("時間代碼相同的兩門課判定衝堂，兩門都標上", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: ["108", "109"] }),
    offering({ courseCode: "TST102", scheduleCodes: ["109", "110"] }),
  ]);
  const plan = assemble(stored.map((item) => item.id));

  assert.ok(blocking(plan).includes("SCHEDULE_CONFLICT"));
  const conflict = plan.warnings.find(
    (warning) => warning.code === "SCHEDULE_CONFLICT",
  );
  assert.deepEqual(conflict?.courseCodes, ["TST101", "TST102"]);
  for (const planned of plan.courses) {
    assert.ok(planned.warnings.includes("SCHEDULE_CONFLICT"));
  }
});

test("沒有時間代碼的課不參與衝堂判斷，而且不會因此擋住方案", () => {
  // EEB332 畢業專題就是這一種，而它是畢業條件之一。
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: [] }),
    offering({ courseCode: "TST102", scheduleCodes: [] }),
  ]);
  const plan = assemble(stored.map((item) => item.id));

  assert.ok(!codes(plan).includes("SCHEDULE_CONFLICT"));
  assert.ok(codes(plan).includes("SCHEDULE_UNKNOWN"));
  assert.ok(!blocking(plan).includes("SCHEDULE_UNKNOWN"));
});

test("無法解讀的時間代碼會被標示，時間不可當作已知", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: ["108", "9X9"] }),
  ]);
  const plan = assemble([stored[0]!.id]);
  assert.ok(codes(plan).includes("SCHEDULE_UNPARSED"));
});

// --- 學分 ---------------------------------------------------------------

test("學分不明會讓方案不通過：無法驗證的上限等於沒有上限", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", credits: null }),
  ]);
  const plan = assemble([stored[0]!.id]);

  assert.ok(blocking(plan).includes("CREDITS_UNKNOWN"));
  assert.equal(plan.validation.passed, false);
});

test("超過學則上限會被擋下，訊息寫出實際學分與上限", () => {
  const offerings = Array.from({ length: 10 }, (_, index) =>
    offering({
      courseCode: `TST1${String(index).padStart(2, "0")}`,
      credits: 3,
      scheduleCodes: [`1${String(index).padStart(2, "0")}`],
    }),
  );
  const { stored, assemble } = build(offerings);
  const plan = assemble(stored.map((item) => item.id));

  assert.equal(plan.totalCredits, 30);
  assert.ok(blocking(plan).includes("ABOVE_MAX_CREDITS"));
  const warning = plan.warnings.find(
    (item) => item.code === "ABOVE_MAX_CREDITS",
  );
  assert.match(warning?.message ?? "", /30/);
  assert.match(warning?.message ?? "", /25/);
  // 超修額度要被提到，但必須說明系統不能假設學生符合資格。
  assert.match(warning?.message ?? "", /不能假設/);
});

test("低於學則下限只是警告，方案仍然可以確認", () => {
  // 目錄只有本系開課，大四學生系上剩下的課很可能不到下限。
  // 擋死會讓那個學生完全無法使用規劃器，而他要的正是「還差幾學分」。
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", credits: 3 }),
  ]);
  const plan = assemble([stored[0]!.id]);

  assert.ok(codes(plan).includes("BELOW_MIN_CREDITS"));
  assert.ok(!blocking(plan).includes("BELOW_MIN_CREDITS"));
  assert.equal(plan.validation.passed, true);
  const warning = plan.warnings.find(
    (item) => item.code === "BELOW_MIN_CREDITS",
  );
  assert.match(warning?.message ?? "", /還差 13 學分/);
});

// --- 先修 ---------------------------------------------------------------

test("沒有經核對的先修規則時，每門課都標成尚待人工確認", () => {
  // §9.2 第 6 點。這不是「沒有先修條件」，是「查不到」——
  // 兩者對學生的後果完全不同。
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: ["102"] }),
    offering({ courseCode: "TST102", scheduleCodes: ["302"] }),
  ]);
  const plan = assemble(stored.map((item) => item.id));

  const warning = plan.warnings.find(
    (item) => item.code === "RULES_UNAVAILABLE",
  );
  assert.ok(warning);
  assert.equal(warning.severity, "warning");
  assert.deepEqual(warning.courseCodes, ["TST101", "TST102"]);
  assert.match(warning.message, /查不到/);
  for (const planned of plan.courses) {
    assert.ok(planned.warnings.includes("RULES_UNAVAILABLE"));
  }
  // 查不到不等於不能用，所以它不是 blocking。
  assert.equal(plan.validation.passed, true);
});

// --- 出處與未知 ---------------------------------------------------------

test("學分上下限的來源學期與目標學期不同時一定會說明", () => {
  const { stored, assemble } = build([offering({ courseCode: "TST101" })]);
  const plan = assemble([stored[0]!.id]);

  const warning = plan.warnings.find(
    (item) => item.code === "CREDIT_LIMIT_SOURCE",
  );
  assert.ok(warning);
  assert.equal(warning.severity, "info");
  assert.match(warning.message, /115-1/);
  assert.match(warning.message, /不能自動套用/);
});

test("missingData 一定包含目錄範圍限制與先修資料缺口", () => {
  const { stored, assemble } = build([offering({ courseCode: "TST101" })]);
  const plan = assemble([stored[0]!.id]);

  assert.ok(plan.missingData.some((text) => text.includes("通識")));
  assert.ok(plan.missingData.some((text) => text.includes("先修")));
  // 學程標籤不能被當成特色學程的完成證明。
  assert.ok(plan.missingData.some((text) => text.includes("特色學程")));
});

test("方案一定帶畢業條件、選課規定與開課目錄三個來源", () => {
  const { stored, assemble } = build([offering({ courseCode: "TST101" })]);
  const plan = assemble([stored[0]!.id]);
  const ids = plan.sources.map((source) => source.id);

  assert.ok(ids.includes("DEPT-GRAD"));
  assert.ok(ids.includes("DEPT-COURSE"));
  assert.ok(ids.some((id) => id.startsWith("COURSE-CATALOG-")));
});

test("警告依嚴重度排序，blocking 在最前面、info 在最後", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: ["108"] }),
    offering({ courseCode: "TST102", scheduleCodes: ["108"] }),
  ]);
  const plan = assemble(stored.map((item) => item.id));
  const order = { blocking: 0, warning: 1, info: 2 } as const;

  for (let index = 1; index < plan.warnings.length; index += 1) {
    assert.ok(
      order[plan.warnings[index - 1]!.severity] <=
        order[plan.warnings[index]!.severity],
      "警告順序必須是 blocking → warning → info",
    );
  }
});

test("rulesVersion 記下目錄雜湊與上下限來源，讓舊方案看得出用什麼規則算的", () => {
  const { semester, stored, assemble } = build([offering({ courseCode: "TST101" })]);
  const plan = assemble([stored[0]!.id]);

  assert.match(plan.validation.rulesVersion, new RegExp(`catalog:${semester}`));
  assert.match(plan.validation.rulesVersion, /limits:115-1/);
  assert.match(plan.validation.rulesVersion, /prereq:unavailable/);
});

test("鎖定旗標會保留下來", () => {
  const { stored, assemble } = build([
    offering({ courseCode: "TST101", scheduleCodes: ["102"] }),
    offering({ courseCode: "TST102", scheduleCodes: ["302"] }),
  ]);
  const plan = assemble(
    stored.map((item) => item.id),
    [stored[0]!.id],
  );

  assert.equal(plan.courses[0]!.locked, true);
  assert.equal(plan.courses[1]!.locked, false);
});

test("手動加入的課會註明它不是系統推薦的", () => {
  // 推薦理由是程式寫的句子。手動加的課沒有那些句子，不可以
  // 留一句空的「推薦原因」讓學生以為系統認可這個選擇。
  const student = profile([
    course({ courseCode: "TST101", status: "passed", credits: 3 }),
  ]);
  const { stored, assemble } = build([offering({ courseCode: "TST101" })], student);
  const plan = assemble([stored[0]!.id]);

  assert.match(plan.courses[0]!.reason, /手動加入/);
  assert.deepEqual(plan.courses[0]!.requirementTags, []);
});
