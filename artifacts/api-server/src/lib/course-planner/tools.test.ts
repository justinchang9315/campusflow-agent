/**
 * 受控工具層的測試（11_18Agent.md §10）。
 *
 * 這一層的價值全部在「模型做不到什麼」，所以測試也都是這個方向：
 *
 *   - 送身分參數進來會被**拒絕**，不是被忽略。
 *   - 沒有規劃條件時不會自己假設一組。
 *   - 編造的班別 id 不會變成存在的課。
 *   - propose_planning_preferences 不寫入任何東西。
 *   - 清單裡沒有 save_course_plan —— 確認課表是學生的動作。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog, listOfferings } from "../course-catalog/repository";
import { findPreferences } from "./preferences";
import { createPlannerTools, findIdentityArguments } from "./tools";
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

function setup(
  offerings: CatalogOffering[] = [offering({ courseCode: "TST101" })],
  options: { withPreferences?: boolean; prefOverrides?: Partial<PlanningPreferences> } = {},
) {
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  const student = profile([course({ courseCode: "TST900", credits: 3 })]);

  const tools = createPlannerTools({
    workspaceId: "ws-tools",
    profile: student,
    summary: summaryOf(student),
    preferences:
      options.withPreferences === false
        ? null
        : preferences(semester, options.prefOverrides ?? {}),
  });

  return { semester, tools, stored: listOfferings(semester) };
}

function get(tools: ReturnType<typeof createPlannerTools>, name: string) {
  const found = tools.find((tool) => tool.name === name);
  assert.ok(found, `應該有 ${name} 這個工具`);
  return found;
}

// --- 身分參數 -----------------------------------------------------------

test("身分參數的偵測涵蓋常見寫法", () => {
  assert.deepEqual(findIdentityArguments({ semester: "115-2" }), []);
  assert.deepEqual(findIdentityArguments({ workspaceId: "x" }), ["workspaceId"]);
  assert.deepEqual(findIdentityArguments({ user_id: "x" }), ["user_id"]);
  assert.deepEqual(findIdentityArguments({ "session-token": "x" }), [
    "session-token",
  ]);
  assert.deepEqual(findIdentityArguments({ TOKEN: "x" }), ["TOKEN"]);
});

test("每個工具收到身分參數都會拒絕執行，不是忽略它", () => {
  // 忽略的話，一個試圖換 workspaceId 的呼叫看起來會像成功 ——
  // 模型就會以為它拿到的是別人的資料。
  const { tools } = setup();

  for (const tool of tools) {
    const result = tool.execute({ workspaceId: "someone-elses-workspace" });
    assert.equal(result.ok, false, `${tool.name} 應該拒絕身分參數`);
    if (!result.ok) {
      assert.match(result.error, /不接受身分參數/);
      assert.match(result.error, /workspaceId/);
    }
  }
});

test("工具清單裡沒有 save_course_plan", () => {
  // §10 的清單有它，但確認課表是學生的動作：要帶 expectedVersion
  // 走 HTTP 層。模型可以產生、驗證並解釋方案，不能代替學生確認。
  const { tools } = setup();
  assert.equal(
    tools.find((tool) => tool.name === "save_course_plan"),
    undefined,
  );
});

// --- 摘要與缺口 ---------------------------------------------------------

test("摘要工具不交出數值成績", () => {
  const { tools } = setup();
  const result = get(tools, "get_student_summary").execute({});
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const serialized = JSON.stringify(result.data);
  assert.ok(!serialized.includes('"grade"'));
  assert.ok(!serialized.includes("80"));
});

test("缺口工具一定帶上範圍限制與待人工確認項目", () => {
  const { tools } = setup();
  const result = get(tools, "get_degree_gaps").execute({});
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const data = result.data as {
    scopeCaveats: readonly string[];
    requiresManualConfirmation: string[];
  };
  assert.ok(data.scopeCaveats.some((text) => text.includes("通識")));
  assert.ok(data.requiresManualConfirmation.length > 0);
});

// --- 規劃條件 -----------------------------------------------------------

test("沒有規劃條件時，需要條件的工具會說「先問學生」而不是自己假設", () => {
  const { tools } = setup([offering({ courseCode: "TST101" })], {
    withPreferences: false,
  });

  for (const name of [
    "list_plan_candidates",
    "generate_course_plans",
    "validate_course_plan",
  ]) {
    const result = get(tools, name).execute({ offeringIds: ["x"] });
    assert.equal(result.ok, false, `${name} 應該拒絕`);
    if (!result.ok) {
      assert.match(result.error, /不要自己假設/);
    }
  }
});

test("propose_planning_preferences 回草案但不儲存任何東西", () => {
  const { semester, tools } = setup();

  const result = get(tools, "propose_planning_preferences").execute({
    targetSemester: semester,
    currentGrade: 3,
    desiredCredits: 18,
    workloadPreference: "balanced",
    careerGoals: ["smart-info"],
    unavailableWeekdays: [5],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as {
    accepted: boolean;
    requiresStudentConfirmation: boolean;
    draft: { currentGrade: number };
  };
  assert.equal(data.accepted, true);
  assert.equal(data.requiresStudentConfirmation, true);
  assert.equal(data.draft.currentGrade, 3);

  // 關鍵：資料庫裡沒有被寫進任何東西。
  assert.equal(findPreferences("ws-tools"), null);
});

test("不合法的草案逐欄回報，而且叫模型去問，不要自己補值", () => {
  const { tools } = setup();
  const result = get(tools, "propose_planning_preferences").execute({
    targetSemester: "下學期",
    currentGrade: 99,
    workloadPreference: "balanced",
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as {
    accepted: boolean;
    errors: Array<{ field: string }>;
    note: string;
  };
  assert.equal(data.accepted, false);
  assert.ok(data.errors.some((item) => item.field === "targetSemester"));
  assert.ok(data.errors.some((item) => item.field === "currentGrade"));
  assert.match(data.note, /不要自己補值/);
});

// --- 開課目錄 -----------------------------------------------------------

test("查一個沒有目錄的學期會被拒絕，並明說不要用別的學期代替", () => {
  const { tools } = setup();
  const result = get(tools, "list_course_offerings").execute({
    semester: "700-1",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /不要用別的學期代替/);
});

test("課程查詢回傳目錄的保鮮狀態", () => {
  const { semester, tools } = setup();
  const result = get(tools, "list_course_offerings").execute({ semester });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as { status: { stale: boolean }; offerings: unknown[] };
  assert.equal(typeof data.status.stale, "boolean");
  assert.equal(data.offerings.length, 1);
});

// --- 先修 ---------------------------------------------------------------

test("沒有核對過的先修規則時，工具明說無法檢查而不是回「都通過」", () => {
  const { semester, tools } = setup();
  const result = get(tools, "check_prerequisites").execute({
    semester,
    courseCodes: ["TST101"],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as {
    rulesAvailable: boolean;
    checks: unknown[];
    note: string;
  };
  assert.equal(data.rulesAvailable, false);
  assert.deepEqual(data.checks, []);
  assert.match(data.note, /查不到/);
});

// --- 衝堂與學分 ---------------------------------------------------------

test("衝堂工具會把不存在的班別單獨列出來", () => {
  const { semester, tools, stored } = setup([
    offering({ courseCode: "TST101", scheduleCodes: ["108"] }),
    offering({ courseCode: "TST102", scheduleCodes: ["108"] }),
  ]);

  const result = get(tools, "detect_schedule_conflicts").execute({
    offeringIds: [...stored.map((item) => item.id), `${semester}:FAKE:Z`],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as {
    conflicts: Array<{ a: string; b: string }>;
    unknownOfferingIds: string[];
  };
  assert.equal(data.conflicts.length, 1);
  assert.deepEqual(data.unknownOfferingIds, [`${semester}:FAKE:Z`]);
});

test("學分不明時明說總學分不可驗證", () => {
  const { tools, stored } = setup([
    offering({ courseCode: "TST101", credits: 3 }),
    offering({ courseCode: "TST102", credits: null, scheduleCodes: ["302"] }),
  ]);

  const result = get(tools, "calculate_planned_credits").execute({
    offeringIds: stored.map((item) => item.id),
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as {
    totalCredits: number;
    creditsVerifiable: boolean;
    unknownCreditCourseCodes: string[];
  };
  assert.equal(data.totalCredits, 3);
  assert.equal(data.creditsVerifiable, false);
  assert.deepEqual(data.unknownCreditCourseCodes, ["TST102"]);
});

// --- 驗證 ---------------------------------------------------------------

test("編造的班別 id 不會被工具變成一門存在的課", () => {
  const { semester, tools, stored } = setup([
    offering({ courseCode: "TST101", scheduleCodes: ["102"] }),
  ]);

  const result = get(tools, "validate_course_plan").execute({
    offeringIds: [stored[0]!.id, `${semester}:INVENTED:A`],
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const plan = result.data as {
    courses: Array<{ courseCode: string }>;
    validation: { passed: boolean };
    warnings: Array<{ code: string }>;
  };
  assert.deepEqual(
    plan.courses.map((item) => item.courseCode),
    ["TST101"],
  );
  assert.equal(plan.validation.passed, false);
  assert.ok(plan.warnings.some((item) => item.code === "OFFERING_NOT_FOUND"));
});

test("產生方案的回傳明說尚未成為學生的選擇", () => {
  const offerings = Array.from({ length: 8 }, (_, index) =>
    offering({
      courseCode: `TST2${String(10 + index)}`,
      scheduleCodes: [`${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`],
    }),
  );
  const { tools } = setup(offerings);

  const result = get(tools, "generate_course_plans").execute({});
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as { plans: unknown[]; note: string };
  assert.ok(data.plans.length > 0);
  assert.match(data.note, /不能代替他確認/);
});
