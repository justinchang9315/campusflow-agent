/**
 * 規劃器 API 的 HTTP 層測試。
 *
 * 單元測試驗的是規劃結果對不對；這一層驗的是**別人拿不到、也改不動**：
 *
 *   - 另一個帳號拿到 workspaceId 也只會得到 404（不是 403 —— 403 等於
 *     確認那個 id 真的存在，可以用來列舉別人的工作區）。
 *   - 沒帶 cookie 一律 401。
 *   - 版本不符回 409，不靜默覆寫。
 *   - 有 blocking 警告的方案不能確認，即使直接打 API 繞過前端按鈕。
 *   - 錯誤回應不含檔案路徑、堆疊或 node:internal。
 *
 * 作法：app.listen(0) 取隨機埠 + fetch，資料庫是 test-env 的 :memory:。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import app from "../app";
import { SESSION_COOKIE, createUser } from "../lib/auth";
import {
  confirmStudentRecordPreview,
  createStudentRecordPreview,
} from "../lib/student-records/session-store";
import type { ParseResult } from "../lib/student-records/types";
import { importCatalog } from "../lib/course-catalog/repository";
import type { CatalogFile, CatalogOffering } from "../lib/course-catalog/types";

const SEMESTER = "115-2";

function offering(overrides: Partial<CatalogOffering> = {}): CatalogOffering {
  return {
    courseCode: "TST101",
    classCode: "A",
    courseName: "測試課程",
    englishName: "Test Course",
    departmentAndGrade: "測試系學士班 2年級",
    grade: 2,
    category: "系必修",
    credits: 3,
    teachingHours: 3,
    scheduleCodes: ["102"],
    instructor: "測試教師",
    labels: [],
    details: [],
    syllabusUrl: "https://example.invalid/syllabus",
    ...overrides,
  };
}

function catalogFile(offerings: CatalogOffering[]): CatalogFile {
  return {
    semester: SEMESTER,
    departmentCode: "312",
    departmentName: "測試系組",
    source: "https://example.invalid/query",
    creditSource: "https://example.invalid/plan",
    fetchedAt: new Date().toISOString(),
    sourceSha256: "b".repeat(64),
    reviewStatus: "測試資料",
    offerings,
  };
}

/** 一門課一個時間代碼，互不衝堂。 */
function spread(count: number): CatalogOffering[] {
  return Array.from({ length: count }, (_, index) =>
    offering({
      courseCode: `TST2${String(10 + index)}`,
      courseName: `測試課程 ${index}`,
      scheduleCodes: [`${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`],
    }),
  );
}

// --- 測試用伺服器 -------------------------------------------------------

let baseUrl = "";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

type Json = Record<string, unknown>;

async function call(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<{ status: number; body: Json; text: string; cookie?: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });

  const text = await response.text();
  let body: Json = {};
  try {
    body = text ? (JSON.parse(text) as Json) : {};
  } catch {
    body = {};
  }

  const setCookie = response.headers.get("set-cookie");
  return {
    status: response.status,
    body,
    text,
    ...(setCookie ? { cookie: setCookie.split(";")[0] } : {}),
  };
}

let userCounter = 0;

type SignedIn = { cookie: string; token: string; userId: string };

/** 建立一個帳號並登入，回傳 cookie 與它的 session token。 */
async function signIn(): Promise<SignedIn> {
  userCounter += 1;
  const username = `planner-test-${userCounter}`;
  const password = "Test-Password-123";
  const user = await createUser({ username, password, displayName: username });

  const login = await call("POST", "/auth/login", {
    body: { username, password },
  });
  assert.equal(login.status, 200, `登入應該成功，收到 ${login.status}`);
  assert.ok(login.cookie, "登入要設 cookie");

  const token = login.cookie.slice(`${SESSION_COOKIE}=`.length);
  assert.ok(token, "cookie 應該帶 session token");
  return { cookie: login.cookie, token, userId: user.id };
}

/**
 * 一份虛構的解析結果。
 *
 * 這裡不走 /student-records/parse，因為那個端點吃的是 PDF 原始位元組 ——
 * 在 HTTP 測試裡組一份真的 PDF 只會把測試的焦點從「規劃器端點的擁有權
 * 與版本控制」移到 PDF 解析。上傳那條路由 session-store.test.ts 負責。
 */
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
          courseName: "已修測試課程",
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

