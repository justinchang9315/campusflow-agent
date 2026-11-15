/**
 * OpenAI / Gemini 的統一介面。刻意只用 Node 內建 fetch，不裝任何 SDK：
 *   - 不必等 pnpm-workspace.yaml 的 minimumReleaseAge（1 天）
 *   - 不增加供應鏈風險
 *   - 兩家 API 都只是 HTTPS JSON，SDK 沒有帶來實質好處
 *
 * 換 provider 只要改 .env 的 LLM_PROVIDER / EMBEDDING_PROVIDER。
 */
import { config } from "../config";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type EmbeddingResult = {
  vectors: number[][];
  /** 寫進 DB 當指紋，避免用 A 模型建索引、用 B 模型查詢。 */
  model: string;
  provider: string;
  dimensions: number;
};

const OPENAI_BASE = "https://api.openai.com/v1";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

/** 速率限制與暫時過載才重試。其他錯誤（金鑰錯、模型下架）重試沒用，直接拋。 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  let lastError = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

    if (response.ok) return (await response.json()) as T;

    const detail = await response.text().catch(() => "");
    lastError = `${response.status} ${response.statusText} ${detail.slice(0, 300)}`;

    if (!RETRYABLE_STATUS.has(response.status) || attempt === MAX_ATTEMPTS) {
      throw new Error(`LLM request failed: ${lastError}`);
    }

    // 429 與 503 常常是瞬時的（Gemini Flash 尖峰時特別容易），退避後再試
    await sleep(400 * attempt);
  }

  throw new Error(`LLM request failed after ${MAX_ATTEMPTS} attempts: ${lastError}`);
}

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

async function embedOpenAI(texts: string[]): Promise<EmbeddingResult> {
  const model = config.openai.embeddingModel;
  const data = await postJson<{ data: Array<{ embedding: number[]; index: number }> }>(
    `${OPENAI_BASE}/embeddings`,
    { model, input: texts },
    { authorization: `Bearer ${config.openai.apiKey}` },
  );

  const vectors = data.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
  return { vectors, model, provider: "openai", dimensions: vectors[0]?.length ?? 0 };
}

async function embedGemini(texts: string[], taskType: string): Promise<EmbeddingResult> {
  const model = config.gemini.embeddingModel;
  const data = await postJson<{ embeddings: Array<{ values: number[] }> }>(
    `${GEMINI_BASE}/models/${model}:batchEmbedContents?key=${config.gemini.apiKey}`,
    {
      requests: texts.map((text) => ({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        taskType,
      })),
    },
  );

  const vectors = data.embeddings.map((item) => item.values);
  return { vectors, model, provider: "gemini", dimensions: vectors[0]?.length ?? 0 };
}

/**
 * 建索引時用 RETRIEVAL_DOCUMENT，查詢時用 RETRIEVAL_QUERY。
 * Gemini 的非對稱 embedding 會因此明顯更準；OpenAI 沒有這個概念，參數會被忽略。
 */
export async function embed(
  texts: string[],
  kind: "document" | "query" = "document",
): Promise<EmbeddingResult> {
  if (texts.length === 0) {
    return { vectors: [], model: "", provider: config.embeddingProvider, dimensions: 0 };
  }

  return config.embeddingProvider === "gemini"
    ? embedGemini(texts, kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT")
    : embedOpenAI(texts);
}

// ---------------------------------------------------------------------------
// Chat / generation
// ---------------------------------------------------------------------------

async function chatOpenAI(messages: ChatMessage[], temperature: number): Promise<string> {
  const data = await postJson<{ choices: Array<{ message: { content: string | null } }> }>(
    `${OPENAI_BASE}/chat/completions`,
    { model: config.openai.chatModel, messages, temperature },
    { authorization: `Bearer ${config.openai.apiKey}` },
  );

  return data.choices[0]?.message?.content ?? "";
}

async function chatGemini(messages: ChatMessage[], temperature: number): Promise<string> {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system");

  const data = await postJson<{
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  }>(`${GEMINI_BASE}/models/${config.gemini.chatModel}:generateContent?key=${config.gemini.apiKey}`, {
    contents: turns.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    })),
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { temperature },
  });

  return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
}

export async function chat(messages: ChatMessage[], temperature = 0): Promise<string> {
  return config.llmProvider === "gemini"
    ? chatGemini(messages, temperature)
    : chatOpenAI(messages, temperature);
}
