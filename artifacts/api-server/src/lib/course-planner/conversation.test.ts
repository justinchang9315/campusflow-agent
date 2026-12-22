/**
 * 把排課接進對話的測試。
 *
 * 起因是一個很具體的失敗（2026-12-06）：學生問
 * 「根據我的修課紀錄幫我預排下學期的課表然後生成圖片給我」，
 * 系統回答「我無法生成課表或圖片」—— 而它做得到。
 *
 * 所以第一組測試就是**回答不准說自己做不到**，而且每一種狀態都要給得出
 * 下一步要按哪裡。第二組測試的是狀態判斷本身。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog } from "../course-catalog/repository";
import {
  confirmStudentRecordPreview,
  createStudentRecordPreview,
} from "../student-records/session-store";
import { savePreferences } from "./preferences";
import { clearWorkspacePlans, listPlans } from "./store";
import {
  buildPlanningSnapshot,
  renderPlanningReply,
  type PlanningSnapshot,
} from "./conversation";
import { catalog, freshSemester, offering } from "./test-fixtures";
import type { CatalogOffering } from "../course-catalog/types";
import type { ParseResult } from "../student-records/types";

// ---------------------------------------------------------------------------
// 回答（純函式）
// ---------------------------------------------------------------------------

function snapshot(
  overrides: Partial<PlanningSnapshot> = {},
): PlanningSnapshot {
  return {
    stage: "NO_RECORD",
    workspaceId: null,
    targetSemester: null,
    availableSemesters: ["115-2"],
    plans: [],
    generatedNow: false,
    conflicts: [],
    ...overrides,
  };
}

const ALL_STAGES: PlanningSnapshot[] = [
  snapshot(),
  snapshot({ stage: "NEEDS_PREFERENCES", workspaceId: "ws-1" }),
  snapshot({
    stage: "NO_CATALOG",
    workspaceId: "ws-1",
    targetSemester: "116-1",
  }),
  snapshot({
    stage: "READY",
    workspaceId: "ws-1",
    targetSemester: "115-2",
    generatedNow: true,
    plans: [
      {
        planId: "p1",
        label: "Plan A — 優先補足畢業條件",
        strategy: "graduation-first",
        totalCredits: 21,
        courseCount: 7,
        passed: true,
        explanation: ["以畢業缺口為主要排序依據。", "目前共 21 學分，達到這份方案的目標。"],
        highlights: [
          { courseCode: "EEB211", courseName: "訊號與系統", credits: 3, reason: "報表的必修未修有列這門課。" },
        ],
      },
    ],
  }),
];

test("每一種狀態的回答都不說自己做不到排課", () => {
  // 這是整件事的起因。原本的回答是「我無法生成課表或圖片」。
  for (const state of ALL_STAGES) {
    const reply = renderPlanningReply(state);
    assert.ok(
      !/我無法(生成|產生|提供)?課表/.test(reply.answer),
      `${state.stage} 的回答不該說自己不會排課表：${reply.answer.slice(0, 60)}`,
    );
  }
});

test("每一種狀態都給得出下一步要按哪裡", () => {
  // 使用者不會知道「上傳 → 預覽 → 確認 → 開始規劃選課 → 填條件 → 產生方案」
  // 這條路徑。所以每個狀態都必須附一顆按鈕。
  for (const state of ALL_STAGES) {
    const reply = renderPlanningReply(state);
    const actions = reply.visual.actions ?? [];
    assert.ok(actions.length > 0, `${state.stage} 沒有下一步按鈕`);
    for (const action of actions) {
      assert.ok(
        action.href.startsWith("/") || action.href.startsWith("#"),
        `${state.stage} 的 href 不是站內路徑：${action.href}`,
      );
      assert.ok(action.label.length > 0);
    }
  }
});

test("圖片這件事說明清楚，但不停在拒絕", () => {
  // 學生要的是一張看得懂的課表，圖片只是他想到的載體。
  for (const state of ALL_STAGES) {
    const reply = renderPlanningReply(state);
    if (state.stage === "NO_CATALOG") continue; // 這個狀態的重點是學期，不是圖片
    assert.ok(
      reply.answer.includes("圖片"),
      `${state.stage} 應該說明為什麼不是圖片`,
    );
    assert.ok(
      reply.answer.includes("可以點") || reply.answer.includes("可以改"),
      `${state.stage} 應該說明互動課表比圖片多了什麼`,
    );
  }
});

test("沒有修課紀錄時，按鈕是開啟上傳對話框", () => {
  const reply = renderPlanningReply(snapshot());
  assert.equal(reply.visual.actions?.[0]?.href, "#student-records");
  assert.ok(reply.answer.includes("可以"));
  // 不猜年級與入學年度這件事要說出來，否則學生不知道為什麼非上傳不可。
  assert.ok(reply.answer.includes("不會猜"));
});

test("缺規劃條件時，按鈕直接連到那個工作區的規劃頁", () => {
  const reply = renderPlanningReply(
    snapshot({ stage: "NEEDS_PREFERENCES", workspaceId: "ws-abc" }),
  );
  assert.equal(reply.visual.actions?.[0]?.href, "/workspace/ws-abc");
  // 年級要自己確認的理由要講，因為它決定學分上下限。
  assert.ok(reply.answer.includes("年級"));
  assert.ok(reply.answer.includes("學分上下限") || reply.answer.includes("上下限"));
});

test("目標學期沒有目錄時，明說不拿別的學期替代", () => {
  const reply = renderPlanningReply(
    snapshot({
      stage: "NO_CATALOG",
      workspaceId: "ws-abc",
      targetSemester: "116-1",
      availableSemesters: ["115-2"],
    }),
  );
  assert.ok(reply.answer.includes("116-1"));
  assert.ok(reply.answer.includes("115-2"), "要告訴學生哪些學期有資料");
  assert.ok(reply.answer.includes("不會拿別的學期"));
});

test("已排好時列出方案與學分，並附範圍限制", () => {
  const reply = renderPlanningReply(ALL_STAGES[3]!);

  assert.ok(reply.answer.includes("Plan A"));
  assert.ok(reply.answer.includes("21 學分"));
  assert.ok(reply.answer.includes("訊號與系統"));
  assert.ok(reply.answer.includes("以畢業缺口為主要排序依據"));
  assert.ok(reply.answer.includes("報表的必修未修有列這門課"));
  assert.equal(reply.visual.kind, "metrics");
  assert.equal(reply.visual.metrics?.[0]?.value, 21);
  assert.equal(reply.visual.actions?.[0]?.href, "/workspace/ws-1");

  // 兩個範圍限制必須隨結果一起講，不能只放在規劃頁。
  assert.ok(reply.answer.includes("通識"));
  assert.ok(reply.answer.includes("先修"));
  assert.ok(reply.answer.includes("不會替你送出選課"));
});

test("有條件矛盾時，回答裡明說系統沒有替學生二選一", () => {
  const reply = renderPlanningReply(
    snapshot({
      stage: "READY",
      workspaceId: "ws-1",
      targetSemester: "115-2",
      plans: ALL_STAGES[3]!.plans,
      conflicts: [
        {
          courseCode: "EEB221",
          courseName: "電機專題",
          reason: "你把這門課列為一定要修，但上課時間落在你排除的星期（代碼 503）。",
        },
      ],
    }),
  );
  assert.ok(reply.answer.includes("EEB221"));
  assert.ok(reply.answer.includes("沒有替你二選一"));
});

// ---------------------------------------------------------------------------
// 狀態判斷（會碰資料庫）
// ---------------------------------------------------------------------------

const FULL_CONSENT = { parse: true, summary: true, externalLlm: true };
let sessionCounter = 0;
const freshSession = () => `conv-session-${(sessionCounter += 1)}`;

function parseResult(): ParseResult {
  return {
    profile: {
      program: "測試系組",
      entryYear: "114",
      records: [
        {
          academicYear: "114",
          semester: "1",
          courseCode: "TST900",
          courseName: "已修課程",
          courseType: "departmentRequired",
          credits: 3,
          grade: 85,
          status: "passed",
          department: "本系",
          remark: null,
        },
      ],
      untakenRequirements: [],
      auditFindings: [],
      officialEarnedCredits: 3,
      officialTotalRequired: 128,
      confirmedAt: null,
      warnings: [],
    },
    rowWarnings: [],
    unparsedRows: [],
    confidence: 1,
    warnings: [],
  };
}

function spread(count: number): CatalogOffering[] {
  return Array.from({ length: count }, (_, index) =>
    offering({
      courseCode: `TST8${String(10 + index)}`,
      scheduleCodes: [
        `${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`,
      ],
      credits: 3,
    }),
  );
}

/** 建立一個有已確認摘要的 session，回傳 token 與 workspaceId。 */
function withRecord(): { token: string; workspaceId: string } {
  const token = freshSession();
  const preview = createStudentRecordPreview(token, parseResult(), FULL_CONSENT);
  const confirmed = confirmStudentRecordPreview(
    token,
    preview.previewId,
    "user-conversation-test",
  );
  assert.ok(confirmed);
  return { token, workspaceId: confirmed.workspaceId };
}

