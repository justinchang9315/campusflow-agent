/**
 * 工作階段儲存的行為測試。
 *
 * 這裡鎖住的是對使用者的承諾，不是實作細節：
 * 資料只屬於上傳它的那個登入工作階段、時間到了真的會被刪掉、
 * 沒有給同意就不會把摘要交給模型、交出去的摘要不含姓名學號與數值成績。
 *
 * 確認後的摘要由 Agent Workspace 持有（11_18Agent.md §5），
 * 所以這些測試會連帶驗證 Workspace 的期限與擁有權真的生效。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  clearStudentRecords,
  clearWorkspaceRecord,
  confirmStudentRecordPreview,
  consentComplete,
  createStudentRecordPreview,
  getStudentContextForSession,
  getStudentRecordStatus,
  getWorkspaceAcademicData,
  hasWorkspaceRecord,
  sweepExpiredStudentRecords,
  type RecordConsent,
} from "./session-store";
import {
  findPreferences,
  savePreferences,
} from "../course-planner/preferences";
import { listPlans, savePlan } from "../course-planner/store";
import { PERSONAL_CITATION_ID } from "../student-context";
import type { CourseRecord, ParseResult } from "./types";

const FULL_CONSENT: RecordConsent = {
  parse: true,
  summary: true,
  externalLlm: true,
};

function course(overrides: Partial<CourseRecord> = {}): CourseRecord {
  return {
    academicYear: "112",
    semester: "1",
    courseCode: "TEST001",
    courseName: "虛構課程",
    courseType: "departmentRequired",
    credits: 3,
    grade: 88,
    status: "passed",
    department: null,
    remark: null,
    ...overrides,
  };
}

function parseResult(records: CourseRecord[] = [course()]): ParseResult {
  return {
    profile: {
      program: "測試系組",
      entryYear: "112",
      records,
      untakenRequirements: [],
      auditFindings: [],
      officialEarnedCredits: records
        .filter((item) => item.status === "passed")
        .reduce((sum, item) => sum + item.credits, 0),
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

/**
 * 所有測試都用同一個使用者 id。
 *
 * 這是刻意的：隔離的單位是「登入 session」而不是帳號，
 * 用同一個帳號的兩個 session 來驗證才有意義。
 */
const USER_ID = "user-under-test";

/** 每個測試用自己的 key，避免互相汙染（模組狀態是行程級的）。 */
let counter = 0;
function freshSession(): string {
  counter += 1;
  return `session-${counter}-${Math.random().toString(36).slice(2)}`;
}

// --- 同意 --------------------------------------------------------------

test("三項同意缺一項就不算完整", () => {
  assert.equal(consentComplete(FULL_CONSENT), true);
  assert.equal(consentComplete({ ...FULL_CONSENT, parse: false }), false);
  assert.equal(consentComplete({ ...FULL_CONSENT, summary: false }), false);
  assert.equal(consentComplete({ ...FULL_CONSENT, externalLlm: false }), false);
});

test("沒給外部 LLM 同意時，摘要不會進入回答上下文", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(session, parseResult(), {
    parse: true,
    summary: true,
    externalLlm: false,
  });
  confirmStudentRecordPreview(session, preview.previewId, USER_ID);

  const context = getStudentContextForSession(session);
  assert.deepEqual(
    context.personalCitations,
    [],
    "沒有個人引用編號，模型就沒有私人來源可用",
  );
  assert.ok(!context.text.includes("已預覽並確認"));

  clearStudentRecords(session);
});

// --- 工作階段隔離 ------------------------------------------------------

test("一個工作階段看不到另一個工作階段的資料", () => {
  const a = freshSession();
  const b = freshSession();

  const preview = createStudentRecordPreview(a, parseResult(), FULL_CONSENT);
  assert.ok(confirmStudentRecordPreview(a, preview.previewId, USER_ID));

  assert.equal(getStudentRecordStatus(b).status, "empty");
  assert.deepEqual(getStudentContextForSession(b).personalCitations, []);

  clearStudentRecords(a);
});

test("別的工作階段拿到 previewId 也不能確認它", () => {
  const owner = freshSession();
  const attacker = freshSession();

  const preview = createStudentRecordPreview(
    owner,
    parseResult(),
    FULL_CONSENT,
  );
  assert.equal(
    confirmStudentRecordPreview(attacker, preview.previewId, USER_ID),
    null,
    "previewId 外洩也不足以取得別人的資料",
  );
  assert.equal(getStudentRecordStatus(owner).status, "empty");

  clearStudentRecords(owner);
});

test("previewId 不符時不確認任何資料", () => {
  const session = freshSession();
  createStudentRecordPreview(session, parseResult(), FULL_CONSENT);
  assert.equal(confirmStudentRecordPreview(session, "不存在的-id", USER_ID), null);
  clearStudentRecords(session);
});

