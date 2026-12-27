import { Router, type IRouter } from "express";
import {
  CreateAgentRunBody,
  CreateAgentRunResponse,
  DecideAgentRunBody,
  DecideAgentRunParams,
  DecideAgentRunResponse,
  GetAgentDashboardResponse,
  ListAgentRunsResponse,
  ListModelProvidersResponse,
} from "@workspace/api-zod";
import {
  createRun,
  decideRun,
  listRunsForUser,
  DELIVERY_SCENARIO_ID,
  scenarios,
  visibleScenarios,
} from "../lib/agent-engine";
import {
  findProviderStatus,
  isProviderName,
  listProviderStatus,
} from "../lib/llm/catalog";
import { countPaidModelUsage } from "../lib/llm/paid-usage";
import type { ProviderName } from "../lib/config";
import { createRunLive } from "../lib/agent-engine-live";
import { createOfflineRun } from "../lib/agent-engine-offline";
import { requestExecutionMode } from "../lib/agent-mode";
import { config } from "../lib/config";
import { SURVEY_BASE, concernCoverage, needsCoverage } from "../lib/survey";
import {
  findConversation,
  findRunOwner,
  listRecentConversationTurns,
  touchConversation,
} from "../lib/conversations";
import { requireAuth } from "../middlewares/require-auth";
import { modelRateLimit } from "../middlewares/rate-limit";
import { getStudentContextForWorkspace } from "../lib/student-records/session-store";
import { buildPlanningSnapshot } from "../lib/course-planner/conversation";
import { buildRetrievalQuestion } from "../lib/conversation-context";
import { findActiveWorkspaceBySession } from "../lib/agent-workspace/repository";
import { findPreferences } from "../lib/course-planner/preferences";
import { withPlanningPreferences } from "../lib/student-context";

const router: IRouter = Router();

router.use("/agent", requireAuth);

/**
 * 同學現在可以選哪些模型。
 *
 * 需要登入：回傳裡包含「這個人付費模型還剩幾次」，那是個人用量。
 * 掛在 /models 而不是 /agent/models，因為它描述的是伺服器的能力，
 * 不屬於某一次 agent 執行。
 */
router.get("/models", requireAuth, (req, res) => {
  res.json(
    ListModelProvidersResponse.parse({
      providers: listProviderStatus(),
      paidRunsPerDay: config.paidRunsPerDay,
      paidRunsUsed: countPaidModelUsage(req.user!.id),
    }),
  );
});

router.get("/agent/dashboard", (req, res) => {
  // 只統計這位使用者自己的 run；過濾在 SQL 做，不受其他試用者的寫入影響
  const history = listRunsForUser(req.user!.id);

  res.json(
    GetAgentDashboardResponse.parse({
      // 問卷錨定的兩個比例，出處見 lib/survey.ts
      needsCoverage,
      concernCoverage,
      surveyBase: SURVEY_BASE,
      // 這兩個是實際計數，不是估值
      activeRuns: history.filter((run) => run.state === "AWAITING_APPROVAL")
        .length,
      blockedAttacks: history.filter((run) => run.state === "BLOCKED").length,
      scenarios: visibleScenarios(),
    }),
  );
});

/** 保留做除錯用；回傳的是這位使用者的所有 run，不分對話。 */
router.get("/agent/runs", (req, res) => {
  res.json(ListAgentRunsResponse.parse(listRunsForUser(req.user!.id)));
});

