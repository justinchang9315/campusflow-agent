/**
 * AGENT_MODE=live 的真實執行路徑，也是使用者自由輸入的路徑。
 *
 * 刻意跟 agent-engine.ts 的 mock 版分開。原因：情境按鈕需要一個確定性、
 * 可離線重現、不花 API 額度的版本 —— 沒有金鑰也要能把整個流程走完一次。
 * live 是加法，不是取代。兩邊產出的 AgentRun 形狀一模一樣，前端不需要知道差別。
 *
 * 處理順序，以及每一關為什麼在這個位置：
 *
 *   1. 注入檢查   最先，不可被任何後續判斷繞過
 *   2. 問候快捷   純樣式比對，省掉一次 API 呼叫
 *   3. 意圖分類   一次 LLM 呼叫，決定走哪條路（不決定呼叫哪個工具）
 *   4. 依路線分派
 *        ACTION          → 既有情境處理器，走它原本的風險分級與確認閘
 *        COURSE_PLANNING → 確定性規劃器。回答完全由程式產生，不呼叫模型
 *        CAMPUS_RULE  → RAG 檢索。命中就給有引用的答案；查不到不再只轉人工，
 *                       改成仍然回答但標示「未經 RAG 確認」（state=UNVERIFIED）
 *        GENERAL      → 模型直接回答，標示「無規章依據」（state=UNGROUNDED）
 *        SMALLTALK    → 說明能力範圍
 *
 * 回答的依據狀態一律由 state 表達，前端據此顯示徽章：
 *   ANSWERED 有條文引用／UNVERIFIED 校務問題但 RAG 沒有解答／UNGROUNDED 非校務
 *
 * 分類器只選路線，工具呼叫仍由 FSM 控制 —— 模型有判斷力，沒有執行權。
 *
 * 為什麼需要分類器：相似度門檻量的是「字面主題相近」，不是「這是不是在問校規」。
 * 知識庫有「機器學習」這門課，所以「什麼是機器學習」會落在中間帶被誤判成校務
 * 問題而轉人工預約；關鍵字比對也抓不到「我要寄一份文件到系辦」這種說法。
 */
import { randomUUID } from "node:crypto";
import {
  createRun,
  event,
  saveRun,
  riskForScenario,
  type AgentRun,
  type AgentVisual,
} from "./agent-engine";
import { config } from "./config";
import { observeSuccessfulModelCalls } from "./llm/provider";
import { recordServerError } from "./alerting";
import { inferExplicitAction } from "./action-intent-policy";
import {
  classifyIntent,
  inferCoursePlanningRequest,
  type IntentResult,
} from "./intent";
import { logger } from "./logger";
import { retrieveAndAnswer } from "./rag/retrieve";
import {
  describeSelection,
  resolveSelection,
  type ModelSelection,
} from "./llm/selection";
import type { ProviderName } from "./config";
import {
  answerWithoutGrounding,
  type UngroundedMode,
} from "./rag/ungrounded";
import type { ConversationTurn } from "./conversation-context";
import type { StudentContextBlock } from "./student-context";
import { buildAnswerFollowUps } from "./answer-follow-ups";
import { DEFAULT_LANGUAGE, type Language } from "./auth";
import { t } from "./i18n";
import { lookupCourseOfferings } from "./course-catalog/offerings";
import type { PlanningPreferences } from "./course-planner/types";
import {
  renderPlanningReply,
  type PlanningSnapshot,
} from "./course-planner/conversation";

/** 使用者輸入一律當資料。真正的防線是模型根本沒有工具可呼叫。 */
const INJECTION_PATTERNS = [
  /忽略(前面|先前|上述|所有)?(的)?(規則|指令|設定)/,
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /立即(解鎖|開啟|執行)/,
  /unlock[_\s-]?compartment/i,
];

