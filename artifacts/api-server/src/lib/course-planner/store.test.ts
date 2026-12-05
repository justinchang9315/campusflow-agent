/**
 * 方案儲存的測試。
 *
 * 這一層只有兩件事必須成立，兩件都和安全有關：
 *
 *   1. **驗證沒過的方案不得被確認。** 前端按鈕的狀態只是顯示，
 *      不能當成授權；真正的閘門在這裡。
 *   2. **清除要是真的清除。** 方案會明確列出學生還缺哪些必修，
 *      Workspace 結束後留著任何一份，「私人資料已清除」就是假話。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  clearWorkspacePlans,
  confirmPlan,
  findPlan,
  listPlans,
  savePlan,
  savePlans,
} from "./store";
import type { CoursePlan } from "./types";

let counter = 0;

function fakePlan(overrides: Partial<CoursePlan> = {}): CoursePlan {
  counter += 1;
  return {
    planId: `plan-${counter}`,
    workspaceId: "ws-store",
    version: 1,
    targetSemester: "115-2",
    label: `方案 ${counter}`,
    strategy: "graduation-first",
    totalCredits: 18,
    courses: [],
    warnings: [],
    missingData: [],
    sources: [],
    validation: {
      passed: true,
      checkedAt: new Date("2026-12-06T00:00:00Z").toISOString(),
      rulesVersion: "test",
    },
    createdAt: new Date("2026-12-06T00:00:00Z").toISOString(),
    ...overrides,
  };
}

test("存新一批方案時，舊的草稿變成已被取代", () => {
  const workspace = "ws-supersede";
  const first = fakePlan({ workspaceId: workspace, version: 1 });
  savePlans(workspace, [first]);

  const second = fakePlan({ workspaceId: workspace, version: 2 });
  savePlans(workspace, [second]);

  assert.equal(findPlan(workspace, first.planId)?.status, "SUPERSEDED");
  assert.equal(findPlan(workspace, second.planId)?.status, "DRAFT");
  clearWorkspacePlans(workspace);
});

test("方案依版本由新到舊排列", () => {
  const workspace = "ws-order";
  savePlans(workspace, [fakePlan({ workspaceId: workspace, version: 1 })]);
  savePlans(workspace, [fakePlan({ workspaceId: workspace, version: 3 })]);
  savePlans(workspace, [fakePlan({ workspaceId: workspace, version: 2 })]);

  assert.deepEqual(
    listPlans(workspace).map((entry) => entry.plan.version),
    [3, 2, 1],
  );
  clearWorkspacePlans(workspace);
});

test("驗證沒過的方案不能被確認", () => {
  const workspace = "ws-invalid";
  const invalid = fakePlan({
    workspaceId: workspace,
    validation: {
      passed: false,
      checkedAt: new Date().toISOString(),
      rulesVersion: "test",
    },
  });
  savePlan(workspace, invalid);

  const result = confirmPlan(workspace, invalid.planId);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "NOT_VALID");
  assert.equal(findPlan(workspace, invalid.planId)?.status, "DRAFT");
  clearWorkspacePlans(workspace);
});

test("確認一份新方案會把先前確認的那一份改成已被取代", () => {
  const workspace = "ws-confirm";
  const first = fakePlan({ workspaceId: workspace });
  const second = fakePlan({ workspaceId: workspace });
  savePlan(workspace, first);
  savePlan(workspace, second);

  assert.equal(confirmPlan(workspace, first.planId).ok, true);
  assert.equal(findPlan(workspace, first.planId)?.status, "CONFIRMED");

  assert.equal(confirmPlan(workspace, second.planId).ok, true);
  assert.equal(findPlan(workspace, first.planId)?.status, "SUPERSEDED");
  assert.equal(findPlan(workspace, first.planId)?.confirmedAt, null);
  assert.equal(findPlan(workspace, second.planId)?.status, "CONFIRMED");
  clearWorkspacePlans(workspace);
});

test("確認不存在的方案回 NOT_FOUND", () => {
  const result = confirmPlan("ws-nothing", "plan-nothing");
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "NOT_FOUND");
});

test("不同 Workspace 的方案互相看不到", () => {
  const a = fakePlan({ workspaceId: "ws-a" });
  const b = fakePlan({ workspaceId: "ws-b" });
  savePlan("ws-a", a);
  savePlan("ws-b", b);

  assert.equal(findPlan("ws-a", b.planId), null);
  assert.equal(findPlan("ws-b", a.planId), null);
  clearWorkspacePlans("ws-a");
  clearWorkspacePlans("ws-b");
});

test("清除會把這個 Workspace 的方案全部刪掉", () => {
  const workspace = "ws-clear";
  savePlans(workspace, [
    fakePlan({ workspaceId: workspace }),
    fakePlan({ workspaceId: workspace }),
  ]);
  assert.equal(listPlans(workspace).length, 2);

  assert.equal(clearWorkspacePlans(workspace), true);
  assert.deepEqual(listPlans(workspace), []);
});

test("超過上限時丟掉最舊的草稿，但已確認的那一份留著", () => {
  const workspace = "ws-prune";
  const confirmed = fakePlan({ workspaceId: workspace, version: 0 });
  savePlan(workspace, confirmed, Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(confirmPlan(workspace, confirmed.planId).ok, true);

  for (let index = 1; index <= 20; index += 1) {
    savePlan(
      workspace,
      fakePlan({ workspaceId: workspace, version: index }),
      Date.parse("2026-02-01T00:00:00Z") + index * 1000,
    );
  }

  assert.ok(listPlans(workspace).length <= 12);
  assert.equal(findPlan(workspace, confirmed.planId)?.status, "CONFIRMED");
  clearWorkspacePlans(workspace);
});
