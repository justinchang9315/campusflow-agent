/**
 * 一次請求要用哪一家的模型。
 *
 * 學生可以在網頁上自己選，所以 provider 不能只從環境變數讀 —— 它必須跟著
 * 這一則請求走到每一個會呼叫模型的地方：意圖分類、重排、事實草稿、潤稿、
 * 無依據回答。檢索還要再多一層：用哪個向量模型查，就決定了要查哪一份索引，
 * 拿 A 的向量去查 B 的索引只會得到看起來正常但毫無意義的相似度。
 */
import { config, type ProviderName } from "../config";
import type { EmbeddingModel } from "../rag/store";

export type ModelSelection = {
  /** 聊天、意圖分類、重排用哪一家 */
  chat: ProviderName;
  /** 向量與索引用哪一家 */
  embedding: ProviderName;
  /** 使用者明確選的那一家；null = 沿用環境變數的預設 */
  requested: ProviderName | null;
};

/**
 * 沒有指定時維持原本的行為：聊天與向量各自讀自己的環境變數，允許不同家
 * （例如用 Ollama 算向量、用 OpenAI 回答）。
 *
 * 使用者明確選了一家，就兩邊都用那一家。不開放混搭是刻意的：混搭沒有實際
 * 使用情境，卻會讓「為什麼這一題查不到」變得幾乎無法解釋給同學聽。
 */
export function resolveSelection(requested?: ProviderName | null): ModelSelection {
  if (!requested) {
    return {
      chat: config.llmProvider,
      embedding: config.embeddingProvider,
      requested: null,
    };
  }
  return { chat: requested, embedding: requested, requested };
}

/** 這個選擇要查哪一份索引。 */
export function embeddingIndexOf(selection: ModelSelection): EmbeddingModel {
  return {
    provider: selection.embedding,
    model: config[selection.embedding].embeddingModel,
  };
}

/** 給 trace 與日誌看的一行字；同學看得到，所以寫成模型名而不是代號。 */
export function describeSelection(selection: ModelSelection): string {
  const chat = `${selection.chat}/${config[selection.chat].chatModel}`;
  const index = embeddingIndexOf(selection);
  return `回答 ${chat}　檢索 ${index.provider}/${index.model}`;
}
