/**
 * 「用一句話改課表」這個端點的 HTTP 層測試。
 *
 * 解譯本身由 edit-command.test.ts 負責；這一層驗的是**它有沒有把該擋的擋在
 * 花錢之前**，以及回傳的 selection 真的能套用：
 *
 *   - 沒登入 401、別人的工作區 404
 *   - 選了不可用的模型 409，不認得的 400 —— 和對話那條路同一組訊息
 *   - 付費額度用滿 429，而且自架模型不受影響（也就是說額度是真的在記帳）
 *   - 模型連不上 502，並告訴學生還有「直接點週課表」這條不經過模型的路
 *   - 回傳的 selection 丟進 modify 之後，方案真的變了
 *
 * 模型呼叫被攔下來，所以這一支不花額度，也不需要網路。
 */
import "../lib/test-env";

Object.assign(process.env, {
  LLM_PROVIDER: "ollama",
  EMBEDDING_PROVIDER: "ollama",
  OLLAMA_BASE_URL: "http://127.0.0.1:11435",
  OLLAMA_CHAT_MODEL: "qwen3:8b",
  OLLAMA_EMBEDDING_MODEL: "bge-m3",
  OPENAI_API_KEY: "test-openai-key",
  OPENAI_CHAT_MODEL: "gpt-4o-mini",
  OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
  GEMINI_API_KEY: "test-gemini-key",
  GEMINI_CHAT_MODEL: "gemini-3.8-flash",
  GEMINI_EMBEDDING_MODEL: "gemini-embedding-001",
  PAID_RUNS_PER_DAY: "1",
});

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AddressInfo } from "node:net";

const { default: app } = await import("../app");
const { SESSION_COOKIE, createUser } = await import("../lib/auth");
const { config } = await import("../lib/config");
const { replaceIndex } = await import("../lib/rag/store");
const { importCatalog } = await import("../lib/course-catalog/repository");
const sessionStore = await import("../lib/student-records/session-store");

import type { CatalogFile, CatalogOffering } from "../lib/course-catalog/types";
import type { ParseResult } from "../lib/student-records/types";

const SEMESTER = "115-2";

// 自架與 OpenAI 都建一份索引，兩家才會是「可用」。Gemini 刻意不建 ——
// 有金鑰但沒索引是 409 的那一種不可用。
for (const provider of ["ollama", "openai"] as const) {
  replaceIndex(
    [
      {
        id: "TEST#1",
        docId: "TEST",
        title: "測試",
        source: "",
        effectiveYear: "114",
        text: "測試用知識庫段落。",
        embedding: [1, 0],
      },
    ],
    { provider, model: config[provider].embeddingModel },
  );
}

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
    sourceSha256: "c".repeat(64),
    reviewStatus: "測試資料",
    offerings,
  };
}

function spread(count: number): CatalogOffering[] {
  return Array.from({ length: count }, (_, index) =>
    offering({
      courseCode: `TST2${String(10 + index)}`,
      courseName: `測試課程 ${index}`,
      scheduleCodes: [
        `${(index % 5) + 1}${String(Math.floor(index / 5) + 2).padStart(2, "0")}`,
      ],
    }),
  );
}

// --- 測試用伺服器 -------------------------------------------------------

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const realFetch = globalThis.fetch;

test.after(() => {
  server.close();
});

type Json = Record<string, unknown>;

async function call(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<{ status: number; body: Json; text: string; cookie?: string }> {
  const response = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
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

/**
 * 只攔模型呼叫，其他 fetch 照常送出。
 *
 * 這一層測試自己就是用 fetch 打本機伺服器的，所以不能像單元測試那樣
 * 把 fetch 整個換掉 —— 換掉之後連測試自己的請求都出不去。
 */
function stubModel(t: TestContext, reply: string | (() => never)): { calls: number } {
  const state = { calls: 0 };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const target = new URL(String(url));
    const isModelCall =
      target.pathname === "/api/chat" ||
      target.pathname === "/v1/chat/completions" ||
      target.pathname.endsWith(":generateContent");
    if (!isModelCall) return realFetch(url, init);

    state.calls += 1;
    if (typeof reply !== "string") reply();
    if (target.pathname === "/v1/chat/completions") {
      return Response.json({ choices: [{ message: { content: reply } }] });
    }
    if (target.pathname.endsWith(":generateContent")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: reply }] } }] });
    }
    return Response.json({ message: { content: reply } });
  });
  return state;
}

