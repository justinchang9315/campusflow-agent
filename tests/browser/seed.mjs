/**
 * 把瀏覽器測試需要、但不該靠模型產生的資料直接寫進測試資料庫。
 *
 * 為什麼不用真的跑一次 Agent：徽章測的是「前端有沒有把狀態畫對」。
 * 要讓模型自然產出 UNVERIFIED，得準備一題知識庫刻意查不到的問題，
 * 然後祈禱它這次真的分到那條路線 —— 那是在測模型，不是在測徽章，
 * 而且每跑一次都要付錢、都可能換答案。狀態是伺服器寫進 payload 的
 * 一個字串，直接寫進去，徽章該壞的時候一樣會壞。
 *
 * 真正端到端的路徑（註冊、上傳 PDF、確認、排課）仍然全程走真的請求，
 * 見 smoke.py。這裡只補那三顆靠模型拿不穩的徽章。
 */
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { scryptSync, randomBytes } from "node:crypto";

const [databasePath, username, password] = process.argv.slice(2);
if (!databasePath || !username || !password) {
  console.error("用法：node seed.mjs <資料庫路徑> <帳號> <密碼>");
  process.exit(1);
}

const database = new DatabaseSync(databasePath);

/**
 * 密碼雜湊要跟 lib/auth.ts 完全一致，否則登入會失敗。
 *
 * 鹽是以 **Buffer** 餵進 scrypt、以 hex 存起來的。拿 hex 字串去算
 * 會得到完全不同的結果，而且只會在登入那一刻才看得出來。
 */
function hashPassword(plain) {
  const salt = randomBytes(16);
  const derived = scryptSync(plain, salt, 64).toString("hex");
  return `scrypt$${salt.toString("hex")}$${derived}`;
}

const now = new Date().toISOString();
const userId = randomUUID();

database
  .prepare(
    `INSERT INTO users (id, username, username_fold, display_name, password_hash, language, created_at)
     VALUES (?, ?, ?, ?, ?, 'zh-TW', ?)`,
  )
  .run(
    userId,
    username,
    username.trim().toLowerCase(),
    "徽章測試",
    hashPassword(password),
    now,
  );

const conversationId = randomUUID();
database
  .prepare(
    `INSERT INTO conversations (id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
  .run(conversationId, userId, "徽章狀態", now, now);

/**
 * 結果徽章與確認閘各有一則，讓畫面測試可以辨認查詢故障和待核可動作。
 */
const states = [
  { state: "ANSWERED", request: "徽章測試：有依據", outcome: "依規章回答" },
  { state: "UNGROUNDED", request: "徽章測試：非校務", outcome: "一般知識回答" },
  { state: "UNVERIFIED", request: "徽章測試：查無條文", outcome: "未經 RAG 確認" },
  { state: "QUERY_FAILED", request: "徽章測試：查詢故障", outcome: "查詢服務暫時無法完成" },
  { state: "AWAITING_APPROVAL", request: "徽章測試：人工核可", outcome: "等待動作確認" },
];

for (const [index, item] of states.entries()) {
  const run = {
    id: randomUUID(),
    conversationId,
    scenarioId: "qa-grounded",
    request: item.request,
    state: item.state,
    outcome: item.outcome,
    risk: "L0",
    // 時間錯開，讓畫面順序固定，不然三則同一毫秒的排序沒有保證
    createdAt: new Date(Date.now() + index * 1000).toISOString(),
    modelProvider: null,
    answer: `這是 ${item.state} 的測試回答。`,
    visual: null,
    trace: [],
  };

  database
    .prepare(
      `INSERT INTO agent_runs (id, created_at, payload, conversation_id, user_id, model_provider)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    )
    .run(run.id, run.createdAt, JSON.stringify(run), conversationId, userId);
}

database.close();
console.log(`已建立徽章測試帳號 ${username}，對話 ${conversationId}，${states.length} 則 run`);
