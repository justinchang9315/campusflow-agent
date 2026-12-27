/**
 * 規劃偏好與課表方案的 API（11_18Agent.md §13）。
 *
 * 與 agent-workspaces.ts 分成兩個檔案，但共用同一套三條規則：
 *
 *   1. 擁有權由伺服器判定。不屬於目前登入 session 的 Workspace 一律回 404，
 *      不回 403 —— 403 等於確認那個 id 真的存在。
 *   2. 期限只看伺服器時間。
 *   3. 寫入都要帶 expectedVersion；版本不符回 409，不靜默覆寫。
 *
 * 多一條只屬於這個檔案的規則：**方案的寫入輸入只有 offeringId 與 locked。**
 * 課名、學分、班別與時間一律由伺服器從目錄重新取出（§11 的安全規則），
 * 所以前端或模型送什麼值進來都不影響結果。
 */
import { Router, type IRouter, type Response } from "express";
import {
  ConfirmCoursePlanBody,
  ConfirmCoursePlanParams,
  GenerateCoursePlansBody,
  GenerateCoursePlansParams,
  GetCoursePlanParams,
  GetPlanningPreferencesParams,
  InterpretPlanEditBody,
  InterpretPlanEditParams,
  InterpretPlanEditResponse,
  ListCoursePlansParams,
  ModifyCoursePlanBody,
  ModifyCoursePlanParams,
  SavePlanningPreferencesParams,
} from "@workspace/api-zod";
import {
  findWorkspaceForOwner,
  isWorkspaceLive,
  transitionWorkspace,
} from "../lib/agent-workspace/repository";
import type { Workspace } from "../lib/agent-workspace/types";
import {
  findPreferences,
  savePreferences,
  validatePreferences,
} from "../lib/course-planner/preferences";
import {
  interpretPlanEdit,
  PlanEditUnavailableError,
} from "../lib/course-planner/edit-command";
import { generateCoursePlans, revalidateSelection } from "../lib/course-planner/planner";
import { suggestGrade } from "../lib/course-planner/rules";
import {
  confirmPlan,
  findPlan,
  listPlans,
  savePlan,
  savePlans,
  type StoredPlan,
} from "../lib/course-planner/store";
import { listOfferings } from "../lib/course-catalog/repository";
import { config, type ProviderName } from "../lib/config";
import { findProviderStatus, isProviderName } from "../lib/llm/catalog";
import { countPaidModelUsage, recordPaidModelCall } from "../lib/llm/paid-usage";
import { resolveSelection } from "../lib/llm/selection";
import { logger } from "../lib/logger";
import { getWorkspaceAcademicData } from "../lib/student-records/session-store";
import { requireAuth } from "../middlewares/require-auth";
import { modelRateLimit } from "../middlewares/rate-limit";

const router: IRouter = Router();

router.use("/agent-workspaces", requireAuth);
router.use("/course-offerings", requireAuth);

const NOT_FOUND = "找不到這個工作區，或它已經不屬於目前的登入狀態。";
const EXPIRED = "這個工作區已經到期，私人修課摘要已清除；需要的話請重新上傳。";
const CONFLICT = "這個工作區剛剛在別的地方被更新過，請重新整理後再試一次。";
const NO_RECORD =
  "還沒有已確認的修課摘要，無法規劃。請先上傳畢業資格審查報表並確認解析結果。";
const NO_PREFERENCES =
  "還沒有設定規劃條件。請先填目標學期、目前年級與希望的學分或負荷。";
const PLAN_NOT_FOUND = "找不到這份方案，或它已經隨工作區清除。";

/**
 * 解析擁有權。
 *
 * requireLive 為 true 時，已過期或已終結的工作區也回 null —— 寫入動作
 * 不該對一個私人摘要已經被清掉的工作區生效。讀取則容許回傳狀態本身。
 */
function resolveOwned(
  req: { params: unknown; user?: { id: string }; sessionToken?: string },
  id: unknown,
  requireLive: boolean,
): Workspace | null {
  if (typeof id !== "string" || id.length === 0) return null;
  if (!req.user || !req.sessionToken) return null;
  const workspace = findWorkspaceForOwner(id, req.user.id, req.sessionToken);
  if (!workspace) return null;
  if (requireLive && !isWorkspaceLive(workspace)) return null;
  return workspace;
}

