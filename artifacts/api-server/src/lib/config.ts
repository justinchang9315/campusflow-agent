/**
 * 集中管理所有環境變數。全專案只有這個檔案可以讀 process.env。
 *
 * 金鑰放在 repo 根目錄的 .env（見 .env.example）。Node 24 內建
 * process.loadEnvFile()，所以不需要安裝 dotenv。
 */
import { existsSync } from "node:fs";
import { fromRepoRoot } from "./paths";
import { requiresLiveProvider, type FreeTextMode } from "./agent-mode";

const envPath = fromRepoRoot(".env");

if (existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

type Provider = "ollama" | "openai" | "gemini";
/** 同一個聯集，給需要逐次指定 provider 的呼叫端用。 */
export type ProviderName = Provider;
type AnswerStyle = "natural" | "formal";

function str(key: string, fallback: string): string {
  const value = process.env[key];
  return value === undefined || value === "" ? fallback : value;
}

function num(key: string, fallback: number): number {
  const parsed = Number(process.env[key]);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function provider(key: string, fallback: Provider): Provider {
  const value = str(key, fallback).toLowerCase();
  if (value !== "ollama" && value !== "openai" && value !== "gemini") {
    throw new Error(`${key} must be "ollama", "openai", or "gemini"`);
  }
  return value;
}

function freeTextMode(): FreeTextMode {
  const value = str("FREE_TEXT_MODE", "live").toLowerCase();
  if (value !== "live" && value !== "disabled") {
    throw new Error(
      `FREE_TEXT_MODE must be "live" or "disabled", got "${value}"`,
    );
  }
  return value;
}

function answerStyle(): AnswerStyle {
  const value = str("ANSWER_STYLE", "natural").toLowerCase();
  if (value !== "natural" && value !== "formal") {
    throw new Error(
      `ANSWER_STYLE must be "natural" or "formal", got "${value}"`,
    );
  }
  return value;
}

function boundedInteger(
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = num(key, fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${key} must be an integer between ${min} and ${max}, got "${value}"`,
    );
  }
  return value;
}

export const config = {
  agentMode: str("AGENT_MODE", "mock") === "live" ? "live" : "mock",
  // 自由輸入和情境按鈕分開控制。disabled 時網站可完全無 Key 啟動。
  freeTextMode: freeTextMode(),
  answerStyle: answerStyle(),
  conversationHistoryTurns: boundedInteger(
    "CONVERSATION_HISTORY_TURNS",
    4,
    0,
    10,
  ),

  /**
   * 這裡的預設是 ollama，而 .env.example 寫的是 openai。**兩者刻意不同。**
   *
   * .env.example 是給人照著設的，所以要指向唯一建好索引的那一家
   * （目前只有 OpenAI，747 段）—— 照著範本設成 ollama 的人，第一次
   * 查詢就會撞到「索引是用別的模型建的」而不是拿到答案。
   *
   * 但「完全沒設定」要往哪邊倒，是另一個問題，而且不對稱：倒向自架的
   * ollama 最糟是查不到；倒向 openai 則可能在沒有人打算花錢的情況下
   * 開始花錢、把內容送去外部服務。所以沒設定時走 ollama。
   *
   * 要改的話兩邊一起改，不要只為了「看起來一致」而動其中一邊。
   */
  llmProvider: provider("LLM_PROVIDER", "ollama"),
  embeddingProvider: provider("EMBEDDING_PROVIDER", "ollama"),

  /**
   * 每位使用者在過去 24 小時內可以用付費模型（openai／gemini）跑幾次。
   * 0 = 不限。
   *
   * 學生可以在網頁上自己選模型，所以這個上限不是裝飾：沒有它，一個人
   * 按一整個下午就能把額度用完，而付錢的是你，不是他。自架模型不計入。
   */
  paidRunsPerDay: boundedInteger("PAID_RUNS_PER_DAY", 20, 0, 10_000),

  ollama: {
    baseUrl: str("OLLAMA_BASE_URL", "http://127.0.0.1:11434").trim().replace(/\/+$/, ""),
    chatModel: str("OLLAMA_CHAT_MODEL", "qwen3:8b"),
    embeddingModel: str("OLLAMA_EMBEDDING_MODEL", "bge-m3"),
    timeoutMs: boundedInteger("OLLAMA_TIMEOUT_MS", 120_000, 1_000, 600_000),
    contextLength: boundedInteger("OLLAMA_NUM_CTX", 16_384, 2_048, 65_536),
  },

  openai: {
    apiKey: str("OPENAI_API_KEY", ""),
    chatModel: str("OPENAI_CHAT_MODEL", "gpt-4o-mini"),
    embeddingModel: str("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
  },

  gemini: {
    apiKey: str("GEMINI_API_KEY", ""),
    chatModel: str("GEMINI_CHAT_MODEL", "gemini-3.8-flash"),
    embeddingModel: str("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
  },

  rag: {
    topK: num("RAG_TOP_K", 4),
    // 語意候選門檻，字面搜尋可補足低分查詢，再交重排確認證據。
    minScore: num("RAG_MIN_SCORE", 0.43),
    // 低於此分連「是不是校務查詢」都不成立 → UNGROUNDED，較輕的標示。
    offtopicScore: num("RAG_OFFTOPIC_SCORE", 0.32),
    // 重排：先取較多候選，再請模型依「哪段真的答得了」挑出 topK
    rerank: str("RERANK", "true") !== "false",
    rerankCandidates: boundedInteger("RERANK_CANDIDATES", 40, 1, 100),
    // 依 embedding 供應商覆寫門檻。不同模型的 cosine 分布必須各自驗證。
    providerMinScore: {
      openai: num("RAG_MIN_SCORE_OPENAI", num("RAG_MIN_SCORE", 0.43)),
      gemini: num("RAG_MIN_SCORE_GEMINI", num("RAG_MIN_SCORE", 0.43)),
      ollama: num("RAG_MIN_SCORE_OLLAMA", num("RAG_MIN_SCORE", 0.43)),
    },
    providerOfftopicScore: {
      openai: num("RAG_OFFTOPIC_SCORE_OPENAI", num("RAG_OFFTOPIC_SCORE", 0.32)),
      gemini: num("RAG_OFFTOPIC_SCORE_GEMINI", num("RAG_OFFTOPIC_SCORE", 0.32)),
      ollama: num("RAG_OFFTOPIC_SCORE_OLLAMA", num("RAG_OFFTOPIC_SCORE", 0.32)),
    },
  },

  // 意圖分類器：用一次 LLM 呼叫判斷請求該走哪條路線。
  // 關掉會退回純相似度門檻判斷（較不準，但不需要額外呼叫）。
  intentClassifier: str("INTENT_CLASSIFIER", "true") !== "false",

  // 模擬機器人配送的全程秒數。本機測試時可調短。
  robotDeliverySeconds: num("ROBOT_DELIVERY_SECONDS", 30),

  // 固定測試帳號的密碼公開在 repo 裡；預設關閉，共用環境不得啟用。
  seedDemoUsers: str("SEED_DEMO_USERS", "false") === "true",

  /**
   * 是否開放自助註冊。預設關閉。
   *
   * 封測是邀請制：帳號由 `pnpm run pilot-users` 預先配發，密碼是隨機產生的。
   * 這樣同學不會把自己的常用密碼交給一個學生自製的原型系統 —— 這是
   * lib/auth.ts 開頭那段註解點出的風險，關掉註冊是唯一能真正解決它的做法。
   *
   * 預設關閉而不是預設開啟：網址交出去之後就收不回來，而「忘了關」和
   * 「忘了開」的代價完全不對等。要開的人必須自己寫下 ALLOW_SELF_REGISTER=true。
   */
  allowSelfRegister: str("ALLOW_SELF_REGISTER", "false") === "true",

  /**
   * 聊天頁要不要顯示「文件配送協助」那張服務卡。
   *
   * 封測聚焦在選課與校務問答。配送是整份系統裡唯一帶實體動作的情境，
   * 它一直是模擬的 —— 但一張寫著「文件配送協助」的卡片擺在那裡，
   * 同學沒有理由不以為按下去真的會有東西被送出去。封測期間沒有人
   * 在旁邊解釋，所以入口預設收起來。
   *
   * 收起來的只有入口，不是能力：同學打字問「可以幫我送公文嗎」，
   * 意圖分類仍然會接到，仍然會回「這是模擬、實體動作一定要人工確認」。
   * 這比假裝聽不懂誠實。
   */
  showDeliveryScenario: str("SHOW_DELIVERY_SCENARIO", "false") === "true",

  /**
   * 速率限制。做成可設定是因為合理的數字取決於實際怎麼用 ——
   * 同學連點後續追問按鈕的頻率，要觀察過才知道。
   *
   * authPerWindow 的視窗是 10 分鐘，modelPerMinute 是 1 分鐘。
   * 兩者都設 0 等於關閉；測試會把它們調高，避免連續送出的
   * HTTP 測試被自己的防護擋下。
   */
  rateLimit: {
    authPerWindow: boundedInteger("AUTH_RATE_LIMIT_PER_10MIN", 20, 0, 100_000),
    modelPerMinute: boundedInteger("MODEL_RATE_LIMIT_PER_MINUTE", 12, 0, 100_000),
  },

  /**
   * SQLite 檔位置。空字串代表預設的 `.data/campus-agent.sqlite`。
   *
   * 存在的理由有兩個：測試要能用 `:memory:` 而不是寫進開發資料庫；
   * 上線時資料檔必須放在持久化磁碟，而那個路徑不會在 repo 裡面。
   */
  databasePath: str("CAMPUSFLOW_DB_PATH", ""),

  school: {
    connectorMode:
      str("SCHOOL_CONNECTOR_MODE", "mock") === "live" ? "live" : "mock",
    ssoBaseUrl: str("SCHOOL_SSO_BASE_URL", ""),
    ssoClientId: str("SCHOOL_SSO_CLIENT_ID", ""),
    ssoClientSecret: str("SCHOOL_SSO_CLIENT_SECRET", ""),
  },
} as const;

/**
 * 驗證模型設定。啟動時用來提示缺少的設定，需要模型的請求再檢查一次。
 *
 * 只有真的會走 live 路徑時才要求 Key。AGENT_MODE=mock 且
 * FREE_TEXT_MODE=disabled 時是完整的離線模式。
 */
export function assertProviderConfig(selected: Provider): void {
  if (selected === "ollama") {
    const url = URL.parse(config.ollama.baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("OLLAMA_BASE_URL 需為 Ollama 的 HTTP(S) 服務根網址，例如 http://127.0.0.1:11434");
    }
    return;
  }

  if (!config[selected].apiKey.trim()) {
    const key = selected === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY";
    throw new Error(`使用 ${selected} 需要設定 ${key}。自架模型可選 ollama。`);
  }
}

export function assertLiveConfig(): void {
  if (!requiresLiveProvider(config.agentMode, config.freeTextMode)) return;

  for (const selected of new Set([config.llmProvider, config.embeddingProvider])) {
    assertProviderConfig(selected);
  }
}
