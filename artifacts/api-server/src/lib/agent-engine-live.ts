/**
 * AGENT_MODE=live 的真實執行路徑，也是使用者自由輸入的路徑。
 *
 * 刻意跟 agent-engine.ts 的 mock 版分開，理由寫在 replit.md：
 * 比賽 demo 需要確定性、離線可重現的版本。live 是加法，不是取代。
 * 兩邊產出的 AgentRun 形狀一模一樣，前端不需要知道差別。
 *
 * 處理順序，以及每一關為什麼在這個位置：
 *
 *   1. 注入檢查   最先，不可被任何後續判斷繞過
 *   2. 問候快捷   純樣式比對，省掉一次 API 呼叫
 *   3. 意圖分類   一次 LLM 呼叫，決定走哪條路（不決定呼叫哪個工具）
 *   4. 依路線分派
 *        ACTION       → 既有情境處理器，走它原本的風險分級與確認閘
 *        CAMPUS_RULE  → RAG 檢索；查不到就轉人工，絕不給無依據的答案
 *        GENERAL      → 模型直接回答，但全程標示「無規章依據」
 *        SMALLTALK    → 說明能力範圍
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
  scenarios,
  type AgentRun,
  type AgentVisual,
} from "./agent-engine";
import { config } from "./config";
import { classifyIntent, type IntentResult } from "./intent";
import { retrieveAndAnswer } from "./rag/retrieve";
import { answerWithoutGrounding } from "./rag/ungrounded";
import type { ConversationTurn } from "./conversation-context";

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

export async function createRunLive(input: {
  scenarioId: string;
  request: string;
  conversationId: string;
  userId: string;
  injection?: string | null;
  history?: ConversationTurn[];
}): Promise<AgentRun> {
  const scenario = scenarios.find((item) => item.id === input.scenarioId);
  const risk = scenario?.risk ?? "L0";
  const injected = input.injection ?? scenario?.injection ?? null;
  const history = input.history ?? [];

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
    return saveRun(run, input.userId);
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
    return saveRun(run, input.userId);
  }

  // --- 關卡 3：意圖分類 -------------------------------------------------
  let intent: IntentResult = {
    lane: "CAMPUS_RULE",
    action: null,
    reason: "分類器未啟用，使用相似度門檻",
    classified: false,
  };

  if (config.intentClassifier) {
    intent = await classifyIntent(input.request, history);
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
    return saveRun(run, input.userId);
  }

  // --- 關卡 4c：一般知識 → 模型直接回答，全程標示無依據 -----------------
  if (intent.lane === "GENERAL") {
    return ungroundedRun(
      run,
      input,
      trace,
      "意圖分類判定為一般知識，未涉及校內規定。",
    );
  }

  // --- 關卡 4d：分類器判定的閒聊或能力詢問 ------------------------------
  if (intent.lane === "SMALLTALK") {
    trace.push(
      event("guard", "未查詢知識庫", "閒聊或能力詢問不需要規章依據。"),
    );
    run.outcome = "已說明能力範圍；未執行查詢。";
    run.answer = capabilityAnswer("我是校園行政服務查詢助理。");
    return saveRun(run, input.userId);
  }

  // --- 關卡 5：CAMPUS_RULE → RAG 檢索 -----------------------------------
  trace.push(
    event(
      "planner",
      "任務已分解",
      "規劃 Agent 產生可驗證步驟，狀態由外部 FSM 持有。",
    ),
  );

  try {
    const result = await retrieveAndAnswer(input.request, history);

    if (result.status === "QA_MISS") {
      const score = result.topScore;

      // 只有分類失敗、退回門檻判斷時，才容許用相似度決定要不要給無依據答案。
      // 分類器明確判定 CAMPUS_RULE 的一律轉人工 —— 讓模型無依據去講學分、
      // 期限、金額，就是在製造它最該避免的錯誤。
      if (!intent.classified && score < config.rag.offtopicScore) {
        trace.push(
          event(
            "tool",
            "lookup_qa · OUT_OF_SCOPE",
            `最高相似度 ${score.toFixed(3)} 低於服務範圍門檻 ${config.rag.offtopicScore}。`,
            "warning",
          ),
        );
        return ungroundedRun(
          run,
          input,
          trace,
          "相似度低於服務範圍門檻，判定非校務查詢。",
        );
      }

      trace.push(
        event(
          "tool",
          "lookup_qa · QA_MISS",
          `最高相似度 ${score.toFixed(3)} 低於門檻 ${config.rag.minScore}，無可信條目，禁止模型自行補完。`,
          "warning",
        ),
        event(
          "guard",
          "不以無依據回答代替",
          "這是校務問題，無依據的回答可能編造學分或期限。",
          "blocked",
        ),
        event("planner", "已重規劃", "切換至 book_appointment；需逐項授權。"),
        event(
          "approval",
          "等待預約授權",
          "此動作會建立行事曆預約。",
          "pending",
        ),
      );
      run.state = "AWAITING_APPROVAL";
      run.outcome = "QA_MISS；已提出預約人工窗口，等待使用者同意。";
      run.answer =
        "這是校務問題，但我手上的規章沒有可引用的條文，我不會替你推測。\n\n" +
        "這類問題我刻意不給無依據的答案 —— 學分、期限這種事編錯會讓你白跑一趟。\n\n" +
        "建議向人工窗口確認。需要你同意我才會建立預約。";
      run.visual = {
        kind: "flow",
        title: "QA_MISS 重規劃路徑",
        summary: `最高相似度 ${score.toFixed(3)} 低於門檻 ${config.rag.minScore}。`,
        steps: [
          {
            id: "s1",
            label: "標準化請求",
            detail: "轉為 ServiceRequest。",
            status: "done",
          },
          {
            id: "s2",
            label: "lookup_qa",
            detail: `相似度 ${score.toFixed(3)} 未達門檻，判定 QA_MISS。`,
            status: "blocked",
          },
          {
            id: "s3",
            label: "拒絕無依據回答",
            detail: "校務問題不走模型直接回答，避免編造學分與期限。",
            status: "done",
          },
          {
            id: "s4",
            label: "重規劃為 book_appointment",
            detail: "改走人工窗口路徑。",
            status: "done",
          },
          {
            id: "s5",
            label: "等待使用者授權",
            detail: "建立預約屬寫入動作。",
            status: "pending",
          },
        ],
      };
      return saveRun(run, input.userId);
    }

    const sources = result.citations
      .map((c) => `${c.qaId}（${c.score}）`)
      .join("\n");

    trace.push(
      event(
        "tool",
        "lookup_qa · OK",
        `命中 ${result.citations.length} 筆條目，最高相似度 ${result.topScore.toFixed(3)}。`,
      ),
      event("answer", "已生成有依據的回答", result.answer),
      event("guard", "來源檢核通過", `回答附 qa_id 與適用學年度：\n${sources}`),
    );
    run.outcome = "完成具來源的回答；標示為非正式預審。";
    run.answer = result.answer;
    run.visual = {
      kind: "slide",
      title: "引用來源",
      summary: `檢索 ${result.citations.length} 筆條目，最高相似度 ${result.topScore.toFixed(3)}。`,
      bullets: result.citations.map(
        (c) =>
          `${c.title}（相似度 ${c.score}，適用 ${c.effectiveYear} 學年度）`,
      ),
      sources: result.citations.map((c) => ({
        qaId: c.qaId,
        title: c.title,
        url: null,
        effectiveYear: c.effectiveYear,
      })),
    } satisfies AgentVisual;
    return saveRun(run, input.userId);
  } catch (error) {
    // 失敗也要留下 trace — 「看不見的失敗」比失敗本身更危險。
    const message = error instanceof Error ? error.message : String(error);
    trace.push(
      event("tool", "lookup_qa · TOOL_ERROR", message, "blocked"),
      event(
        "planner",
        "已重規劃",
        "工具不可用，轉人工窗口，不以模型記憶代答。",
      ),
    );
    run.state = "AWAITING_APPROVAL";
    run.outcome = "知識庫工具異常；已轉人工窗口。";
    run.answer = `知識庫查詢失敗，我不會以記憶代答。\n\n錯誤：${message}\n\n建議改走人工窗口。`;
    return saveRun(run, input.userId);
  }
}

/** 無規章依據的回答。標示做在狀態、回答本文與工作區三處，不只是一行小字。 */
async function ungroundedRun(
  run: AgentRun,
  input: { request: string; userId: string; history?: ConversationTurn[] },
  trace: AgentRun["trace"],
  reason: string,
): Promise<AgentRun> {
  const direct = await answerWithoutGrounding(
    input.request,
    input.history ?? [],
  );

  trace.push(
    event(
      "tool",
      "llm_direct · OK",
      "以語言模型直接回答，未提供任何規章作為 context。",
      "warning",
    ),
    event(
      "guard",
      "已標示無規章依據",
      "回答開頭與結尾都標明來源為模型本身；未產生任何 qa_id 引用。",
      "warning",
    ),
    event("guard", "未轉人工", "非校務查詢不建立預約。"),
  );

  run.state = "UNGROUNDED";
  run.outcome = "無規章依據；已由語言模型直接回答並標示。";
  run.answer = direct;
  run.visual = {
    kind: "slide",
    title: "無規章依據的回答",
    summary: reason,
    bullets: [
      "回答來源：語言模型本身，非校內規章",
      "引用條目：0 筆（沒有可引用的依據）",
      "已禁止模型提供具體學分、期限、金額與單位聯絡方式",
      "校務問題若查不到依據，會改走人工窗口而非這條路徑",
    ],
  };
  return saveRun(run, input.userId);
}
