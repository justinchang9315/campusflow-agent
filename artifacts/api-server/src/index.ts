// config 必須第一個 import — 它負責載入 .env，其他模組才讀得到金鑰
import { assertLiveConfig, config } from "./lib/config";
import app from "./app";
import { logger } from "./lib/logger";
import { describeAlerting, shouldWarnAboutMissingWebhook } from "./lib/alerting";
import { deleteOrphanRuns } from "./lib/account-deletion";
import { requiresLiveProvider } from "./lib/agent-mode";
import { pruneExpiredSessions, seedDemoUsers } from "./lib/auth";
import { expireAllActiveWorkspaces } from "./lib/agent-workspace/repository";
import { listEmbeddingIndexes, requireEmbeddingIndex } from "./lib/rag/store";
import { database } from "./lib/sqlite";
import { SCHEMA_VERSION, stampSchemaVersion } from "./lib/schema-version";

try {
  assertLiveConfig();
} catch (error) {
  logger.warn({ reason: (error as Error).message }, "Default model is unavailable; local course queries remain available");
}

/**
 * 建表與臨機遷移都跑完了（上面每一個 import 都已經求值），現在蓋版本章。
 *
 * 太新的資料庫在 sqlite.ts 連線時就已經擋掉了，走到這裡的一定是
 * 「新建的」或「舊的、而且剛被補成新結構」。
 */
const schemaVersionBefore = stampSchemaVersion(database);
if (schemaVersionBefore !== SCHEMA_VERSION) {
  logger.warn(
    { from: schemaVersionBefore, to: SCHEMA_VERSION },
    "Upgraded the database schema version record",
  );
}

const prunedSessions = pruneExpiredSessions();

/**
 * 私人修課摘要只在記憶體，行程重啟後必然已經不存在。
 * 資料庫裡若留著「還有效」的 Workspace，介面會顯示一個空殼還在計時，
 * 學生以為資料還在。重啟時一律標記為過期。
 */
const expiredWorkspaces = expireAllActiveWorkspaces();

/**
 * 對話功能之前產生的 run 沒有 user_id，任何以帳號為起點的刪除路徑都
 * 掃不到它們。每次啟動清一次，平常是 0。
 */
const orphanRuns = deleteOrphanRuns();
if (orphanRuns > 0) {
  logger.warn({ orphanRuns }, "Deleted agent runs that belong to no account");
}

if (config.seedDemoUsers) {
  const created = await seedDemoUsers();
  if (created.length > 0) {
    logger.warn(
      { accounts: created },
      "Seeded fixed test accounts with a password committed to the repo. Never enable SEED_DEMO_USERS in a shared environment.",
    );
  }
}

/**
 * 索引是用哪個向量模型建的，要在啟動時就講清楚。
 *
 * 換 EMBEDDING_PROVIDER 之後忘記重建索引的話，RAG 的每一次查詢都會丟錯，
 * 但學生看到的只是「知識庫查詢沒有完成」—— 真正的原因（索引是 A 模型、
 * 查詢設定是 B 模型）埋在請求層的日誌裡，要翻很久才找得到。
 *
 * 這裡只警告不中止：帳號、工作區與選課規劃不需要向量索引，
 * 沒有理由因為索引沒建好就讓整個後端起不來。
 */
function describeKnowledgeIndexes(): string {
  const indexes = listEmbeddingIndexes();
  const provider = config.embeddingProvider;

  try {
    requireEmbeddingIndex({ provider, model: config[provider].embeddingModel });
  } catch (error) {
    if (requiresLiveProvider(config.agentMode, config.freeTextMode)) {
      logger.warn(
        { err: error },
        "Default EMBEDDING_PROVIDER has no index; students must pick another model until ingest runs",
      );
    }
  }

  if (indexes.length === 0) return "（無）";
  return indexes
    .map((index) => `${index.provider}/${index.model} ${index.chunks}段`)
    .join("、");
}

const knowledgeIndexes = describeKnowledgeIndexes();

const rawPort = process.env["PORT"] ?? "5000";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info(
    {
      port,
      agentMode: config.agentMode,
      freeTextMode: config.freeTextMode,
      answerStyle: config.answerStyle,
      llmProvider: config.llmProvider,
      embeddingProvider: config.embeddingProvider,
      // 多份索引可以並存，學生各自選模型，所以全部列出來
      knowledgeIndexes,
      schoolConnector: config.school.connectorMode,
      selfRegister: config.allowSelfRegister,
      deliveryScenario: config.showDeliveryScenario,
      schemaVersion: SCHEMA_VERSION,
      errorAlerting: describeAlerting(),
      prunedSessions,
      expiredWorkspaces,
    },
    "Server listening",
  );

  if (shouldWarnAboutMissingWebhook()) {
    logger.warn(
      "ALERT_WEBHOOK_URL is not set: server errors will only reach the log file. " +
        "During the pilot nobody is watching the log, so failures stay invisible until a student reports them.",
    );
  }
});
