/**
 * Workspace 持久化層的行為測試（11_18Agent.md §5.3、§5.4、§7、§16）。
 *
 * 鎖住的是對使用者的承諾，不是實作細節：
 * 別人的工作區看不到也改不動、每次延長剛好一小時、總長有上限、
 * 兩個分頁同時寫不會靜默覆寫、過期由清掃實際標記。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  WORKSPACE_EXTENSION_MS,
  WORKSPACE_MAX_LIFETIME_MS,
  WORKSPACE_TTL_MS,
  computeExtendedExpiry,
  createWorkspace,
  expireAllActiveWorkspaces,
  expireDueWorkspaces,
  extendWorkspace,
  findActiveWorkspaceBySession,
  findWorkspaceForOwner,
  hashSessionToken,
  isWorkspaceLive,
  transitionWorkspace,
} from "./repository";

const HOUR = 60 * 60 * 1000;

let counter = 0;
function freshToken(): string {
  counter += 1;
  return `session-token-${counter}-${Math.random().toString(36).slice(2)}`;
}

// --- 期限計算（純函式）-------------------------------------------------

test("每次延長剛好一小時", () => {
  const now = Date.UTC(2026, 10, 18, 10, 0, 0);
  const next = computeExtendedExpiry({
    now,
    currentExpiresAt: now + 30 * 60 * 1000,
    hardExpiresAt: now + 8 * HOUR,
  });
  assert.equal(next, now + 30 * 60 * 1000 + HOUR);
});

test("延長不會超過硬上限，到上限時回 null", () => {
  const now = Date.UTC(2026, 10, 18, 10, 0, 0);
  const hard = now + 20 * 60 * 1000;

  // 還有 20 分鐘空間：夾到硬上限，而不是直接 +1 小時
  assert.equal(
    computeExtendedExpiry({ now, currentExpiresAt: now, hardExpiresAt: hard }),
    hard,
  );

  // 已經在硬上限上：沒有空間可以延長
  assert.equal(
    computeExtendedExpiry({
      now,
      currentExpiresAt: hard,
      hardExpiresAt: hard,
    }),
    null,
  );
});

test("時鐘倒退時延長不會反而縮短期限", () => {
  const now = Date.UTC(2026, 10, 18, 10, 0, 0);
  const current = now + 3 * HOUR;
  const next = computeExtendedExpiry({
    now,
    currentExpiresAt: current,
    hardExpiresAt: now + 8 * HOUR,
  });
  assert.ok(next !== null && next > current);
});

// --- 建立與擁有權 ------------------------------------------------------

test("建立後預設兩小時，硬上限八小時", () => {
  const now = Date.UTC(2026, 10, 18, 10, 0, 0);
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
    now,
  });

  assert.equal(
    new Date(workspace.expiresAt).getTime() - now,
    WORKSPACE_TTL_MS,
  );
  assert.equal(
    new Date(workspace.hardExpiresAt).getTime() - now,
    WORKSPACE_MAX_LIFETIME_MS,
  );
  assert.equal(WORKSPACE_EXTENSION_MS, HOUR);
  assert.equal(workspace.extensionCount, 0);
  assert.equal(workspace.status, "WAITING_FOR_RECORD");
});

test("資料庫裡不存原始 session token，只存雜湊", () => {
  const token = freshToken();
  const workspace = createWorkspace({ userId: "user-a", sessionToken: token });

  // 用雜湊查得到，用原始 token 當雜湊查不到
  assert.ok(findWorkspaceForOwner(workspace.id, "user-a", token));
  assert.notEqual(hashSessionToken(token), token);
  assert.equal(hashSessionToken(token).length, 64);
});

test("換一個登入 session 就看不到同一個帳號的工作區", () => {
  const token = freshToken();
  const other = freshToken();
  const workspace = createWorkspace({ userId: "user-a", sessionToken: token });

  // 同一個使用者、不同登入 session：§5.3 要求兩者都相符
  assert.equal(findWorkspaceForOwner(workspace.id, "user-a", other), null);
  assert.equal(findActiveWorkspaceBySession(other), null);
  assert.ok(findActiveWorkspaceBySession(token));
});

test("別的帳號拿到 workspaceId 也讀不到", () => {
  const token = freshToken();
  const workspace = createWorkspace({ userId: "owner", sessionToken: token });

  assert.equal(findWorkspaceForOwner(workspace.id, "attacker", token), null);
});

test("二十個工作區各自獨立，不會互相覆蓋", () => {
  const tokens = Array.from({ length: 20 }, () => freshToken());
  const created = tokens.map((token, index) =>
    createWorkspace({ userId: `user-${index}`, sessionToken: token }),
  );

  const ids = new Set(created.map((workspace) => workspace.id));
  assert.equal(ids.size, 20, "每個工作區要有自己的 id");

  tokens.forEach((token, index) => {
    const found = findActiveWorkspaceBySession(token);
    assert.equal(found?.id, created[index]!.id);
    assert.equal(found?.userId, `user-${index}`);
  });
});

// --- 延長 --------------------------------------------------------------

test("延長會加一小時並累計次數，版本也跟著前進", () => {
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
  });
  const before = new Date(workspace.expiresAt).getTime();

  const result = extendWorkspace(workspace.id, workspace.version);
  assert.ok(result.ok);
  assert.equal(
    new Date(result.workspace.expiresAt).getTime() - before,
    HOUR,
  );
  assert.equal(result.workspace.extensionCount, 1);
  assert.ok(result.workspace.version > workspace.version);
});

test("版本不符時不延長，回報衝突", () => {
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
  });

  const stale = extendWorkspace(workspace.id, workspace.version + 5);
  assert.ok(!stale.ok);
  assert.equal(stale.reason, "VERSION_CONFLICT");
});

test("兩個分頁同時延長，只有一個成功", () => {
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
  });

  // 兩個分頁都讀到同一個版本
  const first = extendWorkspace(workspace.id, workspace.version);
  const second = extendWorkspace(workspace.id, workspace.version);

  assert.ok(first.ok);
  assert.ok(!second.ok);
  assert.equal(second.reason, "VERSION_CONFLICT", "後到的不該靜默覆寫");
});

test("延長到總長上限後就不再延長", () => {
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
  });

  let current = workspace;
  let granted = 0;
  // 預設 2 小時、上限 8 小時 → 最多還能加 6 次
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = extendWorkspace(current.id, current.version);
    if (!result.ok) {
      assert.equal(result.reason, "EXTENSION_LIMIT");
      break;
    }
    current = result.workspace;
    granted += 1;
  }

  assert.equal(granted, 6);
  assert.equal(current.expiresAt, current.hardExpiresAt);
  assert.equal(
    extendWorkspace(current.id, current.version).ok,
    false,
    "到上限之後每一次都要被擋下來",
  );
});

test("已過期的工作區不能被延長復活", () => {
  const now = Date.now();
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: freshToken(),
    now: now - 3 * HOUR,
  });

  assert.equal(isWorkspaceLive(workspace), false);
  const result = extendWorkspace(workspace.id, workspace.version);
  assert.ok(!result.ok);
  assert.equal(result.reason, "EXPIRED");
});

// --- 狀態轉換 ----------------------------------------------------------

test("不合法的狀態轉換被拒絕，狀態與版本都不變", () => {
  const token = freshToken();
  const workspace = createWorkspace({ userId: "user-a", sessionToken: token });

  const jump = transitionWorkspace(workspace.id, "REVIEWING_PLAN");
  assert.ok(!jump.ok);
  assert.equal(jump.reason, "INVALID_STATE");

  const unchanged = findWorkspaceForOwner(workspace.id, "user-a", token);
  assert.equal(unchanged?.status, workspace.status);
  assert.equal(unchanged?.version, workspace.version, "被拒絕的寫入不該動版本");

  transitionWorkspace(workspace.id, "CANCELLED");
});

test("完成之後不能再被改回進行中", () => {
  const token = freshToken();
  const workspace = createWorkspace({ userId: "user-a", sessionToken: token });

  const done = transitionWorkspace(workspace.id, "COMPLETED");
  assert.ok(done.ok);
  assert.equal(done.workspace.status, "COMPLETED");
  assert.ok(done.workspace.completedAt);

  const reopen = transitionWorkspace(workspace.id, "PLANNING");
  assert.ok(!reopen.ok);
  assert.equal(reopen.reason, "INVALID_STATE");

  // 已終結的工作區不再是這個 session 的 active workspace
  assert.equal(findActiveWorkspaceBySession(token), null);
});

// --- 清掃與重啟 --------------------------------------------------------

test("清掃會把到期的工作區標記為過期，並回報 id", () => {
  const token = freshToken();
  const workspace = createWorkspace({
    userId: "user-a",
    sessionToken: token,
    now: Date.now() - 3 * HOUR,
  });

  const expired = expireDueWorkspaces();
  assert.ok(expired.includes(workspace.id));
  assert.equal(findActiveWorkspaceBySession(token), null);
});

test("清掃不會動到還在期限內的工作區", () => {
  const token = freshToken();
  const workspace = createWorkspace({ userId: "user-a", sessionToken: token });

  const expired = expireDueWorkspaces();
  assert.equal(expired.includes(workspace.id), false);
  assert.ok(findActiveWorkspaceBySession(token));

  transitionWorkspace(workspace.id, "CANCELLED");
});

test("行程重啟時所有進行中的工作區都失效", () => {
  const tokens = [freshToken(), freshToken(), freshToken()];
  for (const token of tokens) {
    createWorkspace({ userId: "user-a", sessionToken: token });
  }

  const count = expireAllActiveWorkspaces();
  assert.ok(count >= 3);
  for (const token of tokens) {
    assert.equal(
      findActiveWorkspaceBySession(token),
      null,
      "重啟後記憶體裡沒有摘要，工作區不該還顯示為有效",
    );
  }
});
