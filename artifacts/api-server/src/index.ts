// config 必須第一個 import — 它負責載入 .env，其他模組才讀得到金鑰
import { assertLiveConfig, config } from "./lib/config";
import app from "./app";
import { logger } from "./lib/logger";
import { pruneExpiredSessions, seedDemoUsers } from "./lib/auth";
import { expireAllActiveWorkspaces } from "./lib/agent-workspace/repository";

assertLiveConfig();

const prunedSessions = pruneExpiredSessions();

/**
 * 私人修課摘要只在記憶體，行程重啟後必然已經不存在。
 * 資料庫裡若留著「還有效」的 Workspace，介面會顯示一個空殼還在計時，
 * 學生以為資料還在。重啟時一律標記為過期。
 */
const expiredWorkspaces = expireAllActiveWorkspaces();

if (config.seedDemoUsers) {
  const created = await seedDemoUsers();
  if (created.length > 0) {
    logger.warn(
      { accounts: created },
      "Seeded fixed test accounts with a password committed to the repo. Never enable SEED_DEMO_USERS in a shared environment.",
    );
  }
}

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
      schoolConnector: config.school.connectorMode,
      prunedSessions,
      expiredWorkspaces,
    },
    "Server listening",
  );
});
