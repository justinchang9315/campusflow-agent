/**
 * 「同學自己選模型」的 HTTP 層測試。
 *
 * 這一層要守的是三件事，都跟錢與誠實有關：
 *
 *   - 選了不能用的模型要明確拒絕，不是悄悄換成預設（選 A 卻由 B 回答，
 *     是同學完全看不出來的錯）。
 *   - 付費模型有每人每日上限。學生可以自己選，但帳是你在付。
 *   - 自架模型不受那個上限影響，否則額度用完就等於整個服務停擺。
 *
 * 三個拒絕路徑都在呼叫引擎之前返回，所以這一支完全不碰網路。
 * FREE_TEXT_MODE=disabled 讓通過檢查的請求走離線回覆，同樣不出門。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AddressInfo } from "node:net";

Object.assign(process.env, {
  AGENT_MODE: "mock",
  FREE_TEXT_MODE: "live",
  LLM_PROVIDER: "ollama",
  EMBEDDING_PROVIDER: "ollama",
  OLLAMA_EMBEDDING_MODEL: "bge-m3",
  // 有金鑰、也會建索引 → 可用，用來測額度
  OPENAI_API_KEY: "test-openai-key",
  OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
  // 有金鑰但不建索引 → 不可用，而且理由必須是「沒有索引」
  GEMINI_API_KEY: "test-gemini-key",
  GEMINI_EMBEDDING_MODEL: "gemini-embedding-001",
  PAID_RUNS_PER_DAY: "1",
  INTENT_CLASSIFIER: "true",
  ALERT_WEBHOOK_URL: "",
});

const { default: app } = await import("../app");
const { SESSION_COOKIE, createUser } = await import("../lib/auth");
const { saveRun } = await import("../lib/agent-engine");
const { replaceIndex } = await import("../lib/rag/store");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

const chunk = {
  id: "TEST#1",
  docId: "TEST",
  title: "畢業學分",
  source: "",
  effectiveYear: "114",
  text: "畢業須修滿 128 學分。",
};
replaceIndex([{ ...chunk, embedding: [1, 0] }], { provider: "ollama", model: "bge-m3" });
replaceIndex([{ ...chunk, embedding: [1, 0] }], {
  provider: "openai",
  model: "text-embedding-3-small",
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

let counter = 0;

const courseQuestion = "115-2 有幾門軍訓可以選？";

function mockProvider(t: TestContext, respond: (url: URL) => Promise<Response>) {
  const originalFetch = globalThis.fetch;
  return t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return url.origin === new URL(baseUrl).origin ? originalFetch(input, init) : respond(url);
  });
}

async function signIn(): Promise<{ cookie: string; userId: string; conversationId: string }> {
  counter += 1;
  const username = `models-test-${counter}`;
  const password = "Test-Password-123";
  const user = await createUser({ username, password, displayName: username });

  const login = await call("POST", "/auth/login", { body: { username, password } });
  assert.equal(login.status, 200, `登入應該成功：${login.text}`);
  assert.ok(login.cookie, "登入要設 cookie");
  const cookie = login.cookie;
  assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`), "cookie 名稱不符");

  const conversation = await call("POST", "/conversations", { cookie, body: {} });
  assert.equal(conversation.status, 201, `建立對話應該成功：${conversation.text}`);

  return { cookie, userId: user.id, conversationId: String(conversation.body["id"]) };
}

function ask(provider: unknown, conversationId: string): Json {
  return {
    scenarioId: "free-text",
    request: "畢業要修幾學分？",
    conversationId,
    ...(provider === undefined ? {} : { modelProvider: provider }),
  };
}

// --- /models ---------------------------------------------------------------

test("沒登入拿不到模型清單", async () => {
  const result = await call("GET", "/models");
  assert.equal(result.status, 401);
});

test("模型清單標出可用與不可用，並附上資料會送到哪裡", async () => {
  const { cookie } = await signIn();
  const result = await call("GET", "/models", { cookie });
  assert.equal(result.status, 200, result.text);

  const providers = result.body["providers"] as Array<Record<string, unknown>>;
  assert.deepEqual(
    providers.map((item) => `${item["provider"]} ${item["available"] ? "可用" : "不可用"}`),
    ["ollama 可用", "openai 可用", "gemini 不可用"],
  );

  // 不可用的理由要指向正確的動作：gemini 有金鑰，缺的是索引
  const gemini = providers[2]!;
  assert.match(String(gemini["unavailableReason"]), /索引/);
  assert.doesNotMatch(String(gemini["unavailableReason"]), /GEMINI_API_KEY/);

  // 校內與校外要分得出來，而且每一家都要有能直接顯示給同學的隱私說明
  assert.deepEqual(providers.map((item) => item["external"]), [false, true, true]);
  assert.match(String(providers[0]!["privacyNote"]), /不會離開校內/);
  assert.match(String(providers[1]!["privacyNote"]), /OpenAI/);

  assert.equal(result.body["paidRunsPerDay"], 1);
  assert.equal(result.body["paidRunsUsed"], 0);

  // 預設只能有一個
  assert.equal(providers.filter((item) => item["isDefault"]).length, 1);
});

// --- 拒絕路徑 --------------------------------------------------------------

test("不認得的模型供應商回 400", async () => {
  const { cookie, conversationId } = await signIn();
  const result = await call("POST", "/agent/runs", {
    cookie,
    body: ask("grok", conversationId),
  });
  assert.equal(result.status, 400, result.text);
  assert.match(String(result.body["error"]), /不認得/);
});

test("選了還沒建索引的模型回 409，而且說得出原因", async () => {
  const { cookie, conversationId } = await signIn();
  const result = await call("POST", "/agent/runs", {
    cookie,
    body: ask("gemini", conversationId),
  });
  assert.equal(result.status, 409, result.text);
  assert.match(String(result.body["error"]), /Gemini/);
  assert.match(String(result.body["error"]), /索引/);
  // 錯誤訊息不得洩漏內部資訊
  assert.doesNotMatch(result.text, /node:internal|\\\\|[A-Za-z]:\\/);
});

// --- 付費額度 --------------------------------------------------------------

test("付費模型用滿每日次數後回 429，自架模型與本機查詢不受影響", async (t) => {
  const { cookie, userId, conversationId } = await signIn();

  // 先記一次付費用量（PAID_RUNS_PER_DAY=1，所以這一次就用滿了）
  saveRun(
    {
      id: `seed-${userId}`,
      conversationId,
      scenarioId: "free-text",
      request: "之前問過的題目",
      state: "ANSWERED",
      outcome: "",
      risk: "L0",
      createdAt: new Date().toISOString(),
      modelProvider: "openai",
      answer: "（先前的回答）",
      visual: null,
      trace: [],
    },
    userId,
  );

  const used = await call("GET", "/models", { cookie });
  assert.equal(used.body["paidRunsUsed"], 1);

  const paid = await call("POST", "/agent/runs", {
    cookie,
    body: ask("openai", conversationId),
  });
  assert.equal(paid.status, 429, paid.text);
  assert.match(String(paid.body["error"]), /已經用滿 1 次/);
  assert.match(String(paid.body["error"]), /校內自架/);
  for (const provider of ["openai", "gemini"]) {
    const local = await call("POST", "/agent/runs", {
      cookie, body: { ...ask(provider, conversationId), request: courseQuestion },
    });
    assert.equal(local.status, 201, local.text);
    assert.equal(local.body["modelProvider"], null);
    assert.match(String(local.body["answer"]), /4 門軍訓選修/);
  }

  mockProvider(t, async (url) => {
    assert.equal(url.pathname, "/api/chat");
    return Response.json({ message: { content: '{"lane":"SMALLTALK"}' } });
  });
  const free = await call("POST", "/agent/runs", {
    cookie,
    body: ask("ollama", conversationId),
  });
  assert.equal(free.status, 201, free.text);
});

test("模型連線失敗可重試，舊故障和新故障都不進入人工核可或扣額度", async (t) => {
  const { cookie, userId, conversationId } = await signIn();
  const calls: string[] = [];
  mockProvider(t, async (url) => {
    calls.push(url.pathname);
    throw new TypeError("test provider offline");
  });
  saveRun({
    id: "legacy-query-failure", conversationId, scenarioId: "custom", request: "舊查詢", state: "AWAITING_APPROVAL",
    outcome: "知識庫工具異常；已轉人工窗口。", risk: "L0", createdAt: new Date().toISOString(), modelProvider: "openai",
    trace: [{ id: "legacy-event", at: new Date().toISOString(), kind: "tool", title: "lookup_qa · TOOL_ERROR", detail: "", status: "blocked" }],
  }, userId);
  const failure = await call("POST", "/agent/runs", { cookie, body: ask("openai", conversationId) });
  assert.equal(failure.status, 201, failure.text);
  assert.equal(failure.body["state"], "QUERY_FAILED");
  assert.equal(failure.body["modelProvider"], null);
  assert.deepEqual(calls, ["/v1/chat/completions", "/v1/embeddings"]);
  assert.equal((await call("GET", "/agent/dashboard", { cookie })).body["activeRuns"], 0);
  assert.equal((await call("GET", "/models", { cookie })).body["paidRunsUsed"], 0);

  const local = await call("POST", "/agent/runs", { cookie, body: { ...ask("openai", conversationId), request: courseQuestion } });
  assert.equal(local.status, 201, local.text);
  assert.match(String(local.body["answer"]), /4 門軍訓選修/);
  assert.equal(calls.length, 2);
  for (const id of [failure.body["id"], "legacy-query-failure"]) {
    const denied = await call("POST", `/agent/runs/${id}/decision`, { cookie, body: { decision: "APPROVE" } });
    assert.equal(denied.status, 404, denied.text);
  }

  const approval = await call("POST", "/agent/runs", {
    cookie, body: { ...ask("gemini", conversationId), scenarioId: "sensitive-approval", request: "請幫我確認櫃門申請" },
  });
  assert.equal(approval.body["state"], "AWAITING_APPROVAL", approval.text);
  assert.equal((await call("GET", "/agent/dashboard", { cookie })).body["activeRuns"], 1);
  const decision = await call("POST", `/agent/runs/${approval.body["id"]}/decision`, { cookie, body: { decision: "DENY" } });
  assert.equal(decision.body["state"], "ABORTED", decision.text);
});

test("後段模型失敗仍計入前段成功的付費操作", async (t) => {
  const { cookie, conversationId } = await signIn();
  let calls = 0;
  mockProvider(t, async (url) => {
    assert.equal(url.pathname, "/v1/chat/completions");
    calls++;
    if (calls > 1) throw new TypeError("test provider offline after classification");
    return Response.json({ choices: [{ message: { content: '{"lane":"GENERAL"}' } }] });
  });
  const failure = await call("POST", "/agent/runs", { cookie, body: ask("openai", conversationId) });
  assert.equal(failure.status, 201, failure.text);
  assert.equal(failure.body["state"], "QUERY_FAILED");
  assert.equal(failure.body["modelProvider"], "openai");
  assert.equal((await call("GET", "/models", { cookie })).body["paidRunsUsed"], 1);
});