router.post("/agent/runs", modelRateLimit, async (req, res) => {
  const parsed = CreateAgentRunBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (!findConversation(req.user!.id, parsed.data.conversationId)) {
    res.status(404).json({ error: "找不到此對話" });
    return;
  }

  /**
   * 選了不能用的模型時要明確拒絕，不是悄悄退回預設。
   *
   * 同學選了 A 卻拿到 B 產生的回答，是最糟的一種「安靜的錯」：他會以為
   * 自己在比較兩個模型，其實兩次都是同一個。
   */
  let modelProvider: ProviderName | null = null;
  const requested = parsed.data.modelProvider ?? null;

  if (requested !== null) {
    if (!isProviderName(requested)) {
      res.status(400).json({ error: `不認得的模型供應商：${requested}` });
      return;
    }

    const status = findProviderStatus(requested);
    if (!status.available) {
      res
        .status(409)
        .json({ error: `${status.label}目前無法使用：${status.unavailableReason}` });
      return;
    }

    modelProvider = requested;
  }

  // 額度按「實際會用到的那一家」算，不是只看使用者有沒有選 —— 伺服器預設
  // 是付費模型時，沒選的請求一樣在花錢。
  const effectiveProvider = modelProvider ?? config.llmProvider;
  if (effectiveProvider !== "ollama" && config.paidRunsPerDay > 0) {
    const used = countPaidModelUsage(req.user!.id);
    if (used >= config.paidRunsPerDay) {
      res.status(429).json({
        error:
          `付費模型在 24 小時內已經用滿 ${config.paidRunsPerDay} 次。` +
          "請改用校內自架模型，或等額度回補。",
      });
      return;
    }
  }

  const input = { ...parsed.data, userId: req.user!.id, modelProvider };

  // 情境按鈕由 AGENT_MODE 控制；自由輸入獨立由 FREE_TEXT_MODE 控制。
  // disabled 會留下明確的離線回覆，不會假裝查過 RAG。
  /**
   * 收起來的情境不能靠自己送請求叫出來。
   *
   * 只把卡片藏掉而後端照收，等於把「同學看不到」當成安全界線 ——
   * 它不是。按鈕是這個 scenarioId 唯一的來源，所以關掉時直接拒絕。
   * 自由輸入不走這裡，仍然接得到配送的問法。
   */
  if (
    !config.showDeliveryScenario &&
    input.scenarioId === DELIVERY_SCENARIO_ID
  ) {
    res.status(404).json({ error: "找不到此情境" });
    return;
  }

  const isScenario = scenarios.some((item) => item.id === input.scenarioId);
  const executionMode = requestExecutionMode({
    isScenario,
    agentMode: config.agentMode,
    freeTextMode: config.freeTextMode,
  });
  const useLive = executionMode === "live";

  const history = useLive
    ? listRecentConversationTurns(
        input.conversationId,
        config.conversationHistoryTurns,
      )
    : [];

  const workspace = useLive ? findActiveWorkspaceBySession(req.sessionToken!) : null;
  const preferences = workspace ? findPreferences(workspace.id) : null;
  const run = useLive
    ? await createRunLive({
        ...input,
        history,
        // 問題一併傳進去：私人摘要會依這次的問題切段檢索，
        // 不相關的修課紀錄不會離開伺服器行程（見 personal-index.ts）。
        studentContext: withPlanningPreferences(
          getStudentContextForWorkspace(workspace, {
            question: buildRetrievalQuestion(input.request, history),
          }),
          preferences,
        ),
        planningPreferences: preferences,
        // 語言跟著帳號走：同學在哪台裝置登入，拿到的都是自己設定的語言。
        language: req.user!.language,
        // thunk：只有走到排課路線時才會解析。它會查資料庫，而且在條件
        // 齊備時會真的跑一次規劃器 —— 那個成本不該由每一則訊息負擔。
        planning: () => buildPlanningSnapshot(req.sessionToken!),
      })
    : executionMode === "mock"
      ? createRun(input)
      : createOfflineRun(input);

  touchConversation(run.conversationId, run.request);

  req.log.info({ runId: run.id, state: run.state }, "Agent run created");
  res.status(201).json(CreateAgentRunResponse.parse(run));
});

router.post("/agent/runs/:id/decision", (req, res) => {
  const params = DecideAgentRunParams.safeParse(req.params);
  const body = DecideAgentRunBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Invalid decision request" });
    return;
  }

  // 只能裁決自己的 run
  const owner = findRunOwner(params.data.id);
  if (!owner || owner.userId !== req.user!.id) {
    res.status(404).json({ error: "Run not found" });
    return;
  }

  const run = decideRun(params.data.id, body.data.decision);
  if (!run) {
    res.status(404).json({ error: "Run not found" });
    return;
  }

  touchConversation(run.conversationId, run.request);

  req.log.info(
    { runId: run.id, decision: body.data.decision },
    "Agent run decision recorded",
  );
  res.json(DecideAgentRunResponse.parse(run));
});

export default router;