test("沒有已確認摘要時是 NO_RECORD，而且不洩漏任何工作區 id", () => {
  const result = buildPlanningSnapshot("session-that-never-existed");
  assert.equal(result.stage, "NO_RECORD");
  assert.equal(result.workspaceId, null);
  assert.deepEqual(result.plans, []);
});

test("有摘要但沒有規劃條件時是 NEEDS_PREFERENCES", () => {
  const { token, workspaceId } = withRecord();
  const result = buildPlanningSnapshot(token);
  assert.equal(result.stage, "NEEDS_PREFERENCES");
  assert.equal(result.workspaceId, workspaceId);
});

test("目標學期沒有匯入目錄時是 NO_CATALOG，不會改用別的學期", () => {
  const { token, workspaceId } = withRecord();
  savePreferences(workspaceId, {
    targetSemester: "799-1",
    currentGrade: 2,
    desiredCredits: null,
    workloadPreference: "balanced",
    careerGoals: [],
    unavailableWeekdays: [],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
  });

  const result = buildPlanningSnapshot(token);
  assert.equal(result.stage, "NO_CATALOG");
  assert.equal(result.targetSemester, "799-1");
  assert.deepEqual(result.plans, []);
});

test("條件齊備時直接排出方案並存下來，而不是只回一個連結", () => {
  // 學生問的是「幫我排課表」。只回連結等於要他再按一次才看到結果，
  // 那正是原本那個回答不好的地方。
  const semester = freshSemester();
  importCatalog(catalog(semester, spread(10)));
  const { token, workspaceId } = withRecord();
  savePreferences(workspaceId, {
    targetSemester: semester,
    currentGrade: 2,
    desiredCredits: null,
    workloadPreference: "balanced",
    careerGoals: [],
    unavailableWeekdays: [],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
  });

  const first = buildPlanningSnapshot(token);
  assert.equal(first.stage, "READY");
  assert.equal(first.generatedNow, true);
  assert.ok(first.plans.length > 0);
  for (const plan of first.plans) {
    assert.ok(plan.passed, `${plan.label} 應該通過驗證`);
    assert.ok(plan.courseCount > 0);
    assert.ok(plan.highlights.length > 0);
  }
  // 真的存下來了，規劃頁打開就看得到同一份。
  assert.ok(listPlans(workspaceId).length > 0);

  // 再問一次不會重排，沿用既有的方案。
  const second = buildPlanningSnapshot(token);
  assert.equal(second.stage, "READY");
  assert.equal(second.generatedNow, false);
  assert.deepEqual(
    second.plans.map((plan) => plan.planId),
    first.plans.map((plan) => plan.planId),
  );

  clearWorkspacePlans(workspaceId);
});
