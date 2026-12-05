/**
 * 課表方案的儲存。
 *
 * **刻意不落地到 SQLite，與 §6.7 的 course_plans 資料表不同。**
 *
 * 理由：一份課表會明確指出這個學生還缺哪些必修、哪幾門課重修。那是私人
 * 修課資料的衍生物，敏感度和摘要本身一樣。目前對外的告知是
 * 「原始 PDF 只在記憶體解析；確認後的摘要也只在記憶體，兩小時後過期」
 * （system-guide-dialog.tsx），把課表寫進資料庫會讓那句話不再成立。
 *
 * §14 的對應條文是「私人資料持久化時必須加密」，而 §18 第 2 項
 * 「最終課表是否允許加密保存到帳號」**還沒決定**。在那個決定之前，
 * 正確的做法是不保存，而不是先存了再想加密。
 *
 * §6.2 已經預先交代了這個做法：「第一階段也可以繼續只放 Redis／記憶體，
 * 但介面應先以 Repository 抽象，避免規劃器直接依賴 Map。」—— 所以這個檔案
 * 是 Repository 形狀的，換成資料表時只要改這一支，上層不用動。
 */
import type { CoursePlan, PlanStatus } from "./types";

export type StoredPlan = {
  plan: CoursePlan;
  status: PlanStatus;
  createdAt: string;
  confirmedAt: string | null;
};

/** workspaceId → planId → 方案。 */
const byWorkspace = new Map<string, Map<string, StoredPlan>>();

/** 一個 Workspace 最多保留幾份方案。超過時丟掉最舊的草稿。 */
const MAX_PLANS_PER_WORKSPACE = 12;

function bucket(workspaceId: string): Map<string, StoredPlan> {
  const existing = byWorkspace.get(workspaceId);
  if (existing) return existing;
  const created = new Map<string, StoredPlan>();
  byWorkspace.set(workspaceId, created);
  return created;
}

export function savePlans(
  workspaceId: string,
  plans: readonly CoursePlan[],
  now = Date.now(),
): StoredPlan[] {
  const store = bucket(workspaceId);
  const createdAt = new Date(now).toISOString();

  // 新版本一產生，舊版本就不再是「目前的方案」。保留它們是為了讓學生
  // 能看出改了條件之後差在哪，但狀態要能分得開。
  for (const entry of store.values()) {
    if (entry.status === "DRAFT") entry.status = "SUPERSEDED";
  }

  const saved: StoredPlan[] = [];
  for (const plan of plans) {
    const entry: StoredPlan = {
      plan,
      status: "DRAFT",
      createdAt,
      confirmedAt: null,
    };
    store.set(plan.planId, entry);
    saved.push(entry);
  }

  prune(store);
  return saved;
}

function prune(store: Map<string, StoredPlan>): void {
  if (store.size <= MAX_PLANS_PER_WORKSPACE) return;
  const removable = [...store.entries()]
    .filter(([, entry]) => entry.status !== "CONFIRMED")
    .sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt));

  let excess = store.size - MAX_PLANS_PER_WORKSPACE;
  for (const [planId] of removable) {
    if (excess <= 0) break;
    store.delete(planId);
    excess -= 1;
  }
}

/** 單獨存一份（學生手動修改後重新驗證的結果）。 */
export function savePlan(
  workspaceId: string,
  plan: CoursePlan,
  now = Date.now(),
): StoredPlan {
  const store = bucket(workspaceId);
  const entry: StoredPlan = {
    plan,
    status: "DRAFT",
    createdAt: new Date(now).toISOString(),
    confirmedAt: null,
  };
  store.set(plan.planId, entry);
  prune(store);
  return entry;
}

export function listPlans(workspaceId: string): StoredPlan[] {
  const store = byWorkspace.get(workspaceId);
  if (!store) return [];
  return [...store.values()].sort(
    (a, b) =>
      b.plan.version - a.plan.version ||
      a.plan.label.localeCompare(b.plan.label),
  );
}

export function findPlan(
  workspaceId: string,
  planId: string,
): StoredPlan | null {
  return byWorkspace.get(workspaceId)?.get(planId) ?? null;
}

/**
 * 確認方案。
 *
 * 驗證沒過的方案不得確認 —— 這是 validate.ts 的 blocking 嚴重度在
 * 寫入層的最後一道閘門。前端的按鈕狀態只是顯示，不能當成授權。
 */
export function confirmPlan(
  workspaceId: string,
  planId: string,
  now = Date.now(),
): { ok: true; entry: StoredPlan } | { ok: false; reason: "NOT_FOUND" | "NOT_VALID" } {
  const store = byWorkspace.get(workspaceId);
  const entry = store?.get(planId);
  if (!store || !entry) return { ok: false, reason: "NOT_FOUND" };
  if (!entry.plan.validation.passed) return { ok: false, reason: "NOT_VALID" };

  for (const other of store.values()) {
    if (other !== entry && other.status === "CONFIRMED") {
      other.status = "SUPERSEDED";
      other.confirmedAt = null;
    }
  }

  entry.status = "CONFIRMED";
  entry.confirmedAt = new Date(now).toISOString();
  return { ok: true, entry };
}

/** Workspace 完成、取消或過期時一起清掉。 */
export function clearWorkspacePlans(workspaceId: string): boolean {
  return byWorkspace.delete(workspaceId);
}

/** 測試用：確認清除真的有發生。 */
export function countStoredWorkspaces(): number {
  return byWorkspace.size;
}