function sendPlan(res: Response, entry: StoredPlan): void {
  res.json({
    plan: entry.plan,
    status: entry.status,
    createdAt: entry.createdAt,
    confirmedAt: entry.confirmedAt,
  });
}

// ---------------------------------------------------------------------------
// 規劃偏好
// ---------------------------------------------------------------------------

router.get("/agent-workspaces/:id/preferences", (req, res) => {
  const params = GetPlanningPreferencesParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, false);
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const preferences = findPreferences(workspace.id);
  if (!preferences) {
    res.status(404).json({ error: NO_PREFERENCES });
    return;
  }

  // 年級建議值每次重新算，不存起來：它只是表單的預設值，
  // 存下來就會變成一個看起來像已確認資料的推算值。
  const academic = getWorkspaceAcademicData(workspace.id);
  res.json({
    ...preferences,
    suggestedGrade: suggestGrade(
      academic?.profile.entryYear ?? null,
      preferences.targetSemester,
    ),
  });
});

router.put("/agent-workspaces/:id/preferences", (req, res) => {
  const params = SavePlanningPreferencesParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, true);
  if (!workspace) {
    res.status(404).json({ error: EXPIRED });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const expectedVersion = Number(body["expectedVersion"]);
  if (!Number.isInteger(expectedVersion)) {
    res.status(400).json({
      error: "規劃條件格式不正確。",
      errors: [
        { field: "expectedVersion", message: "缺少 expectedVersion。" },
      ],
    });
    return;
  }
  if (expectedVersion !== workspace.version) {
    res.status(409).json({ error: CONFLICT });
    return;
  }

  // **欄位規則只有一個來源：validatePreferences()。**
  //
  // 刻意不先過 zod 再過它。兩層都會產生「哪一欄錯了」的清單，但兩層的
  // 訊息語氣與涵蓋範圍不同（zod 只看形狀，看不出矛盾的必選／不想選清單），
  // 所以同一個壞請求會因為哪一層先攔到而得到不同的回覆 —— 前端就無法
  // 穩定地把訊息顯示在對應的欄位旁。
  //
  // validatePreferences() 的每個欄位都自己處理 unknown，不依賴前置的型別
  // 保證，所以直接餵 req.body 是安全的。openapi 裡的 min／max 仍然是
  // 對外的文件，但執行時的權威是這一支。
  const validated = validatePreferences(body);
  if (!validated.ok) {
    res.status(400).json({
      error: "規劃條件有幾項需要修正。",
      errors: validated.errors,
    });
    return;
  }

  const saved = savePreferences(workspace.id, validated.value);

  // 填完條件就往前推進狀態機。已經在規劃或檢視方案的工作區不倒退。
  if (workspace.status !== "PLANNING" && workspace.status !== "REVIEWING_PLAN") {
    transitionWorkspace(workspace.id, "COLLECTING_PREFERENCES");
  }

  const academic = getWorkspaceAcademicData(workspace.id);
  res.json({
    ...saved,
    suggestedGrade: suggestGrade(
      academic?.profile.entryYear ?? null,
      saved.targetSemester,
    ),
  });
});

// ---------------------------------------------------------------------------
// 產生方案
// ---------------------------------------------------------------------------