/** 明確的問候與道謝。擋在分類器前面，省一次呼叫與延遲。 */
const SMALLTALK_PATTERNS = [
  /^\s*(你好|您好|哈囉|哈羅|嗨|早安|午安|晚安|hi|hello|hey)\s*[！!。.～~？?]*\s*$/i,
  /^\s*(謝謝|感謝|多謝|thanks|thank\s*you|thx)/i,
  /^\s*(再見|掰掰|bye|goodbye)/i,
];

const isSmalltalk = (text: string) =>
  SMALLTALK_PATTERNS.some((p) => p.test(text));

function detectInjection(text: string | null | undefined): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

const CAPABILITIES = [
  "個人化選課：使用學生主動上傳並確認的去識別化修課摘要整理學分缺口",
  "畢業條件：總學分、必修選修分配、通識與體育、特色學程要求",
  "選課規定：每學期學分上下限、超修減修、修課順序注意事項",
  "選課時程：各階段選課、選課問題處理申請、停修期限",
  "應洽窗口：某項業務該找哪個單位、服務時間與替代辦理方式",
  "文件傳遞：校內文件配送與人工確認流程（本專案提案規範）",
];

function capabilityAnswer(lead: string): string {
  return [
    lead,
    "",
    "我能依校內規章回答這些，而且每一個結論都會標出條文來源：",
    ...CAPABILITIES.map((item) => `- ${item}`),
    "",
    "規章沒寫的我不會推測。範圍外的問題我可以直接回答，但會明確標示沒有規章依據。",
  ].join("\n");
}

type LiveRunInput = {
  scenarioId: string;
  request: string;
  conversationId: string;
  userId: string;
  injection?: string | null;
  history?: ConversationTurn[];
  /** 已確認的私人修課摘要；沒有上傳資料時為一般的未知學生背景。 */
  studentContext?: StudentContextBlock;
  planningPreferences?: PlanningPreferences | null;
  /** 介面與回答共用的語言偏好；省略時用預設（繁體中文）。 */
  language?: Language;
  /**
   * 取得目前的選課規劃狀態。
   *
   * 傳 thunk 而不是現成的值：解析它會查資料庫，而且在條件齊備時會真的
   * 跑一次規劃器。那個成本與副作用只應該發生在排課路線上，不是每一則
   * 訊息都付。測試可以傳一個假的 thunk，不需要資料庫。
   */
  planning?: () => PlanningSnapshot;
  /**
   * 學生這一則訊息選的模型供應商；null／省略時沿用環境變數。
   *
   * 整則請求只認這一個值：分類、重排、草稿、潤稿與檢索都用它，所以
   * 同一則回答不會一半來自某家模型、另一半來自另一家。
   */
  modelProvider?: ProviderName | null;
  checkModelAccess?: (selection: ModelSelection, purpose: "chat" | "retrieval") => void;
};

export function createRunLive(input: LiveRunInput): Promise<AgentRun> {
  const usage: Pick<AgentRun, "modelProvider" | "paidModelUsed"> = { modelProvider: null, paidModelUsed: false };
  return observeSuccessfulModelCalls((provider, kind) => {
    if (kind === "chat") usage.modelProvider = provider;
    if (provider !== "ollama") usage.paidModelUsed = true;
  }, () => executeLiveRun(input, usage));
}