// --- 刪除與逾時 --------------------------------------------------------

test("刪除後狀態回到空，摘要也不再進入上下文", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  confirmStudentRecordPreview(session, preview.previewId, USER_ID);
  assert.equal(getStudentRecordStatus(session).status, "confirmed");

  clearStudentRecords(session);

  assert.equal(getStudentRecordStatus(session).status, "empty");
  assert.deepEqual(getStudentContextForSession(session).personalCitations, []);
});

/**
 * 這一項是對外承諾的依據。
 * 只在「被讀取時」檢查 TTL 的話，關掉瀏覽器的人其資料會一直留在記憶體裡。
 */
test("清掃會把過期資料真的移除，即使沒人再碰那個工作階段", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  confirmStudentRecordPreview(session, preview.previewId, USER_ID);

  // 往後三小時：超過已確認摘要的 2 小時保存期
  const removed = sweepExpiredStudentRecords(
    Date.now() + 3 * 60 * 60 * 1000,
  );
  assert.ok(removed >= 1, "應至少移除這一筆");
  assert.equal(getStudentRecordStatus(session).status, "empty");
});

test("清掃不會動到還在期限內的資料", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  confirmStudentRecordPreview(session, preview.previewId, USER_ID);

  sweepExpiredStudentRecords(Date.now());
  assert.equal(getStudentRecordStatus(session).status, "confirmed");

  clearStudentRecords(session);
});

// --- 交給模型的內容 ----------------------------------------------------

test("預覽回傳不含數值成績", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult([course({ grade: 93 })]),
    FULL_CONSENT,
  );

  const serialized = JSON.stringify(preview.records);
  assert.ok(!serialized.includes("93"), "分數不應出現在預覽資料中");
  assert.ok(serialized.includes("TEST001"), "課號要留著讓學生核對");

  clearStudentRecords(session);
});

/**
 * 這一項的期望值在導入個人 RAG（personal-index.ts）時改過一次，要記下來：
 *
 * 舊版斷言「課名不交給模型」。那不是對外的承諾 —— 對學生的告知一直是
 * 「不含姓名、學號及數值成績」，課名從來不在排除清單裡。舊版之所以沒有課名，
 * 只是因為 toLlmSummary() 只送課號。
 *
 * 但個人化問答沒有課名就不成立：學生問的是「我修過電路學嗎」。所以課名改為
 * 送出，而真正的那條線 —— 數值成績 —— 仍然用斷言守住。
 */
test("已確認後的上下文帶個人引用編號，含課名但不含數值成績", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult([course({ grade: 93, courseName: "電路學" })]),
    FULL_CONSENT,
  );
  confirmStudentRecordPreview(session, preview.previewId, USER_ID);

  const context = getStudentContextForSession(session, "電路學我修過了嗎");
  assert.equal(
    context.personalCitations[0]?.id,
    "MY-RECORD#1",
    "#1 固定是學分總覽，每次回答都附上",
  );
  assert.ok(context.text.includes("已預覽並確認"));
  assert.ok(!context.text.includes("93"), "數值成績不交給模型");
  assert.ok(context.text.includes("電路學"), "課名要交給模型，否則問不到");
  assert.ok(context.text.includes("TEST001"), "課號可交給模型用於比對");

  clearStudentRecords(session);
});

test("確認後會記錄同意時間，作為已取得同意的憑據", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(session, preview.previewId, USER_ID);

  assert.ok(confirmed);
  assert.ok(
    !Number.isNaN(Date.parse(confirmed.consentAt)),
    "consentAt 必須是可解析的時間戳",
  );

  clearStudentRecords(session);
});

// --- Workspace 綁定 ----------------------------------------------------

test("確認後會回傳持有這份摘要的工作區 id", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );

  assert.ok(confirmed);
  assert.ok(confirmed.workspaceId, "前端要靠這個 id 進入專屬工作區");
  assert.equal(confirmed.workspaceStatus, "COLLECTING_PREFERENCES");

  clearStudentRecords(session);
});

/**
 * 重新上傳是一份新的資料，應該重新開始計時，
 * 而不是繼承一個快到期的工作區。
 */
test("重新上傳會換一個新的工作區，舊的摘要不再存在", () => {
  const session = freshSession();

  const first = createStudentRecordPreview(session, parseResult(), FULL_CONSENT);
  const firstConfirmed = confirmStudentRecordPreview(
    session,
    first.previewId,
    USER_ID,
  );
  assert.ok(firstConfirmed);

  const second = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const secondConfirmed = confirmStudentRecordPreview(
    session,
    second.previewId,
    USER_ID,
  );
  assert.ok(secondConfirmed);

  assert.notEqual(
    secondConfirmed.workspaceId,
    firstConfirmed.workspaceId,
    "新的上傳要有自己的工作區與自己的期限",
  );
  assert.equal(
    hasWorkspaceRecord(firstConfirmed.workspaceId),
    false,
    "舊工作區的摘要必須在同一個動作裡被刪掉",
  );
  assert.ok(hasWorkspaceRecord(secondConfirmed.workspaceId));

  clearStudentRecords(session);
});