router.post("/agent-workspaces/:id/plans/generate", (req, res) => {
  const params = GenerateCoursePlansParams.safeParse(req.params);
  const body = GenerateCoursePlansBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "產生方案的請求缺少 expectedVersion。" });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, true);
  if (!workspace) {
    res.status(404).json({ error: EXPIRED });
    return;
  }
  if (body.data.expectedVersion !== workspace.version) {
    res.status(409).json({ error: CONFLICT });
    return;
  }

  const academic = getWorkspaceAcademicData(workspace.id);
  if (!academic) {
    res.status(404).json({ error: NO_RECORD });
    return;
  }

  const preferences = findPreferences(workspace.id);
  if (!preferences) {
    res.status(409).json({ error: NO_PREFERENCES });
    return;
  }

  const planVersion = workspace.planVersion + 1;
  const result = generateCoursePlans({
    workspaceId: workspace.id,
    profile: academic.profile,
    summary: academic.summary,
    preferences,
    lockedOfferingIds: body.data.lockedOfferingIds ?? [],
    version: planVersion,
  });

  const stored = savePlans(workspace.id, result.plans);

  // 狀態機：產生方案後進 REVIEWING_PLAN；一門課都排不出來時留在 PLANNING，
  // 讓前端知道要請學生放寬條件，而不是顯示一個空課表說規劃完成。
  const transitioned = transitionWorkspace(
    workspace.id,
    result.plans.length > 0 ? "REVIEWING_PLAN" : "PLANNING",
  );
  const current = transitioned.ok ? transitioned.workspace : workspace;

  // rejected 非空代表選課階段與驗證階段對硬限制的判斷不一致，那是伺服器
  // 的錯而不是學生的錯 —— 記進日誌，但不洩漏方案內容。
  if (result.rejected.length > 0) {
    req.log.warn(
      {
        workspaceId: workspace.id,
        rejected: result.rejected.map((item) => ({
          strategy: item.strategy,
          blockingCodes: item.blockingCodes,
        })),
      },
      "Course plan failed validation after generation",
    );
  }

  req.log.info(
    {
      workspaceId: workspace.id,
      planVersion,
      planCount: result.plans.length,
      candidateCount: result.candidates.length,
    },
    "Course plans generated",
  );

  res.json({
    workspaceVersion: current.version,
    planVersion,
    plans: stored.map((entry) => ({
      plan: entry.plan,
      status: entry.status,
      createdAt: entry.createdAt,
      confirmedAt: entry.confirmedAt,
    })),
    candidates: result.candidates,
    excluded: result.excluded,
    preferenceConflicts: result.preferenceConflicts,
    categoryGaps: result.categoryGaps,
    creditLimit: result.creditLimit,
    creditTarget: result.creditTarget,
    prerequisitesAvailable: result.prerequisitesAvailable,
    careerQuotaCredits: result.careerQuotaCredits,
    rejected: result.rejected,
  });
});

// ---------------------------------------------------------------------------
// 讀取方案
// ---------------------------------------------------------------------------

router.get("/agent-workspaces/:id/plans", (req, res) => {
  const params = ListCoursePlansParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, false);
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  res.json({
    plans: listPlans(workspace.id).map((entry) => ({
      plan: entry.plan,
      status: entry.status,
      createdAt: entry.createdAt,
      confirmedAt: entry.confirmedAt,
    })),
  });
});

router.get("/agent-workspaces/:id/plans/:planId", (req, res) => {
  const params = GetCoursePlanParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, false);
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const entry = findPlan(workspace.id, params.data.planId);
  if (!entry) {
    res.status(404).json({ error: PLAN_NOT_FOUND });
    return;
  }

  sendPlan(res, entry);
});

// ---------------------------------------------------------------------------
// 修改與確認
// ---------------------------------------------------------------------------

router.post("/agent-workspaces/:id/plans/:planId/modify", (req, res) => {
  const params = ModifyCoursePlanParams.safeParse(req.params);
  const body = ModifyCoursePlanBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "修改方案的請求格式不正確。" });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, true);
  if (!workspace) {
    res.status(404).json({ error: EXPIRED });
    return;
  }
  if (body.data.expectedVersion !== workspace.version) {
    res.status(409).json({ error: CONFLICT });
    return;
  }

  const existing = findPlan(workspace.id, params.data.planId);
  if (!existing) {
    res.status(404).json({ error: PLAN_NOT_FOUND });
    return;
  }

  const academic = getWorkspaceAcademicData(workspace.id);
  const preferences = findPreferences(workspace.id);
  if (!academic) {
    res.status(404).json({ error: NO_RECORD });
    return;
  }
  if (!preferences) {
    res.status(409).json({ error: NO_PREFERENCES });
    return;
  }

  const planVersion = workspace.planVersion + 1;
  const plan = revalidateSelection({
    workspaceId: workspace.id,
    planId: existing.plan.planId,
    version: planVersion,
    label: body.data.label ?? existing.plan.label,
    strategy: body.data.strategy ?? existing.plan.strategy,
    previousPlan: existing.plan,
    selection: body.data.selection.map((entry) => ({
      offeringId: entry.offeringId,
      locked: entry.locked ?? false,
    })),
    profile: academic.profile,
    summary: academic.summary,
    preferences,
  });

  const stored = savePlan(workspace.id, plan);
  sendPlan(res, stored);
});