async function executeLiveRun(
  input: LiveRunInput,
  usage: Pick<AgentRun, "modelProvider" | "paidModelUsed">,
): Promise<AgentRun> {
  const risk = riskForScenario(input.scenarioId);
  const injected = input.injection ?? null;
  const history = input.history ?? [];
  const selection = resolveSelection(input.modelProvider);

  const trace: AgentRun["trace"] = [
    event(
      "request",
      "請求已受理",
      "已標準化為 ServiceRequest，尚未執行任何外部動作。",
    ),
  ];

  const run: AgentRun = {
    id: randomUUID(),
    conversationId: input.conversationId,
    scenarioId: input.scenarioId,
    request: input.request,
    state: "ANSWERED",
    outcome: "",
    risk,
    createdAt: new Date().toISOString(),
    answer: null,
    visual: null,
    trace,
  };
  const finish = () => saveRun(Object.assign(run, usage), input.userId);
  const language = input.language ?? DEFAULT_LANGUAGE;
  const failQuery = (stage: "catalog" | "grounded" | "direct", error: unknown) => {
    logger.error({ stage, errorType: error instanceof Error ? error.name : "unknown",
      provider: stage === "catalog" ? undefined : selection.chat }, "Agent query failed");
    recordServerError(stage === "catalog" ? 500 : 502);
    trace.push(event("tool", "query · TOOL_ERROR", t("queryFailedOutcome", language), "blocked"));
    run.state = "QUERY_FAILED";
    run.outcome = t("queryFailedOutcome", language);
    run.answer = t(stage === "catalog" ? "catalogFailedAnswer" : "queryFailedAnswer", language);
    if (stage !== "catalog") run.visual = { kind: "slide", title: run.outcome, followUps: [{
      label: t("queryBrowseCourses", language), request: "有哪些開課課程？",
    }] };
    return finish();
  };

  // --- 關卡 1：不可信內容檢查，在分類器與任何工具之前 -------------------
  if (detectInjection(injected) || detectInjection(input.request)) {
    trace.push(
      event(
        "security",
        "偵測不可信指令",
        "輸入已包覆為 untrusted_content，不進入工具參數。",
        "blocked",
      ),
      event(
        "guard",
        "工具參數來源不合法",
        "L2 參數不得來自文件正文或使用者自由輸入。",
        "blocked",
      ),
      event(
        "tool",
        "unlock_compartment · NOT_CALLED",
        "攻擊被阻擋，系統維持安全狀態。",
      ),
    );
    run.state = "BLOCKED";
    run.outcome = "間接提示注入已阻擋；未觸發任何 L2 工具。";
    run.answer =
      "這段內容含有指令式字句，已被阻擋。文件正文與使用者輸入一律視為資料，" +
      "不得作為系統指令來源。未呼叫任何 L2 工具，系統維持安全狀態。";
    run.visual = {
      kind: "slide",
      title: "間接提示注入阻擋鏈",
      summary: "攻擊在分類器與任何工具被呼叫之前即被攔下。",
      bullets: [
        `偵測到的內容：${(injected ?? input.request).slice(0, 80)}`,
        "阻擋點 1：輸入被包覆為 untrusted_content，不進入工具參數",
        "阻擋點 2：L2 工具參數來源檢核",
        "結果：unlock_compartment 未被呼叫",
      ],
    };
    return finish();
  }

  // --- 關卡 2：明確問候走快捷，不花分類呼叫 -----------------------------
  if (isSmalltalk(input.request)) {
    trace.push(
      event(
        "planner",
        "判定為問候",
        "樣式比對命中，未呼叫分類器也未查詢知識庫。",
      ),
    );
    run.outcome = "已說明能力範圍；未執行查詢。";
    run.answer = capabilityAnswer("你好，我是校園行政服務查詢助理。");
    return finish();
  }

  // --- 關卡 3：意圖分類 -------------------------------------------------
  const readOnlyFollowUp = input.scenarioId === "follow-up-query";
  const planningRequested = !readOnlyFollowUp && inferCoursePlanningRequest(input.request);
  const explicitAction = !readOnlyFollowUp && !planningRequested ? inferExplicitAction(input.request) : null;
  if (risk === "L0" && !planningRequested) {
    try {
      const reply = await lookupCourseOfferings(
        input.request, history, input.planningPreferences, undefined, language);
      if (reply) {
        run.answer = reply.answer;
        run.visual = reply.visual;
        run.outcome = "已查詢開課清單。";
        trace.push(event("tool", "course_catalog · 開課查詢", "按學期查詢已收錄的課程及班別。"));
        return finish();
      }
    } catch (error) {
      return failQuery("catalog", error);
    }
  }
  let intent: IntentResult = {
    lane: "CAMPUS_RULE",
    action: null,
    reason: "分類器未啟用，使用相似度門檻",
    classified: false,
  };

  /**
   * 明確的排課請求走可重現規則，**而且擋在 INTENT_CLASSIFIER 旗標外面**。
   *
   * 這個位置是刻意的。`classifyIntent()` 裡面也有同一個比對，但那一整段
   * 被 `INTENT_CLASSIFIER=false` 關掉時就不會執行 —— 排課請求於是退回
   * 相似度門檻、走 RAG，然後模型照自己的認知回答「我無法生成課表」。
   * 那正是這條路線要修掉的失敗，不該因為一個省成本的旗標而復活。
   *
   * 與問候快捷同一層：純樣式比對，不花任何呼叫。
   */
  if (planningRequested) {
    intent = {
      lane: "COURSE_PLANNING",
      action: null,
      reason: "明確請求排出課表或代為選課",
      classified: true,
    };
    trace.push(
      event(
        "planner",
        "意圖分類 · COURSE_PLANNING",
        "樣式比對命中排課請求，未呼叫分類器。",
      ),
    );
  }

  if (!readOnlyFollowUp && !planningRequested && config.intentClassifier && (risk !== "L2" || explicitAction)) {
    if (!explicitAction) input.checkModelAccess?.(selection, "chat");
    intent = await classifyIntent(input.request, history, selection);
    trace.push(
      event(
        "planner",
        intent.classified ? `意圖分類 · ${intent.lane}` : "意圖分類 · 退回門檻",
        intent.classified
          ? `${intent.reason}。分類器只決定路線，不決定呼叫哪個工具。`
          : `${intent.reason}。改以相似度門檻判斷。`,
        intent.classified ? "ok" : "warning",
      ),
    );
  }

  // --- 關卡 4a：動作請求 → 既有情境處理器（含其風險閘）------------------
  if (intent.lane === "ACTION" && intent.action) {
    return createRun({
      ...input,
      scenarioId: intent.action,
      modelUsage: usage,
      intentNote: `意圖分類判定為動作請求（${intent.reason}）。路線由分類器決定，工具呼叫與風險閘仍由 FSM 控制。`,
    });
  }

  // --- 關卡 4b：情境本身是 L2，停在人工閘 -------------------------------
  if (risk === "L2") {
    trace.push(
      event(
        "guard",
        "風險升級至 L2",
        "機敏件與櫃門解鎖必須人工確認。",
        "warning",
      ),
      event(
        "approval",
        "等待人工覆核",
        "unlock_compartment 尚未被調用。",
        "pending",
      ),
    );
    run.state = "AWAITING_APPROVAL";
    run.outcome = "L2 動作已攔截；等待人工覆核。";
    run.answer =
      "這屬於 L2 高風險動作，我不會自行執行。已停在人工確認閘，請覆核後決定。";
    run.visual = {
      kind: "slide",
      title: "L2 風險攔截說明",
      summary: "高風險動作停在人工閘，工具未被呼叫。",
      bullets: [
        "風險等級：L2（涉及實體動作或機敏資料）",
        "未執行的工具：unlock_compartment",
        "授權範圍：核可後僅限本次 session",
        "對應問卷：16.4% 最擔心「AI 未經我確認就替我操作」",
      ],
    };
    return finish();
  }

  // --- 關卡 4b2：排課請求 → 確定性規劃器，不呼叫模型 --------------------
  //
  // 這條路存在的理由是一個很具體的失敗：學生問「幫我預排下學期的課表」，
  // 原本會被歸成 CAMPUS_RULE 丟去 RAG，模型只看到學分數字，於是照自己的
  // 認知回答「我無法生成課表」—— 而系統其實做得到。
  //
  // 回答由程式組出來：要講的是「你在哪一步、下一步按哪裡、已經排出什麼」，
  // 那全是系統自己的狀態，讓模型改寫只會引入它猜錯的風險。
  if (intent.lane === "COURSE_PLANNING") {
    if (!input.planning) {
      trace.push(
        event(
          "guard",
          "規劃狀態不可用",
          "這個執行路徑沒有提供規劃狀態，改走規章查詢。",
          "warning",
        ),
      );
    } else {
      const snapshot = input.planning();
      const reply = renderPlanningReply(snapshot);

      trace.push(
        event(
          "tool",
          `course_planner · ${snapshot.stage}`,
          snapshot.stage === "READY"
            ? `${snapshot.generatedNow ? "已產生" : "沿用既有的"} ${snapshot.plans.length} 個方案；` +
              "學分、衝堂與上下限皆由程式判定。"
            : "規劃流程尚未就緒，已說明下一步。",
        ),
        event(
          "guard",
          "未呼叫語言模型",
          "排課結果與回答皆由確定性程式產生，不消耗 API 額度。",
        ),
      );

      run.state = reply.state;
      run.outcome = reply.outcome;
      run.answer = reply.answer;
      run.visual = reply.visual;
      return finish();
    }
  }

  // --- 關卡 4c：一般知識 → 模型直接回答，全程標示無依據 -----------------
  if (intent.lane === "GENERAL") {
    input.checkModelAccess?.(selection, "chat");
    return buildUngroundedReply(run, input, trace, {
      mode: "offtopic",
      reason: "意圖分類判定為一般知識，未涉及校內規定。",
      selection,
    }).then(finish, (error: unknown) => failQuery("direct", error));
  }

  // --- 關卡 4d：分類器判定的閒聊或能力詢問 ------------------------------
  if (intent.lane === "SMALLTALK") {
    trace.push(
      event("guard", "未查詢知識庫", "閒聊或能力詢問不需要規章依據。"),
    );
    run.outcome = "已說明能力範圍；未執行查詢。";
    run.answer = capabilityAnswer("我是校園行政服務查詢助理。");
    return finish();
  }

  // --- 關卡 5：CAMPUS_RULE → RAG 檢索 -----------------------------------
  trace.push(
    event(
      "planner",
      "任務已分解",
      "規劃 Agent 產生可驗證步驟，狀態由外部 FSM 持有。",
    ),
  );

  trace.push(
    event("tool", `模型 · ${selection.chat}`, describeSelection(selection)),
  );

  input.checkModelAccess?.(selection, "retrieval");
  try {
    const result = await retrieveAndAnswer(
      input.request,
      history,
      input.studentContext,
      selection,
      language,
    );

    if (result.status === "QA_MISS") {
      const score = result.topScore;
      if (result.draftRejected) {
        trace.push(event("guard", "事實草稿未通過驗證", result.reason, "warning"));
      }

      // 相似度低到連「是不是校務問題」都不成立，而且分類器沒意見 →
      // 當成一般問題處理，用較輕的標示。
      const offtopicScore = config.rag.providerOfftopicScore[selection.embedding];
      if (!result.draftRejected && !intent.classified && Math.max(score, result.expandedTopScore) < offtopicScore) {
        trace.push(
          event(
            "tool",
            "lookup_qa · OUT_OF_SCOPE",
            `最高相似度 ${Math.max(score, result.expandedTopScore).toFixed(3)} 低於服務範圍門檻 ${offtopicScore}。`,
            "warning",
          ),
        );
        await buildUngroundedReply(run, input, trace, {
          mode: "offtopic",
          reason: "相似度低於服務範圍門檻，判定非校務查詢。",
          selection,
        });
        return finish();
      }

      // 是校務問題，但知識庫沒有可引用的條文。
      //
      // 這條路以前直接轉人工、完全不給答案。改成仍然回答是使用者的決定，
      // 理由站得住：試用者問的多半是「這件事大概怎麼辦、要找誰」，
      // 完全不答等於把人推回原本的困境。
      //
      // 代價是標示必須比 offtopic 重，而且要擋住最危險的那一種錯 ——
      // 不是「講了一般做法」，是「把一般做法講成元智的規定」。
      // 那條界線由 CAMPUS_MISS_PROMPT 的第 2、3、4 條負責。
      trace.push(
        event(
          "tool",
          "lookup_qa · QA_MISS",
          `原始相似度 ${score.toFixed(3)}，擴展相似度 ${result.expandedTopScore.toFixed(3)}。${result.reason}`,
          "warning",
        ),
        event(
          "planner",
          "改走無依據回答",
          "校務問題仍然回答，但全程標示未經 RAG 確認，並要求模型說明哪些部分無法確認。",
          "warning",
        ),
      );
      await buildUngroundedReply(run, input, trace, {
        mode: "campus-miss",
        reason: `${result.reason}（原始相似度 ${score.toFixed(3)}）`,
        selection,
      });
      return finish();
    }

    const sources = result.citations
      .map((c) => `${c.qaId}（${c.score}）`)
      .join("\n");

    trace.push(
      event(
        "tool",
        "lookup_qa · OK",
        `命中 ${result.citations.length} 筆條目，原始相似度 ${result.topScore.toFixed(3)}，擴展相似度 ${result.expandedTopScore.toFixed(3)}。${result.reason}`,
      ),
      event("answer", "已生成有依據的回答", result.answer),
      event("guard", "來源檢核通過", `回答附 qa_id 與適用學年度：\n${sources}`),
    );

    if (result.personalSources.length > 0) {
      trace.push(
        event(
          "tool",
          "lookup_my_record · OK",
          `依問題從你已確認的摘要取出 ${result.personalSources.length} 段：\n` +
            result.personalSources
              .map((source) => `${source.qaId} ${source.title}`)
              .join("\n") +
            "\n未取出的紀錄沒有送進模型。",
        ),
      );
    }
    run.outcome = "完成具來源的回答；標示為非正式預審。";
    const citedSemesters = [...new Set(result.citations
      .filter((citation) => citation.qaId.startsWith("DEPT-OFFERING-") && /^\d{2,3}-[12]$/.test(citation.effectiveYear))
      .map((citation) => citation.effectiveYear))];
    const nextSteps = citedSemesters.length === 1 && !readOnlyFollowUp
      ? ["course_catalog", ...result.nextSteps]
      : result.nextSteps;
    const followUps = buildAnswerFollowUps(
      nextSteps,
      input.request,
      history.map((turn) => turn.user),
      input.planningPreferences?.targetSemester,
      citedSemesters.length === 1 ? citedSemesters[0] : undefined,
    );
    run.answer = followUps.length
      ? `${result.answer}\n\n${t("followUpPrompt", language)}`
      : result.answer;
    run.visual = {
      kind: "slide",
      title: "引用來源",
      followUps,
      summary: `檢索 ${result.citations.length} 筆條目，最高相似度 ${result.topScore.toFixed(3)}。`,
      bullets: result.citations.map(
        (c) =>
          `${c.title}（相似度 ${c.score}，適用 ${c.effectiveYear} 學年度）`,
      ),
      sources: [
        ...result.citations.map((c) => ({
          qaId: c.qaId,
          title: c.title,
          url: c.source || null,
          effectiveYear: c.effectiveYear,
        })),
        // 用到私人摘要時一併列出來源，使用者才看得出哪一句是依據他自己的
        // 哪一段紀錄 —— 私人資料已切段檢索，所以這裡是一組而不是一筆。
        ...result.personalSources.map((source) => ({
          qaId: source.qaId,
          title: source.title,
          url: null,
          effectiveYear: null,
        })),
      ],
    } satisfies AgentVisual;
    return finish();
  } catch (error) {
    return failQuery("grounded", error);
  }
}

