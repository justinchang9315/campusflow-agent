import { Router, type IRouter } from "express";
import {
  CreateAgentRunBody,
  CreateAgentRunResponse,
  DecideAgentRunBody,
  DecideAgentRunParams,
  DecideAgentRunResponse,
  GetAgentDashboardResponse,
  ListAgentRunsResponse,
} from "@workspace/api-zod";
import { createRun, decideRun, listRuns, scenarios } from "../lib/agent-engine";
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

const router: IRouter = Router();

router.use("/agent", requireAuth);

router.get("/agent/dashboard", (req, res) => {
  // 只統計這位使用者自己的 run，否則 demo 時會算進別人的紀錄
  const history = listRuns().filter(
    (run) => findRunOwner(run.id)?.userId === req.user!.id,
  );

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
      scenarios,
    }),
  );
});

/** 保留做除錯用；回傳的是這位使用者的所有 run，不分對話。 */
router.get("/agent/runs", (req, res) => {
  const mine = listRuns().filter(
    (run) => findRunOwner(run.id)?.userId === req.user!.id,
  );
  res.json(ListAgentRunsResponse.parse(mine));
});

router.post("/agent/runs", async (req, res) => {
  const parsed = CreateAgentRunBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (!findConversation(req.user!.id, parsed.data.conversationId)) {
    res.status(404).json({ error: "找不到此對話" });
    return;
  }

  const input = { ...parsed.data, userId: req.user!.id };

  // 情境按鈕由 AGENT_MODE 控制；自由輸入獨立由 FREE_TEXT_MODE 控制。
  // disabled 會留下明確的離線回覆，不會假裝查過 RAG。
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

  const run = useLive
    ? await createRunLive({ ...input, history })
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