/** 登入 → 建立並確認摘要（直接走 session-store）→ 回傳 workspace 資訊。 */
async function signInWithRecord(): Promise<SignedIn & { workspaceId: string }> {
  const signedIn = await signIn();
  const preview = createStudentRecordPreview(signedIn.token, parseResult(), {
    parse: true,
    summary: true,
    externalLlm: true,
  });
  const confirmed = confirmStudentRecordPreview(
    signedIn.token,
    preview.previewId,
    signedIn.userId,
  );
  assert.ok(confirmed, "確認摘要應該成功");
  return { ...signedIn, workspaceId: confirmed.workspaceId };
}

/** 再加一步：存好規劃條件，讓方案可以產生。 */
async function prepareWorkspace(options: { grade?: number } = {}) {
  const signedIn = await signInWithRecord();

  const workspace = await call(
    "GET",
    `/agent-workspaces/${signedIn.workspaceId}`,
    { cookie: signedIn.cookie },
  );
  assert.equal(workspace.status, 200, workspace.text);

  const saved = await call(
    "PUT",
    `/agent-workspaces/${signedIn.workspaceId}/preferences`,
    {
      cookie: signedIn.cookie,
      body: {
        targetSemester: SEMESTER,
        currentGrade: options.grade ?? 2,
        desiredCredits: null,
        workloadPreference: "balanced",
        careerGoals: [],
        unavailableWeekdays: [],
        unavailableSlots: [],
        preferredCourseCodes: [],
        avoidedCourseCodes: [],
        notes: null,
        expectedVersion: workspace.body["version"] as number,
      },
    },
  );
  assert.equal(saved.status, 200, `存偏好應該成功，收到 ${saved.text}`);

  const refreshed = await call(
    "GET",
    `/agent-workspaces/${signedIn.workspaceId}`,
    { cookie: signedIn.cookie },
  );

  return {
    cookie: signedIn.cookie,
    workspaceId: signedIn.workspaceId,
    version: refreshed.body["version"] as number,
  };
}

// --- 未登入 -------------------------------------------------------------

test("沒有 cookie 時規劃器的每個端點都回 401", async () => {
  for (const [method, path] of [
    ["GET", "/agent-workspaces/any-id/preferences"],
    ["PUT", "/agent-workspaces/any-id/preferences"],
    ["POST", "/agent-workspaces/any-id/plans/generate"],
    ["GET", "/agent-workspaces/any-id/plans"],
    ["GET", "/course-offerings?semester=115-2"],
  ] as const) {
    const response = await call(
      method,
      path,
      method === "GET" ? {} : { body: {} },
    );
    assert.equal(response.status, 401, `${method} ${path} 應該回 401`);
  }
});

// --- 跨帳號 -------------------------------------------------------------

test("別的帳號拿到 workspaceId 也只會得到 404，不是 403", async () => {
  importCatalog(catalogFile(spread(8)));
  const owner = await prepareWorkspace();
  const intruder = (await signIn()).cookie;

  for (const [method, path, body] of [
    ["GET", `/agent-workspaces/${owner.workspaceId}/preferences`, undefined],
    [
      "PUT",
      `/agent-workspaces/${owner.workspaceId}/preferences`,
      {
        targetSemester: SEMESTER,
        currentGrade: 2,
        workloadPreference: "light",
        expectedVersion: 0,
      },
    ],
    [
      "POST",
      `/agent-workspaces/${owner.workspaceId}/plans/generate`,
      { expectedVersion: 0 },
    ],
    ["GET", `/agent-workspaces/${owner.workspaceId}/plans`, undefined],
  ] as const) {
    const response = await call(method, path, {
      cookie: intruder,
      ...(body === undefined ? {} : { body }),
    });
    assert.equal(
      response.status,
      404,
      `${method} ${path} 應該回 404 而不是 ${response.status}`,
    );
  }
});

// --- 偏好 ---------------------------------------------------------------

