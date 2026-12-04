/**
 * 對話串。每個 run 屬於一個對話，每個對話屬於一個使用者。
 *
 * 這一層同時解決了舊紀錄污染 demo 的問題：agent_runs 新增 conversation_id 與
 * user_id 兩欄，而本功能之前存的 run 這兩欄是 NULL，因此不屬於任何帳號，
 * 不會出現在任何對話裡 —— 不用手動清資料庫就自然隔離了。
 */
import { randomUUID } from "node:crypto";
import { database } from "./sqlite";
import { hydrateRun, type AgentRun } from "./agent-engine";
import type { ConversationTurn } from "./conversation-context";

export type Conversation = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  runCount: number;
  lastMessage?: string | null;
};

database.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    title      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
`);

/** agent_runs 原本只有 (id, created_at, payload)，補上歸屬欄位。 */
function addColumnIfMissing(column: string, definition: string): void {
  const columns = database
    .prepare("PRAGMA table_info(agent_runs)")
    .all() as Array<{
    name: string;
  }>;

  if (!columns.some((item) => item.name === column)) {
    database.exec(`ALTER TABLE agent_runs ADD COLUMN ${column} ${definition}`);
  }
}

addColumnIfMissing("conversation_id", "TEXT");
addColumnIfMissing("user_id", "TEXT");

database.exec(
  "CREATE INDEX IF NOT EXISTS idx_runs_conversation ON agent_runs(conversation_id, created_at)",
);

// ---------------------------------------------------------------------------

const DEFAULT_TITLE = "新對話";

export function createConversation(
  userId: string,
  title?: string | null,
): Conversation {
  const now = new Date().toISOString();
  const conversation: Conversation = {
    id: randomUUID(),
    title: title?.trim() || DEFAULT_TITLE,
    createdAt: now,
    updatedAt: now,
    runCount: 0,
    lastMessage: null,
  };

  database
    .prepare(
      "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(conversation.id, userId, conversation.title, now, now);

  return conversation;
}

export function listConversations(userId: string): Conversation[] {
  const rows = database
    .prepare(
      `SELECT c.id, c.title, c.created_at, c.updated_at,
              COUNT(r.id) AS run_count,
              (SELECT r2.payload FROM agent_runs r2
                WHERE r2.conversation_id = c.id
                ORDER BY r2.created_at DESC LIMIT 1) AS last_payload
         FROM conversations c
         LEFT JOIN agent_runs r ON r.conversation_id = c.id
        WHERE c.user_id = ?
        GROUP BY c.id
        ORDER BY c.updated_at DESC
        LIMIT 100`,
    )
    .all(userId) as Array<{
    id: string;
    title: string;
    created_at: string;
    updated_at: string;
    run_count: number;
    last_payload: string | null;
  }>;

  return rows.map((row) => {
    let lastMessage: string | null = null;
    if (row.last_payload) {
      try {
        lastMessage = (JSON.parse(row.last_payload) as AgentRun).request;
      } catch {
        lastMessage = null;
      }
    }

    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      runCount: Number(row.run_count ?? 0),
      lastMessage,
    };
  });
}

/** 回傳 null 代表不存在或不屬於這個使用者 —— 呼叫端一律當 404。 */
export function findConversation(
  userId: string,
  id: string,
): Conversation | null {
  const row = database
    .prepare(
      "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?",
    )
    .get(id, userId) as
    | { id: string; title: string; created_at: string; updated_at: string }
    | undefined;

  if (!row) return null;

  const count = database
    .prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE conversation_id = ?")
    .get(id) as { n: number } | undefined;

  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    runCount: Number(count?.n ?? 0),
  };
}

export function deleteConversation(userId: string, id: string): boolean {
  if (!findConversation(userId, id)) return false;

  database.prepare("DELETE FROM agent_runs WHERE conversation_id = ?").run(id);
  database
    .prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?")
    .run(id, userId);
  return true;
}

export function listConversationRuns(conversationId: string): AgentRun[] {
  return database
    .prepare(
      "SELECT payload FROM agent_runs WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 200",
    )
    .all(conversationId)
    .map((row) =>
      hydrateRun(
        JSON.parse(String((row as { payload: string }).payload)) as AgentRun,
      ),
    );
}

/**
 * 只提供最近的正常問答給 LLM 做短期記憶；阻擋事件、待核可動作與工具軌跡
 * 不進 prompt，避免舊的攻擊內容或執行狀態被誤當成對話指示。
 */
export function listRecentConversationTurns(
  conversationId: string,
  limit: number,
): ConversationTurn[] {
  if (limit <= 0) return [];

  const rows = database
    .prepare(
      "SELECT payload FROM agent_runs WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(conversationId, Math.max(limit * 3, limit)) as Array<{
    payload: string;
  }>;

  const turns: ConversationTurn[] = [];
  for (const row of rows) {
    try {
      const run = JSON.parse(row.payload) as AgentRun;
      if (
        // UNVERIFIED 也算有回答過：校務問題查不到條文時仍然給了答案，
        // 不把它放進短期記憶的話，學生的追問會變成沒有上文的新問題。
        (run.state === "ANSWERED" ||
          run.state === "UNGROUNDED" ||
          run.state === "UNVERIFIED") &&
        run.answer
      ) {
        turns.push({ user: run.request, assistant: run.answer });
      }
    } catch {
      // 舊資料若損壞就略過，不讓短期記憶拖垮新請求。
    }
    if (turns.length >= limit) break;
  }

  return turns.reverse();
}

/**
 * 第一則請求順便當標題，這樣對話列表看得出內容，使用者不用自己命名。
 */
export function touchConversation(id: string, firstRequest: string): void {
  const now = new Date().toISOString();
  const current = database
    .prepare("SELECT title FROM conversations WHERE id = ?")
    .get(id) as { title: string } | undefined;

  if (current?.title === DEFAULT_TITLE && firstRequest.trim()) {
    const title = firstRequest.trim().slice(0, 40);
    database
      .prepare(
        "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
      )
      .run(title, now, id);
    return;
  }

  database
    .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
    .run(now, id);
}

export function findRunOwner(
  runId: string,
): { conversationId: string; userId: string } | null {
  const row = database
    .prepare("SELECT conversation_id, user_id FROM agent_runs WHERE id = ?")
    .get(runId) as
    { conversation_id: string | null; user_id: string | null } | undefined;

  if (!row?.conversation_id || !row.user_id) return null;
  return { conversationId: row.conversation_id, userId: row.user_id };
}
