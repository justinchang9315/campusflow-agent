/**
 * Agent Workspace 生命週期的 HTTP 層測試。封測待辦清單 §4.1。
 *
 * 2026-11-20 這些端點有過 36 項實機測試，但那是一支一次性腳本，不在 repo 裡 ——
 * 跑過一次就沒有了，之後的改動沒有任何東西擋著。這一支把其中會因為改動而
 * 壞掉的部分搬進回歸測試。
 *
 * 不重複的部分：`lib/agent-workspace/repository.test.ts`（18 項）已經驗過
 * 狀態機、到期時間與 8 小時上限的計算；`course-planner.http.test.ts` 驗過
 * plans 與 preferences 那幾支。這裡只驗 lifecycle 端點本身：
 * 建立、讀取、延長、完成、取消，以及它們的擁有權與版本檢查。
 */
import "../lib/test-env";

import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import app from "../app";
import { SESSION_COOKIE, createSession, createUser } from "../lib/auth";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", () => resolve()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

test.after(() => {
  server.close();
});

let counter = 0;

async function signUp(prefix: string) {
  const username = `${prefix}-${(counter += 1)}`;
  const user = await createUser({ username, password: "issued-password" });
  return { user, cookie: `${SESSION_COOKIE}=${createSession(user.id).token}` };
}

type WorkspaceView = { workspaceId: string; status: string; version: number; expiresAt: string };