test("還沒存偏好時回 404，存了之後讀得回來並附年級建議值", async () => {
  importCatalog(catalogFile(spread(8)));
  const signedIn = await signInWithRecord();

  const before = await call(
    "GET",
    `/agent-workspaces/${signedIn.workspaceId}/preferences`,
    { cookie: signedIn.cookie },
  );
  assert.equal(before.status, 404);

  const workspace = await call(
    "GET",
    `/agent-workspaces/${signedIn.workspaceId}`,
    { cookie: signedIn.cookie },
  );
  const saved = await call(
    "PUT",
    `/agent-workspaces/${signedIn.workspaceId}/preferences`,
    {
      cookie: signedIn.cookie,
      body: {
        targetSemester: SEMESTER,
        currentGrade: 3,
        desiredCredits: 18,
        workloadPreference: "balanced",
        careerGoals: ["smart-info"],
        unavailableWeekdays: [5],
        unavailableSlots: [],
        preferredCourseCodes: [],
        avoidedCourseCodes: [],
        notes: null,
        expectedVersion: workspace.body["version"],
      },
    },
  );
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body["currentGrade"], 3);

  const after = await call(
    "GET",
    `/agent-workspaces/${signedIn.workspaceId}/preferences`,
    { cookie: signedIn.cookie },
  );
  assert.equal(after.status, 200);
  assert.equal(after.body["targetSemester"], SEMESTER);
  // 114 入學、目標 115-2 → 建議 2 年級。但學生宣告的是 3，存的就是 3 ——
  // 建議值不得覆寫宣告值（DEPT-COURSE 第二條）。
  assert.equal(after.body["suggestedGrade"], 2);
  assert.equal(after.body["currentGrade"], 3);
});

test("偏好驗證失敗時回 400，並逐欄指名，但不洩漏內部資訊", async () => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepareWorkspace();

  const response = await call(
    "PUT",
    `/agent-workspaces/${prepared.workspaceId}/preferences`,
    {
      cookie: prepared.cookie,
      body: {
        targetSemester: "不是學期",
        currentGrade: 99,
        workloadPreference: "balanced",
        expectedVersion: prepared.version,
      },
    },
  );

  assert.equal(response.status, 400);
  const fields = (response.body["errors"] as Array<{ field: string }>).map(
    (item) => item.field,
  );
  assert.ok(fields.includes("targetSemester"));
  assert.ok(fields.includes("currentGrade"));
  assert.ok(!/node:internal|\\\\|[A-Z]:\//.test(response.text));
});

test("版本不符時偏好不被覆寫，回 409", async () => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepareWorkspace();

  const response = await call(
    "PUT",
    `/agent-workspaces/${prepared.workspaceId}/preferences`,
    {
      cookie: prepared.cookie,
      body: {
        targetSemester: SEMESTER,
        currentGrade: 4,
        workloadPreference: "light",
        expectedVersion: prepared.version + 99,
      },
    },
  );
  assert.equal(response.status, 409);

  const after = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}/preferences`,
    { cookie: prepared.cookie },
  );
  assert.equal(after.body["currentGrade"], 2, "409 之後不可以有任何改動");
});

// --- 產生方案 -----------------------------------------------------------

test("產生方案：全部通過驗證，並附候選清單與目標學分的理由", async () => {
  importCatalog(catalogFile(spread(10)));
  const prepared = await prepareWorkspace();

  const response = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/generate`,
    { cookie: prepared.cookie, body: { expectedVersion: prepared.version } },
  );

  assert.equal(response.status, 200, response.text);
  const plans = response.body["plans"] as Array<{
    plan: { validation: { passed: boolean }; courses: Array<{ reason: string }>; explanation: string[] };
    status: string;
  }>;
  assert.ok(plans.length > 0);
  for (const entry of plans) {
    assert.equal(entry.plan.validation.passed, true);
    assert.equal(entry.status, "DRAFT");
    assert.ok(entry.plan.courses.length > 0);
    assert.ok(entry.plan.explanation.some((reason) => reason.includes("學分")));
    assert.ok(entry.plan.courses.every((course) => course.reason.length > 0));
  }

  assert.deepEqual(response.body["rejected"], []);
  assert.ok((response.body["candidates"] as unknown[]).length > 0);
  assert.equal(response.body["prerequisitesAvailable"], false);
  const target = response.body["creditTarget"] as { reason: string };
  assert.ok(target.reason.length > 0);
});