let userCounter = 0;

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

/** 登入 → 確認摘要 → 存規劃條件 → 產生方案，回傳可以直接下指令的狀態。 */
async function prepare() {
  userCounter += 1;
  const username = `plan-edit-${userCounter}`;
  const password = "Test-Password-123";
  const user = await createUser({ username, password, displayName: username });
  const login = await call("POST", "/auth/login", { body: { username, password } });
  assert.equal(login.status, 200, login.text);
  const cookie = login.cookie!;
  const token = cookie.slice(`${SESSION_COOKIE}=`.length);

  const preview = sessionStore.createStudentRecordPreview(token, parseResult(), {
    parse: true,
    summary: true,
    externalLlm: true,
  });
  const confirmed = sessionStore.confirmStudentRecordPreview(
    token,
    preview.previewId,
    user.id,
  );
  assert.ok(confirmed);
  const workspaceId = confirmed.workspaceId;

  const workspace = await call("GET", `/agent-workspaces/${workspaceId}`, { cookie });
  const saved = await call("PUT", `/agent-workspaces/${workspaceId}/preferences`, {
    cookie,
    body: {
      targetSemester: SEMESTER,
      currentGrade: 2,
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
  });
  assert.equal(saved.status, 200, saved.text);

  const refreshed = await call("GET", `/agent-workspaces/${workspaceId}`, { cookie });
  const version = refreshed.body["version"] as number;

  const generated = await call("POST", `/agent-workspaces/${workspaceId}/plans/generate`, {
    cookie,
    body: { expectedVersion: version },
  });
  assert.equal(generated.status, 200, generated.text);
  const plans = generated.body["plans"] as Array<{
    plan: { planId: string; courses: Array<{ offeringId: string; courseName: string }> };
  }>;
  assert.ok(plans.length > 0, "測試前置應該產生出方案");

  const latest = await call("GET", `/agent-workspaces/${workspaceId}`, { cookie });
  return {
    cookie,
    workspaceId,
    planId: plans[0]!.plan.planId,
    courses: plans[0]!.plan.courses,
    version: latest.body["version"] as number,
  };
}

function editPath(workspaceId: string, planId: string): string {
  return `/agent-workspaces/${workspaceId}/plans/${planId}/interpret-edit`;
}

const DROP_FIRST = '{"drop":["P1"],"add":[],"lock":[],"unlock":[]}';

// --- 測試 ---------------------------------------------------------------

test("沒登入拿不到指令解析", async () => {
  const response = await call(
    "POST",
    editPath("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"),
    { body: { message: "移掉第一門" } },
  );
  assert.equal(response.status, 401);
});

test("一句話改課表：解析後套用回去，方案真的少一門", async (t) => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepare();
  const model = stubModel(t, DROP_FIRST);

  const first = prepared.courses[0]!;
  const interpreted = await call("POST", editPath(prepared.workspaceId, prepared.planId), {
    cookie: prepared.cookie,
    body: { message: `把${first.courseName}移掉`, modelProvider: "ollama" },
  });

  assert.equal(interpreted.status, 200, interpreted.text);
  assert.equal(model.calls, 1, "一則指令只呼叫模型一次");
  assert.equal(interpreted.body["understood"], true);
  assert.equal(interpreted.body["changed"], true);
  assert.equal(interpreted.body["modelProvider"], "ollama");
  assert.deepEqual(
    (interpreted.body["removed"] as Array<{ courseName: string }>).map((c) => c.courseName),
    [first.courseName],
  );

  const selection = interpreted.body["selection"] as Array<{ offeringId: string }>;
  assert.equal(selection.length, prepared.courses.length - 1);
  assert.ok(!selection.some((entry) => entry.offeringId === first.offeringId));

  // 真正的寫入走既有的 modify —— 自然語言沒有自己的寫入路徑。
  const applied = await call(
    "POST",
    `/agent-workspaces/${prepared.workspaceId}/plans/${prepared.planId}/modify`,
    {
      cookie: prepared.cookie,
      body: { expectedVersion: prepared.version, selection },
    },
  );
  assert.equal(applied.status, 200, applied.text);
  const plan = applied.body["plan"] as { courses: Array<{ offeringId: string }> };
  assert.equal(plan.courses.length, prepared.courses.length - 1);
  assert.ok(!plan.courses.some((course) => course.offeringId === first.offeringId));
});