async function call(path: string, init: RequestInit & { cookie?: string }) {
  const { cookie, ...rest } = init;
  const response = await fetch(`${baseUrl}${path}`, {
    ...rest,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: () => JSON.parse(text) as Record<string, unknown>,
  };
}

const createWorkspace = async (cookie: string): Promise<WorkspaceView> => {
  const created = await call("/agent-workspaces", { method: "POST", cookie, body: "{}" });
  assert.equal(created.status, 200, created.text);
  return created.json() as unknown as WorkspaceView;
};

test("未登入時每一支都回 401", async () => {
  // GET 與 DELETE 不帶 body —— fetch 對 GET 帶 body 會直接丟 TypeError。
  for (const [method, path, body] of [
    ["POST", "/agent-workspaces", "{}"],
    ["GET", "/agent-workspaces/anything", undefined],
    ["POST", "/agent-workspaces/anything/extend", "{}"],
    ["POST", "/agent-workspaces/anything/complete", "{}"],
    ["DELETE", "/agent-workspaces/anything", undefined],
  ] as const) {
    const response = await call(path, { method, body });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test("同一個登入階段重複建立會拿回同一個工作區，不會每次都開新的", async () => {
  const { cookie } = await signUp("ws-reuse");
  const first = await createWorkspace(cookie);
  const second = await createWorkspace(cookie);
  assert.equal(second.workspaceId, first.workspaceId);
});

test("別人的工作區回 404 而不是 403，擁有者自己讀得到", async () => {
  const owner = await signUp("ws-owner");
  const stranger = await signUp("ws-stranger");
  const workspace = await createWorkspace(owner.cookie);

  for (const [method, path, body] of [
    ["GET", `/agent-workspaces/${workspace.workspaceId}`, undefined],
    ["POST", `/agent-workspaces/${workspace.workspaceId}/extend`, '{"hours":1,"expectedVersion":0}'],
    ["POST", `/agent-workspaces/${workspace.workspaceId}/complete`, '{"expectedVersion":0}'],
    ["DELETE", `/agent-workspaces/${workspace.workspaceId}`, undefined],
  ] as const) {
    const response = await call(path, { method, cookie: stranger.cookie, body });
    assert.equal(response.status, 404, `${method} ${path} 應回 404`);
  }

  const own = await call(`/agent-workspaces/${workspace.workspaceId}`, {
    method: "GET",
    cookie: owner.cookie,
  });
  assert.equal(own.status, 200);
});

test("同一個帳號換了登入階段也拿不到舊工作區 —— 擁有權綁的是 session 不是帳號", async () => {
  const { user, cookie } = await signUp("ws-session");
  const workspace = await createWorkspace(cookie);

  // 私人摘要的隔離鍵是 cookie token。若換一個 session 就能接手舊工作區，
  // 那個隔離等於沒有。
  const anotherCookie = `${SESSION_COOKIE}=${createSession(user.id).token}`;
  const response = await call(`/agent-workspaces/${workspace.workspaceId}`, {
    method: "GET",
    cookie: anotherCookie,
  });
  assert.equal(response.status, 404);
});

test("版本不符的延長回 409，而且工作區沒有被改動", async () => {
  const { cookie } = await signUp("ws-version");
  const workspace = await createWorkspace(cookie);

  const stale = await call(`/agent-workspaces/${workspace.workspaceId}/extend`, {
    method: "POST",
    cookie,
    body: JSON.stringify({ hours: 1, expectedVersion: workspace.version + 99 }),
  });
  assert.equal(stale.status, 409);

  const after = await call(`/agent-workspaces/${workspace.workspaceId}`, { method: "GET", cookie });
  const view = after.json() as unknown as WorkspaceView;
  assert.equal(view.version, workspace.version, "失敗的請求不該改動版本");
  assert.equal(view.expiresAt, workspace.expiresAt, "失敗的請求不該改動到期時間");
});

test("延長把到期時間往後推，缺 expectedVersion 是 400", async () => {
  const { cookie } = await signUp("ws-extend");
  const workspace = await createWorkspace(cookie);

  assert.equal(
    (
      await call(`/agent-workspaces/${workspace.workspaceId}/extend`, {
        method: "POST",
        cookie,
        body: "{}",
      })
    ).status,
    400,
  );

  const extended = await call(`/agent-workspaces/${workspace.workspaceId}/extend`, {
    method: "POST",
    cookie,
    body: JSON.stringify({ hours: 1, expectedVersion: workspace.version }),
  });
  assert.equal(extended.status, 200, extended.text);
  const view = extended.json() as unknown as WorkspaceView;
  assert.ok(
    Date.parse(view.expiresAt) > Date.parse(workspace.expiresAt),
    "到期時間應該往後推",
  );
});

test("完成之後不能再延長，狀態查得到而不是變成 404", async () => {
  const { cookie } = await signUp("ws-complete");
  const workspace = await createWorkspace(cookie);

  const completed = await call(`/agent-workspaces/${workspace.workspaceId}/complete`, {
    method: "POST",
    cookie,
    body: JSON.stringify({ expectedVersion: workspace.version }),
  });
  assert.equal(completed.status, 200, completed.text);
  assert.equal((completed.json() as unknown as WorkspaceView).status, "COMPLETED");

  // 已終結的工作區照實回傳狀態。回 404 的話，介面只能顯示「找不到」，
  // 學生分不出資料是正常清除還是出錯了。
  const read = await call(`/agent-workspaces/${workspace.workspaceId}`, { method: "GET", cookie });
  assert.equal(read.status, 200);
  assert.equal((read.json() as unknown as WorkspaceView).status, "COMPLETED");

  const extend = await call(`/agent-workspaces/${workspace.workspaceId}/extend`, {
    method: "POST",
    cookie,
    body: JSON.stringify({
      hours: 1,
      expectedVersion: (read.json() as unknown as WorkspaceView).version,
    }),
  });
  assert.equal(extend.status, 404, "完成之後不該還能延長");
});

test("取消回 204，而且可以重複呼叫不報錯", async () => {
  const { cookie } = await signUp("ws-cancel");
  const workspace = await createWorkspace(cookie);

  assert.equal(
    (await call(`/agent-workspaces/${workspace.workspaceId}`, { method: "DELETE", cookie })).status,
    204,
  );
  // 第二次：狀態已經是 CANCELLED，不是 live，但擁有權仍然成立。
  // 回 204 而不是錯誤 —— 重按一次「清除我的資料」不該看到紅字。
  assert.equal(
    (await call(`/agent-workspaces/${workspace.workspaceId}`, { method: "DELETE", cookie })).status,
    204,
  );
});

test("錯誤回應不含路徑、堆疊或內部模組名稱", async () => {
  const { cookie } = await signUp("ws-leak");
  for (const response of [
    await call("/agent-workspaces/does-not-exist", { method: "GET", cookie }),
    await call("/agent-workspaces/does-not-exist/extend", {
      method: "POST",
      cookie,
      body: "{}",
    }),
  ]) {
    assert.ok(
      !/node:internal|[A-Z]:\\|\/Users\/|at\s+\w+\s+\(/.test(response.text),
      `回應洩漏了內部資訊：${response.text}`,
    );
  }
});
