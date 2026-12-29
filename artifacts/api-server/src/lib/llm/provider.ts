/** Ollama、OpenAI 和 Gemini 共用的聊天與向量介面。 */
import { AsyncLocalStorage } from "node:async_hooks";
import { config, type ProviderName } from "../config";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type ChatFormat = "object" | "integer-array";
const successfulCall = new AsyncLocalStorage<(provider: ProviderName, kind: "chat" | "embedding") => void>();

export function observeSuccessfulModelCalls<T>(
  observer: (provider: ProviderName, kind: "chat" | "embedding") => void,
  operation: () => Promise<T>,
): Promise<T> {
  return successfulCall.run(observer, operation);
}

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

async function postOllama<T>(endpoint: "/api/chat" | "/api/embed", body: unknown): Promise<T> {
  const signal = AbortSignal.timeout(config.ollama.timeoutMs);
  try {
    const response = await fetch(`${config.ollama.baseUrl}${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `Ollama ${endpoint} 回傳 HTTP ${response.status}。` +
        (response.status === 404 ? " 請檢查 Ollama 版本並確認已下載設定的模型。" : ""),
      );
    }
    return await response.json() as T;
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Ollama ${endpoint} 超過 ${config.ollama.timeoutMs / 1000} 秒。`);
    }
    if (error instanceof TypeError || error instanceof SyntaxError) {
      throw new Error(`無法取得 Ollama ${endpoint} 的有效回應，請檢查容器與 SSH 轉送。`);
    }
    throw error;
  }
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

async function embedOllama(texts: string[]): Promise<EmbeddingResult> {
  const model = config.ollama.embeddingModel;
  const data = await postOllama<{ embeddings?: unknown } | null>("/api/embed", {
    model,
    input: texts,
    truncate: false,
  });
  const vectors = data?.embeddings;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error("Ollama 回傳的向量數量與請求不符。");
  }
  const dimensions = Array.isArray(vectors[0]) ? vectors[0].length : 0;
  if (!dimensions || vectors.some((vector) => !Array.isArray(vector) ||
    vector.length !== dimensions || !vector.every(Number.isFinite) ||
    !vector.some((value) => value !== 0))) {
    throw new Error("Ollama 回傳了無效或維度不一致的向量。");
  }
  return { vectors, model, provider: "ollama", dimensions };
}

/**
 * 建索引時用 RETRIEVAL_DOCUMENT，查詢時用 RETRIEVAL_QUERY。
 * Gemini 的非對稱 embedding 會因此明顯更準；OpenAI 沒有這個概念，參數會被忽略。
 */
export async function embed(
  texts: string[],
  kind: "document" | "query" = "document",
  provider: ProviderName = config.embeddingProvider,
): Promise<EmbeddingResult> {
  if (texts.length === 0) {
    return { vectors: [], model: "", provider, dimensions: 0 };
  }

  const result = await (provider === "ollama" ? embedOllama(texts) : provider === "gemini"
    ? embedGemini(texts, kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT") : embedOpenAI(texts));
  successfulCall.getStore()?.(provider, "embedding");
  return result;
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

async function chatOllama(
  messages: ChatMessage[],
  temperature: number,
  format: ChatFormat | undefined,
): Promise<string> {
  const data = await postOllama<{ message?: { content?: unknown } } | null>("/api/chat", {
    model: config.ollama.chatModel,
    messages,
    stream: false,
    think: false,
    options: { temperature, num_ctx: config.ollama.contextLength },
    format: format === "object"
      ? "json"
      : format === "integer-array"
        ? { type: "array", items: { type: "integer" } }
        : undefined,
  });
  const content = data?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Ollama 未回傳可用的文字內容。");
  }
  return content;
}

export async function chat(
  messages: ChatMessage[],
  temperature = 0,
  format?: ChatFormat,
  provider: ProviderName = config.llmProvider,
): Promise<string> {
  const result = await (provider === "ollama" ? chatOllama(messages, temperature, format) : provider === "gemini"
    ? chatGemini(messages, temperature) : chatOpenAI(messages, temperature));
  successfulCall.getStore()?.(provider, "chat");
  return result;
}