test("沒有已確認摘要就產生方案會回 404，不會用預設值硬算", async () => {
  importCatalog(catalogFile(spread(8)));
  const { cookie } = await signIn();

  const created = await call("POST", "/agent-workspaces", { cookie, body: {} });
  assert.equal(created.status, 200);

  const response = await call(
    "POST",
    `/agent-workspaces/${created.body["workspaceId"]}/plans/generate`,
    { cookie, body: { expectedVersion: created.body["version"] } },
  );
  assert.equal(response.status, 404);
  assert.match(String(response.body["error"]), /修課摘要/);
});

test("產生方案的版本不符回 409", async () => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepareWorkspace();

  const response = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/generate`,
    {
      cookie: prepared.cookie,
      body: { expectedVersion: prepared.version + 99 },
    },
  );
  assert.equal(response.status, 409);
});

// --- 修改與確認 ---------------------------------------------------------

test("編造的 offeringId 不會進方案，而且方案無法確認", async () => {
  // §11：所有 offeringId 必須存在於結構化課程目錄。這是「模型或前端
  // 無法新增資料庫不存在的課程」唯一的真實防線。
  importCatalog(catalogFile(spread(10)));
  const prepared = await prepareWorkspace();

  const generated = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/generate`,
    { cookie: prepared.cookie, body: { expectedVersion: prepared.version } },
  );
  const first = (
    generated.body["plans"] as Array<{ plan: { planId: string } }>
  )[0]!.plan.planId;

  const workspace = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}`,
    { cookie: prepared.cookie },
  );

  const modified = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/${first}/modify`,
    {
      cookie: prepared.cookie,
      body: {
        expectedVersion: workspace.body["version"],
        selection: [
          { offeringId: `${SEMESTER}:TST210:A`, locked: false },
          { offeringId: "115-2:TOTALLY-MADE-UP:Z", locked: false },
        ],
      },
    },
  );

  assert.equal(modified.status, 200, modified.text);
  const plan = modified.body["plan"] as {
    courses: Array<{ courseCode: string }>;
    validation: { passed: boolean };
    warnings: Array<{ code: string; severity: string }>;
  };

  assert.deepEqual(
    plan.courses.map((course) => course.courseCode),
    ["TST210"],
    "編造的班別不可以出現在方案裡",
  );
  assert.equal(plan.validation.passed, false);
  assert.ok(
    plan.warnings.some(
      (warning) =>
        warning.code === "OFFERING_NOT_FOUND" && warning.severity === "blocking",
    ),
  );
});

test("有 blocking 警告的方案即使直接打 API 也不能確認", async () => {
  importCatalog(
    catalogFile([
      offering({ courseCode: "TST301", scheduleCodes: ["108"] }),
      offering({ courseCode: "TST302", scheduleCodes: ["108"] }),
      ...spread(8),
    ]),
  );
  const prepared = await prepareWorkspace();

  const generated = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/generate`,
    { cookie: prepared.cookie, body: { expectedVersion: prepared.version } },
  );
  const planId = (
    generated.body["plans"] as Array<{ plan: { planId: string } }>
  )[0]!.plan.planId;

  let workspace = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}`,
    { cookie: prepared.cookie },
  );

  // 學生自己把兩門衝堂的課同時放進方案。
  const modified = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/${planId}/modify`,
    {
      cookie: prepared.cookie,
      body: {
        expectedVersion: workspace.body["version"],
        selection: [
          { offeringId: `${SEMESTER}:TST301:A`, locked: false },
          { offeringId: `${SEMESTER}:TST302:A`, locked: false },
        ],
      },
    },
  );
  assert.equal(modified.status, 200);
  const modifiedPlan = modified.body["plan"] as {
    planId: string;
    validation: { passed: boolean };
  };
  assert.equal(modifiedPlan.validation.passed, false);

  workspace = await call("GET", `/agent-workspaces/${prepared.workspaceId}`, {
    cookie: prepared.cookie,
  });
  const confirmed = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/${modifiedPlan.planId}/confirm`,
    {
      cookie: prepared.cookie,
      body: { expectedVersion: workspace.body["version"] },
    },
  );

  assert.equal(confirmed.status, 409);
  assert.match(String(confirmed.body["error"]), /衝堂/);
});

