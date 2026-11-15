import { randomUUID } from "node:crypto";
import { event, saveRun, type AgentRun } from "./agent-engine";

/** 自由輸入停用時仍建立一筆可見的 run，讓前端不用處理特殊錯誤格式。 */
export function createOfflineRun(input: {
  scenarioId: string;
  request: string;
  conversationId: string;
  userId: string;
}): AgentRun {
  const run: AgentRun = {
    id: randomUUID(),
    conversationId: input.conversationId,
    scenarioId: input.scenarioId,
    request: input.request,
    state: "ANSWERED",
    outcome: "離線展示模式；未呼叫語言模型或外部服務。",
    risk: "L0",
    createdAt: new Date().toISOString(),
    answer:
      "目前是離線展示模式，所以我不會把這段自由輸入送到外部模型。\n\n" +
      "你仍然可以使用上方的評測情境，完整展示風險分級、人工確認、失敗重規劃與配送流程。" +
      "若要恢復自由提問，請設定 FREE_TEXT_MODE=live 並提供有效的模型金鑰。",
    visual: {
      kind: "slide",
      title: "離線展示模式",
      summary: "網站與確定性情境可正常運作，自由提問暫不呼叫 LLM。",
      bullets: [
        "外部模型呼叫：0 次",
        "API Key：不需要",
        "可用功能：所有預設競賽情境與執行軌跡",
        "恢復方式：FREE_TEXT_MODE=live",
      ],
    },
    trace: [
      event("request", "請求已受理", "已辨識為自由輸入。"),
      event(
        "guard",
        "離線模式已啟用",
        "未呼叫 LLM、embedding 或其他外部服務。",
        "warning",
      ),
    ],
  };

  return saveRun(run, input.userId);
}