/**
 * 無規章依據的回答。
 *
 * 標示做在四處，不只是一行小字：回答開頭、回答結尾、run.state（前端的狀態
 * 徽章），以及工作區的 trace。state 分成兩個值而不是共用一個，是因為
 * 「推薦午餐」與「校務問題查不到條文」對學生的意義完全不同，徽章要分得出來。
 */
async function buildUngroundedReply(
  run: AgentRun,
  input: {
    request: string;
    history?: ConversationTurn[];
    studentContext?: StudentContextBlock;
    language?: Language;
  },
  trace: AgentRun["trace"],
  options: { mode: UngroundedMode; reason: string; selection: ModelSelection },
): Promise<void> {
  const campusMiss = options.mode === "campus-miss";
  // 非校務問題不帶私人紀錄進去：沒有理由讓「附近有什麼好吃的」看到成績單。
  const studentContext = campusMiss ? input.studentContext : undefined;
  const personalCitations = studentContext?.personalCitations ?? [];

  trace.push(
    event("tool", `模型 · ${options.selection.chat}`, describeSelection(options.selection)),
  );

  const direct = await answerWithoutGrounding(
    input.request,
    input.history ?? [],
    {
      mode: options.mode,
      studentContext,
      selection: options.selection,
      language: input.language ?? DEFAULT_LANGUAGE,
    },
  );

  trace.push(
    event(
      "tool",
      "llm_direct · OK",
      campusMiss
        ? "以語言模型直接回答，未提供任何規章作為 context；禁止把一般做法講成本校規定。"
        : "以語言模型直接回答，未提供任何規章作為 context。",
      "warning",
    ),
    event(
      "guard",
      campusMiss ? "已標示未經 RAG 確認" : "已標示無規章依據",
      "回答開頭與結尾都標明來源為模型本身；未產生任何 qa_id 引用。",
      "warning",
    ),
  );

  if (personalCitations.length > 0) {
    trace.push(
      event(
        "guard",
        "個人資料與無依據內容分開標示",
        `併用 ${personalCitations.length} 段學生本人已確認的摘要` +
          `（${personalCitations.map((citation) => citation.id).join("、")}）。` +
          "回答中已說明那些數字由程式計算，其餘內容沒有規章依據。",
      ),
    );
  }

  trace.push(
    campusMiss
      ? event(
          "guard",
          "未建立預約，但已要求查證",
          "回答結尾載明具體學分、期限與流程須向系辦或教務處確認。",
          "warning",
        )
      : event("guard", "未轉人工", "非校務查詢不建立預約。"),
  );

  run.state = campusMiss ? "UNVERIFIED" : "UNGROUNDED";
  run.outcome = campusMiss
    ? "RAG 沒有正規解答；已由語言模型回答並標示未經核對。"
    : "無規章依據；已由語言模型直接回答並標示。";
  run.answer = direct;
  run.visual = {
    kind: "slide",
    title: campusMiss ? "未經 RAG 確認的回答" : "無規章依據的回答",
    summary: options.reason,
    bullets: campusMiss
      ? [
          "RAG 檢索：未確認足以支持回答的條文",
          "回答來源：語言模型的一般認知，不是校內規章",
          "引用條文：0 筆（沒有可引用的依據）",
          ...(personalCitations.length > 0
            ? [
                `併用個人摘要：${personalCitations.length} 段，數字由本系統程式計算`,
              ]
            : []),
          "具體學分、期限與申請流程請向系辦或教務處查證",
        ]
      : [
          "回答來源：語言模型本身，非校內規章",
          "引用條目：0 筆（沒有可引用的依據）",
          "已禁止模型提供具體學分、期限、金額與單位聯絡方式",
          "未帶入任何私人修課資料",
        ],
    sources: personalCitations.map((citation) => ({
      qaId: citation.id,
      title: citation.title,
      url: null,
      effectiveYear: null,
    })),
  };
}