/**
 * 自然語言改課表（11_18Agent.md §12.2）。
 *
 * 這個端點**只解讀，不寫入**。它回傳一份 selection，由前端交給上面的
 * modify 走既有的寫入路徑 —— 所以打字改課表和在週課表上用手點，經過的是
 * 同一道 expectedVersion 檢查、同一次重新驗證、同一條「課名與學分由伺服器
 * 從目錄重取」的規則。多一條寫入路徑就是多一個會漏掉檢查的地方。
 *
 * 順序也是刻意的：擁有權、方案、修課摘要、規劃條件、模型可用性、每日額度
 * 全部在呼叫模型之前檢查完。每一個失敗都代表「這次解讀的結果根本套用不了」，
 * 先花一次錢再告訴學生不行，是最沒道理的那種設計。
 */
router.post("/agent-workspaces/:id/plans/:planId/interpret-edit", modelRateLimit, async (req, res) => {
  const params = InterpretPlanEditParams.safeParse(req.params);
  const body = InterpretPlanEditBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "指令是空的或太長（上限 400 字）。" });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, true);
  if (!workspace) {
    res.status(404).json({ error: EXPIRED });
    return;
  }

  const existing = findPlan(workspace.id, params.data.planId);
  if (!existing) {
    res.status(404).json({ error: PLAN_NOT_FOUND });
    return;
  }

  if (!getWorkspaceAcademicData(workspace.id)) {
    res.status(404).json({ error: NO_RECORD });
    return;
  }

  const preferences = findPreferences(workspace.id);
  if (!preferences) {
    res.status(409).json({ error: NO_PREFERENCES });
    return;
  }

  // 模型選擇與額度跟對話那條路共用同一組規則與同一組訊息：同學在一個地方
  // 看到的「可用」與「還剩幾次」，在另一個地方必須是同一個意思。
  const requestedRaw = body.data.modelProvider ?? null;
  let requested: ProviderName | null = null;
  if (requestedRaw !== null) {
    if (!isProviderName(requestedRaw)) {
      res.status(400).json({ error: `不認得的模型供應商：${requestedRaw}` });
      return;
    }
    const status = findProviderStatus(requestedRaw);
    if (!status.available) {
      res
        .status(409)
        .json({ error: `${status.label}目前無法使用：${status.unavailableReason}` });
      return;
    }
    requested = requestedRaw;
  }

  const selection = resolveSelection(requested);
  if (selection.chat !== "ollama" && config.paidRunsPerDay > 0) {
    const used = countPaidModelUsage(req.user!.id);
    if (used >= config.paidRunsPerDay) {
      res.status(429).json({
        error:
          `付費模型在 24 小時內已經用滿 ${config.paidRunsPerDay} 次。` +
          "請改用校內自架模型，或直接在週課表上點選修改。",
      });
      return;
    }
  }

  try {
    const outcome = await interpretPlanEdit({
      message: body.data.message,
      plan: existing.plan,
      offerings: listOfferings(preferences.targetSemester),
      selection,
    });
    recordPaidModelCall(req.user!.id, selection.chat, "plan-edit");
    res.json(
      InterpretPlanEditResponse.parse({ ...outcome, modelProvider: selection.chat }),
    );
  } catch (error) {
    if (error instanceof PlanEditUnavailableError) {
      logger.error({ err: error }, "Plan edit interpretation unavailable");
      res.status(502).json({
        error:
          "指令解析服務現在連不上，所以課表沒有變動。" +
          "請稍後再試，或直接在週課表上點選 —— 那條路不經過模型。",
      });
      return;
    }
    throw error;
  }
});

router.post("/agent-workspaces/:id/plans/:planId/confirm", (req, res) => {
  const params = ConfirmCoursePlanParams.safeParse(req.params);
  const body = ConfirmCoursePlanBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "確認方案的請求缺少 expectedVersion。" });
    return;
  }

  const workspace = resolveOwned(req, params.data.id, true);
  if (!workspace) {
    res.status(404).json({ error: EXPIRED });
    return;
  }
  if (body.data.expectedVersion !== workspace.version) {
    res.status(409).json({ error: CONFLICT });
    return;
  }

  const result = confirmPlan(workspace.id, params.data.planId);
  if (!result.ok) {
    if (result.reason === "NOT_FOUND") {
      res.status(404).json({ error: PLAN_NOT_FOUND });
      return;
    }
    // 有 blocking 警告的方案不得確認。前端按鈕的 disabled 只是顯示。
    res.status(409).json({
      error:
        "這份方案還有必須解決的問題（衝堂、超過學分上限或重複修課），不能確認。請先依警告調整。",
    });
    return;
  }

  req.log.info({ workspaceId: workspace.id }, "Course plan confirmed");
  sendPlan(res, result.entry);
});

export default router;