test("通過驗證的方案可以確認，狀態變成 CONFIRMED", async () => {
  importCatalog(catalogFile(spread(10)));
  const prepared = await prepareWorkspace();

  const generated = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/generate`,
    { cookie: prepared.cookie, body: { expectedVersion: prepared.version } },
  );
  const planId = (
    generated.body["plans"] as Array<{ plan: { planId: string } }>
  )[0]!.plan.planId;

  const workspace = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}`,
    { cookie: prepared.cookie },
  );
  const confirmed = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/${planId}/confirm`,
    {
      cookie: prepared.cookie,
      body: { expectedVersion: workspace.body["version"] },
    },
  );

  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.body["status"], "CONFIRMED");
  assert.ok(confirmed.body["confirmedAt"]);
});

// --- 開課目錄 -----------------------------------------------------------

test("開課目錄回傳抓取日期與保鮮狀態", async () => {
  importCatalog(catalogFile(spread(6)));
  const { cookie } = await signIn();

  const response = await call("GET", `/course-offerings?semester=${SEMESTER}`, {
    cookie,
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body["semester"], SEMESTER);
  assert.equal((response.body["offerings"] as unknown[]).length, 6);

  const status = response.body["status"] as { stale: boolean; ageDays: number };
  assert.equal(status.stale, false);
  assert.equal(typeof status.ageDays, "number");
});

test("沒有匯入的學期回 404，說明是目錄還沒匯入", async () => {
  const { cookie } = await signIn();
  const response = await call("GET", "/course-offerings?semester=777-1", {
    cookie,
  });
  assert.equal(response.status, 404);
  assert.match(String(response.body["error"]), /還沒匯入/);
});

test("單筆班別查得到，不存在的回 404 且不洩漏內部資訊", async () => {
  importCatalog(catalogFile(spread(6)));
  const { cookie } = await signIn();

  const found = await call(
    "GET",
    `/course-offerings/${encodeURIComponent(`${SEMESTER}:TST210:A`)}`,
    { cookie },
  );
  assert.equal(found.status, 200);
  assert.equal(found.body["courseCode"], "TST210");

  const missing = await call("GET", "/course-offerings/nope", { cookie });
  assert.equal(missing.status, 404);
  assert.ok(!/node:internal|[A-Z]:\//.test(missing.text));
});

// ---------------------------------------------------------------------------
// 對話整合：排課請求走確定性路線
// ---------------------------------------------------------------------------

/**
 * 這幾項直接驗 2026-12-06 那個失敗有沒有被修掉：學生問
 * 「根據我的修課紀錄幫我預排下學期的課表然後生成圖片給我」，
 * 系統回答「我無法生成課表或圖片」。
 *
 * **這條路不會呼叫語言模型**（樣式比對命中後整段回答由程式組出來），
 * 所以這些測試不花 API 額度 —— trace 裡的「未呼叫語言模型」就是證據。
 */
const PLANNING_REQUEST =
  "根據我的修課紀錄幫我預排下學期的課表然後生成圖片給我";

async function askPlanning(cookie: string, request = PLANNING_REQUEST) {
  const conversation = await call("POST", "/conversations", {
    cookie,
    body: { title: "排課測試" },
  });
  assert.equal(conversation.status, 201, conversation.text);

  const run = await call("POST", "/agent/runs", {
    cookie,
    body: {
      scenarioId: "free-text",
      request,
      conversationId: conversation.body["id"],
    },
  });
  assert.equal(run.status, 201, run.text);
  return run.body as {
    state: string;
    answer: string;
    outcome: string;
    visual: {
      kind: string;
      actions?: Array<{ label: string; href: string }>;
      metrics?: Array<{ value: number }>;
    } | null;
    trace: Array<{ title: string; detail: string }>;
  };
}

test("排課請求不再回「我無法生成課表」，而且不呼叫語言模型", async () => {
  const { cookie } = await signIn();
  const run = await askPlanning(cookie);

  assert.ok(!/我無法(生成|產生|提供)?課表/.test(run.answer), run.answer);
  assert.ok(run.answer.includes("可以"));
  // 證據：這一則回答沒有花任何 API 額度。
  assert.ok(
    run.trace.some((item) => item.title === "未呼叫語言模型"),
    "trace 應該記下沒有呼叫模型",
  );
  assert.ok(
    run.trace.some((item) => item.title.startsWith("course_planner ·")),
    "trace 應該記下走了規劃器路線",
  );
});

test("沒有修課紀錄時，回答附一顆開啟上傳對話框的按鈕", async () => {
  const { cookie } = await signIn();
  const run = await askPlanning(cookie);

  const actions = run.visual?.actions ?? [];
  assert.equal(actions.length, 1);
  assert.equal(actions[0]!.href, "#student-records");
  assert.ok(actions[0]!.label.length > 0);
  assert.ok(run.answer.includes("圖片"), "要說明為什麼不是圖片");
});

test("通識查詢完整計數，延伸按鈕經確認後執行並保留學期", async () => {
  const { cookie } = await signIn();
  const conversation = await call("POST", "/conversations", { cookie, body: {} });
  assert.equal(conversation.status, 201);
  const conversationId = conversation.body["id"];
  const ask = (request: string, scenarioId = "custom") =>
    call("POST", "/agent/runs", { cookie, body: { scenarioId, request, conversationId } });
  const initial = await ask("115-2 有哪些通識課？");
  assert.equal(initial.status, 201, initial.text);
  assert.match(String(initial.body["answer"]), /77 門、122 個班別/);
  assert.match(String(initial.body["answer"]), /以下是部分課程/);
  const visual = initial.body["visual"] as {
    courseBrowse?: { semester: string };
    followUps?: Array<{ label: string; request: string }>;
  };
  assert.equal(visual.courseBrowse?.semester, "115-2");
  const full = visual.followUps?.find((item) => item.label === "查看完整清單");
  assert.ok(full);
  const before = await call("GET", `/conversations/${conversationId}/runs`, { cookie });
  assert.equal(before.status, 200, before.text);
  assert.equal((JSON.parse(before.text) as unknown[]).length, 1);
  const list = await ask(full.request, "follow-up-query");
  assert.equal(list.status, 201, list.text);
  assert.equal(String(list.body["answer"]).match(/^- [A-Z]+\d+/gm)?.length, 77);
  const tuesday = await ask("那週二呢？");
  assert.equal(tuesday.status, 201, tuesday.text);
  assert.match(String(tuesday.body["answer"]), /115-2.*星期二/);
  assert.doesNotMatch(String(tuesday.body["answer"]), /77 門、122 個班別/);
  const period = await ask("第 6 到第 8 節");
  assert.equal(period.status, 201, period.text);
  assert.match(String(period.body["answer"]), /星期二、第 6–8 節/);
});

test("軍訓門數會詢問是否安排軍訓，按鈕和簡短肯定都能查詢同學期的各班時段", async () => {
  const { cookie } = await signIn();
  for (const acceptWithText of [false, true]) {
    const conversation = await call("POST", "/conversations", { cookie, body: {} });
    assert.equal(conversation.status, 201);
    const conversationId = conversation.body["id"];
    const ask = (request: string, scenarioId = "custom") =>
      call("POST", "/agent/runs", { cookie, body: { scenarioId, request, conversationId } });

    const initial = await ask("115-2 有幾門軍訓可以選？");
    assert.equal(initial.status, 201, initial.text);
    assert.match(String(initial.body["answer"]), /4 門軍訓選修、4 個班別/);
    assert.match(String(initial.body["answer"]), /想把軍訓排進 115-2 的課表嗎？/);
    assert.doesNotMatch(String(initial.body["answer"]), /規章資料的初步整理|星期三第/);
    assert.equal(initial.body["modelProvider"], null);
    const visual = initial.body["visual"] as {
      followUps: Array<{ label: string; request: string }>;
      sources: Array<{ qaId: string; effectiveYear: string }>;
    };
    const [followUp] = visual.followUps;
    assert.equal(followUp?.label, "查看軍訓時段");
    assert.equal(visual.sources[0]?.qaId, "DEPT-OFFERING-1152-903");
    assert.equal(visual.sources[0]?.effectiveYear, "115-2");

    const before = await call("GET", `/conversations/${conversationId}/runs`, { cookie });
    assert.equal(before.status, 200, before.text);
    assert.equal((JSON.parse(before.text) as unknown[]).length, 1);
    const schedule = acceptWithText ? await ask("好") : await ask(followUp!.request, "follow-up-query");
    assert.equal(schedule.status, 201, schedule.text);
    const answer = String(schedule.body["answer"]);
    assert.match(answer, /115-2/);
    assert.deepEqual([...answer.matchAll(/^- (MT\d+)/gm)].map((match) => match[1]), ["MT110", "MT111", "MT112", "MT114"]);
    assert.match(answer, /MT110 國防政策（A 班） · 星期三第 7–8 節/);
    assert.doesNotMatch(answer, /想把軍訓排進/);
  }
});

test("各類課程與指定課名都會提出對應的時段查詢，並保留原學期和篩選條件", async () => {
  const { cookie } = await signIn();
  const cases = [
    { request: "115-2 有幾門英文課可以選？", subject: "英文", source: "DEPT-OFFERING-1152-906", code: /\b(?:EL|LC)\d+/ },
    { request: "115-2 國文有哪些？", subject: "國文", source: "DEPT-OFFERING-1152-901", code: /\bCL(?:148|166)\b/ },
    { request: "115-2 有哪些體育課？", subject: "體育", source: "DEPT-OFFERING-1152-904", code: /\bPL\d+/ },
    { request: "115-2 有哪些探索跨域課程？", subject: "探索跨域", source: "DEPT-OFFERING-1152-909", code: /\bEX[A-Z]\d+/ },
    { request: "115-2 有哪些外語課？", subject: "外語", source: "DEPT-OFFERING-1152-906", code: /\bEL\d+/ },
    { request: "115-2 電機乙組有哪些課？", subject: "電機乙組", source: "DEPT-OFFERING-1152", code: /\bEEB\d+/ },
    { request: "115-2 的資料結構幾學分？", subject: "資料結構", source: "DEPT-OFFERING-1152", code: /EEB113 資料結構（A 班） · 星期五第 6–8 節/ },
    { request: "115-2 星期二有哪些英語授課通識？", subject: "通識", source: "DEPT-OFFERING-1152-901", code: /星期二第\s*\d/ },
  ];
  for (const [index, { request, subject, source, code }] of cases.entries()) {
    const conversation = await call("POST", "/conversations", { cookie, body: {} });
    assert.equal(conversation.status, 201);
    const conversationId = conversation.body["id"];
    const ask = (question: string, scenarioId = "custom") =>
      call("POST", "/agent/runs", { cookie, body: { scenarioId, request: question, conversationId } });
    const initial = await ask(request);
    assert.equal(initial.status, 201, initial.text);
    assert.equal(initial.body["modelProvider"], null, request);
    assert.match(String(initial.body["answer"]), new RegExp(`想把${subject}`), request);
    const visual = initial.body["visual"] as {
      followUps: Array<{ label: string; request: string }>;
      sources: Array<{ qaId: string }>;
    };
    assert.equal(visual.sources[0]?.qaId, source, request);
    const proposal = visual.followUps.find((item) => /^查看.*時段$/.test(item.label));
    assert.ok(proposal, request);
    const confirmed = index % 2 === 0 ? await ask("好") : await ask(proposal.request, "follow-up-query");
    assert.equal(confirmed.status, 201, confirmed.text);
    const answer = String(confirmed.body["answer"]);
    assert.match(answer, /115-2/, request);
    assert.match(answer, code, request);
    assert.doesNotMatch(answer, /想把.*排進/, request);
    if (subject === "英文") {
      assert.doesNotMatch(answer, /日語|法語|華語/);
      const tuesday = await ask("那星期二呢？");
      assert.equal(tuesday.status, 201, tuesday.text);
      const filtered = String(tuesday.body["answer"]);
      assert.match(filtered, /115-2 公開開課清單的英文（星期二）/);
      assert.match(filtered, /星期二第\s*\d/);
      assert.doesNotMatch(filtered, /想把.*排進/);
    }
    if (subject === "通識") assert.match(answer, /（星期二、英語授課）/);
  }
});

test("追問「有哪些是星期三的」會沿用上一輪的英文課範圍，不轉給知識庫檢索", async () => {
  const { cookie } = await signIn();
  const conversation = await call("POST", "/conversations", { cookie, body: {} });
  assert.equal(conversation.status, 201);
  const ask = (request: string) =>
    call("POST", "/agent/runs", { cookie, body: { scenarioId: "custom", request, conversationId: conversation.body["id"] } });

  const initial = await ask("115-2 有哪些英文課可以選?");
  assert.equal(initial.status, 201, initial.text);
  assert.match(String(initial.body["answer"]), /115-2 公開開課清單的英文共 21 門、133 個班別/);

  const filtered = await ask("有哪些是星期三的");
  assert.equal(filtered.status, 201, filtered.text);
  const answer = String(filtered.body["answer"]);
  assert.match(answer, /115-2 公開開課清單的英文（星期三）/);
  assert.equal(filtered.body["modelProvider"], null);
  // 這句原本落到知識庫檢索，回成「沒有找到正規解答」的一般說法。
  assert.equal(filtered.body["state"], "ANSWERED");
  assert.doesNotMatch(answer, /未經 RAG 確認|沒有找到正規解答|以上沒有校內條文依據/);
});

test("同時詢問兩類開課時會先確認查詢範圍，缺少資料的學期會提供可查的學期", async () => {
  const { cookie } = await signIn();
  const conversation = await call("POST", "/conversations", { cookie, body: {} });
  assert.equal(conversation.status, 201);
  const ask = (request: string) =>
    call("POST", "/agent/runs", { cookie, body: { scenarioId: "custom", request, conversationId: conversation.body["id"] } });
  const multiple = await ask("115-2 有哪些國文和體育課？");
  const missing = await ask("116-2 有哪些國文課？");
  assert.equal(multiple.status, 201, multiple.text);
  assert.equal(missing.status, 201, missing.text);
  assert.match(String(multiple.body["answer"]), /想先看 115-2 的哪一類/);
  assert.deepEqual((multiple.body["visual"] as { followUps: unknown[] }).followUps, [
    { label: "查看體育開課清單", request: "查詢 115-2 體育 開課清單" },
    { label: "查看國文開課清單", request: "查詢 115-2 國文 開課清單" },
  ]);
  assert.match(String(missing.body["answer"]), /尚未收錄 116-2 的國文開課清單/);
  assert.match(String(missing.body["answer"]), /可查詢 115-2/);
});

test("條件齊備時，一句話就排出課表並附進規劃頁的連結", async () => {
  importCatalog(catalogFile(spread(10)));
  const prepared = await prepareWorkspace();

  const run = await askPlanning(prepared.cookie);

  assert.equal(run.state, "ANSWERED");
  assert.equal(run.visual?.kind, "metrics");
  assert.ok((run.visual?.metrics ?? []).length > 0, "要列出每個方案的學分");
  assert.ok(run.answer.includes("Plan A"));
  assert.ok(run.answer.includes("以畢業缺口為主要排序依據"));
  assert.ok(
    run.answer.includes("通識") && run.answer.includes("先修"),
    "兩個範圍限制必須隨結果一起講",
  );

  const actions = run.visual?.actions ?? [];
  assert.equal(actions.length, 1);
  assert.equal(actions[0]!.href, `/workspace/${prepared.workspaceId}`);

  // 真的排進去了：規劃頁的清單打開就看得到同一份。
  const plans = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}/plans`,
    { cookie: prepared.cookie },
  );
  assert.equal(plans.status, 200);
  assert.ok((plans.body["plans"] as unknown[]).length > 0);

  const explanation = await askPlanning(prepared.cookie, "為什麼這樣排課");
  assert.ok(explanation.answer.includes("以畢業缺口為主要排序依據"));
  assert.ok(explanation.answer.includes("時間代碼"));
  const afterExplanation = await call(
    "GET",
    `/agent-workspaces/${prepared.workspaceId}/plans`,
    { cookie: prepared.cookie },
  );
  assert.equal(afterExplanation.status, 200);
  assert.deepEqual(afterExplanation.body["plans"], plans.body["plans"]);
});

test("規章問題不會被排課路線攔走", async () => {
  // 「下學期可以修幾學分」問的是規定，答案必須走 RAG 而不是排課。
  // 這一題會呼叫語言模型，所以不在這裡發出 —— 改為直接驗樣式比對，
  // 避免測試花 API 額度。
  const { inferCoursePlanningRequest } = await import("../lib/intent");
  assert.equal(inferCoursePlanningRequest("下學期可以修幾學分"), false);
  assert.equal(inferCoursePlanningRequest("課程滿了，要怎麼加簽"), false);
});
