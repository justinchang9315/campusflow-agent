/**
 * 哪些模型現在真的能用，以及不能用的理由。
 *
 * 「能用」有兩個條件，缺一個都不算：
 *
 *   1. 連線設定齊備 —— 付費供應商要有金鑰，自架服務要有合法的服務網址
 *   2. 這一家的向量索引已經建好 —— 沒有索引就無法檢索，回答會變成沒有依據
 *
 * 兩個原因要分開講，因為處理方式完全不同：一個是去填金鑰，一個是去建索引。
 * 這些字串會直接顯示給同學，所以寫成人看得懂的句子，不是錯誤代碼。
 *
 * 這裡不檢查「自架服務是不是真的連得上」：那需要發出網路請求，會讓每次
 * 開啟頁面都多等一個來回，而且服務可能在選完之後才斷線。連不上時由
 * provider.ts 的逾時與錯誤訊息負責講清楚。
 */
import { assertProviderConfig, config, type ProviderName } from "../config";
import { listEmbeddingIndexes } from "../rag/store";

export const PROVIDERS = ["ollama", "openai", "gemini"] as const;

export function isProviderName(value: unknown): value is ProviderName {
  return typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);
}

const LABELS: Record<ProviderName, string> = {
  ollama: "校內自架",
  openai: "OpenAI",
  gemini: "Google Gemini",
};

/**
 * 資料會不會離開學校自己的機器。
 *
 * 這一句一定要顯示給同學看：選雲端模型等於把他的問題與修課摘要送到校外的
 * 公司，那是他自己該知道並且自己決定的事，不該藏在設定檔裡。
 */
const PRIVACY_NOTES: Record<ProviderName, string> = {
  ollama: "問題與修課摘要只送到學校自架的模型服務，不會離開校內機器。",
  openai: "問題與修課摘要會送到 OpenAI 的伺服器（美國）處理。",
  gemini: "問題與修課摘要會送到 Google 的伺服器（美國）處理。",
};

export type ProviderStatus = {
  provider: ProviderName;
  label: string;
  chatModel: string;
  embeddingModel: string;
  available: boolean;
  unavailableReason: string | null;
  /** 這一家的索引有幾段；0 = 還沒建 */
  indexChunks: number;
  /** true = 資料會送到校外 */
  external: boolean;
  privacyNote: string;
  /** 沒有特別選的時候用哪一個 */
  isDefault: boolean;
};

function configurationProblem(provider: ProviderName): string | null {
  try {
    assertProviderConfig(provider);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export function listProviderStatus(): ProviderStatus[] {
  const indexes = listEmbeddingIndexes();

  return PROVIDERS.map((provider) => {
    const embeddingModel = config[provider].embeddingModel;
    const index = indexes.find(
      (item) => item.provider === provider && item.model === embeddingModel,
    );
    const reason =
      configurationProblem(provider) ??
      (index
        ? null
        : `還沒用 ${embeddingModel} 建立知識庫索引，所以查不到校規依據。`);

    return {
      provider,
      label: LABELS[provider],
      chatModel: config[provider].chatModel,
      embeddingModel,
      available: reason === null,
      unavailableReason: reason,
      indexChunks: index?.chunks ?? 0,
      external: provider !== "ollama",
      privacyNote: PRIVACY_NOTES[provider],
      isDefault: provider === config.llmProvider,
    };
  });
}

export function findProviderStatus(provider: ProviderName): ProviderStatus {
  const status = listProviderStatus().find((item) => item.provider === provider);
  if (!status) throw new Error(`未知的模型供應商：${provider}`);
  return status;
}