test("工作區過期後，摘要不再進入 LLM 上下文", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);
  assert.equal(
    getStudentContextForSession(session).personalCitations[0]?.id,
    PERSONAL_CITATION_ID,
  );

  // 往後三小時：超過兩小時的預設期限
  sweepExpiredStudentRecords(Date.now() + 3 * 60 * 60 * 1000);

  assert.deepEqual(
    getStudentContextForSession(session).personalCitations,
    [],
    "過期之後模型就沒有任何個人來源可引用",
  );
  assert.equal(hasWorkspaceRecord(confirmed.workspaceId), false);
});

test("完成或取消工作區後，摘要立即失效", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);

  clearWorkspaceRecord(confirmed.workspaceId);

  assert.equal(hasWorkspaceRecord(confirmed.workspaceId), false);
  assert.deepEqual(getStudentContextForSession(session).personalCitations, []);
  assert.equal(getStudentRecordStatus(session).status, "empty");

  clearStudentRecords(session);
});

// ---------------------------------------------------------------------------
// 課表方案與規劃偏好的清除（Phase 3）
// ---------------------------------------------------------------------------

/**
 * 一份課表會明確列出這個學生還缺哪些必修、哪幾門課要重修。
 * 那是私人修課資料的衍生物，敏感度和摘要本身一樣 ——
 * 所以「清除私人資料」必須連它一起清，否則那句話只是部分成立。
 */
function seedPlanAndPreferences(workspaceId: string): void {
  savePreferences(workspaceId, {
    targetSemester: "115-2",
    currentGrade: 2,
    desiredCredits: 18,
    workloadPreference: "balanced",
    careerGoals: [],
    unavailableWeekdays: [],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
  });
  savePlan(workspaceId, {
    planId: `plan-for-${workspaceId}`,
    workspaceId,
    version: 1,
    targetSemester: "115-2",
    label: "測試方案",
    strategy: "graduation-first",
    totalCredits: 18,
    courses: [],
    warnings: [],
    missingData: [],
    sources: [],
    validation: {
      passed: true,
      checkedAt: new Date().toISOString(),
      rulesVersion: "test",
    },
    createdAt: new Date().toISOString(),
  });
}

test("規劃器讀得到已確認的結構化資料，沒有確認就讀不到", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );

  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);

  const data = getWorkspaceAcademicData(confirmed.workspaceId);
  assert.ok(data, "規劃器需要完整的 profile 與 summary 才能算衝堂與學分");
  assert.ok(data.summary.earnedCredits >= 0);
  assert.equal(data.profile.confirmedAt !== null, true);

  // 沒有這個工作區就沒有資料，不會回一組預設值讓規劃器硬算。
  assert.equal(getWorkspaceAcademicData("ws-never-existed"), null);

  clearStudentRecords(session);
});

test("清除工作區摘要時，課表方案與規劃偏好一起消失", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);

  seedPlanAndPreferences(confirmed.workspaceId);
  assert.equal(listPlans(confirmed.workspaceId).length, 1);
  assert.ok(findPreferences(confirmed.workspaceId));

  clearWorkspaceRecord(confirmed.workspaceId);

  assert.deepEqual(listPlans(confirmed.workspaceId), []);
  assert.equal(findPreferences(confirmed.workspaceId), null);
  assert.equal(getWorkspaceAcademicData(confirmed.workspaceId), null);

  clearStudentRecords(session);
});

test("工作區過期的清掃也會刪掉課表方案與規劃偏好", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);

  seedPlanAndPreferences(confirmed.workspaceId);

  // 往後三小時：超過兩小時的預設期限
  sweepExpiredStudentRecords(Date.now() + 3 * 60 * 60 * 1000);

  assert.deepEqual(listPlans(confirmed.workspaceId), []);
  assert.equal(findPreferences(confirmed.workspaceId), null);
});

test("登出清除時，課表方案與規劃偏好也一起清掉", () => {
  const session = freshSession();
  const preview = createStudentRecordPreview(
    session,
    parseResult(),
    FULL_CONSENT,
  );
  const confirmed = confirmStudentRecordPreview(
    session,
    preview.previewId,
    USER_ID,
  );
  assert.ok(confirmed);

  seedPlanAndPreferences(confirmed.workspaceId);
  clearStudentRecords(session);

  assert.deepEqual(listPlans(confirmed.workspaceId), []);
  assert.equal(findPreferences(confirmed.workspaceId), null);
});