test("空指令或太長的指令回 400，而且沒有呼叫模型", async (t) => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepare();
  const model = stubModel(t, DROP_FIRST);

  for (const message of ["", "字".repeat(401)]) {
    const response = await call("POST", editPath(prepared.workspaceId, prepared.planId), {
      cookie: prepared.cookie,
      body: { message },
    });
    assert.equal(response.status, 400, response.text);
  }
  assert.equal(model.calls, 0);
});

test("不認得的供應商回 400，有金鑰但沒索引的回 409，都在花錢之前", async (t) => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepare();
  const model = stubModel(t, DROP_FIRST);

  const unknown = await call("POST", editPath(prepared.workspaceId, prepared.planId), {
    cookie: prepared.cookie,
    body: { message: "移掉第一門", modelProvider: "grok" },
  });
  assert.equal(unknown.status, 400, unknown.text);
  assert.match(String(unknown.body["error"]), /不認得的模型供應商/);

  const unavailable = await call("POST", editPath(prepared.workspaceId, prepared.planId), {
    cookie: prepared.cookie,
    body: { message: "移掉第一門", modelProvider: "gemini" },
  });
  assert.equal(unavailable.status, 409, unavailable.text);
  assert.match(String(unavailable.body["error"]), /索引/);
  // 不可用的原因不該洩漏金鑰設定狀態或內部路徑。
  assert.doesNotMatch(String(unavailable.body["error"]), /GEMINI_API_KEY|src[\\/]|node:internal/);

  assert.equal(model.calls, 0, "被擋下的請求不該呼叫模型");
});

test("別的帳號拿到 id 也只會得到 404", async (t) => {
  importCatalog(catalogFile(spread(8)));
  const owner = await prepare();
  const intruder = await prepare();
  const model = stubModel(t, DROP_FIRST);

  const response = await call("POST", editPath(owner.workspaceId, owner.planId), {
    cookie: intruder.cookie,
    body: { message: "移掉第一門" },
  });
  assert.equal(response.status, 404, response.text);
  assert.equal(model.calls, 0);
});

test("模型連不上時回 502，並指出不經過模型的那條路", async (t) => {
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepare();
  stubModel(t, () => {
    throw new TypeError("fetch failed");
  });

  const response = await call("POST", editPath(prepared.workspaceId, prepared.planId), {
    cookie: prepared.cookie,
    body: { message: "移掉第一門", modelProvider: "ollama" },
  });

  assert.equal(response.status, 502, response.text);
  assert.match(String(response.body["error"]), /週課表/);
  assert.doesNotMatch(String(response.body["error"]), /src[\\/]|node:internal|Error:/);
});

test("付費模型的每日額度把這條路也算進去，自架不計入", async (t) => {
  assert.equal(config.paidRunsPerDay, 1, "這一題靠上限為 1 才測得出記帳");
  importCatalog(catalogFile(spread(8)));
  const prepared = await prepare();
  stubModel(t, DROP_FIRST);

  const path = editPath(prepared.workspaceId, prepared.planId);
  const body = { message: "移掉第一門", modelProvider: "openai" };

  const first = await call("POST", path, { cookie: prepared.cookie, body });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body["modelProvider"], "openai");

  // 同一個人的第二次付費解析就被擋下 —— 第一次有被記帳。
  const second = await call("POST", path, { cookie: prepared.cookie, body });
  assert.equal(second.status, 429, second.text);
  assert.match(String(second.body["error"]), /用滿 1 次/);
  assert.match(String(second.body["error"]), /週課表/);

  // 自架模型不花錢，所以額度用滿之後照樣可用。
  const selfHosted = await call("POST", path, {
    cookie: prepared.cookie,
    body: { message: "移掉第一門", modelProvider: "ollama" },
  });
  assert.equal(selfHosted.status, 200, selfHosted.text);

  // 那一次付費用量也要出現在 /models 的剩餘次數裡。
  const models = await call("GET", "/models", { cookie: prepared.cookie });
  assert.equal(models.status, 200, models.text);
  assert.equal(models.body["paidRunsUsed"], 1);
  assert.equal(models.body["paidRunsPerDay"], 1);
});
