/**
 * 帳號與 session。
 *
 * 密碼用 Node 內建的 scrypt 加鹽雜湊 —— 不是為了「比較安全」而是因為沒有理由不這樣做：
 * bcrypt/argon2 都是原生模組，在 build.mjs 的 external 黑名單裡，裝了還要處理 binary；
 * 而 node:crypto 的 scrypt 本來就是 KDF，零相依、零設定。
 *
 * 即使這是比賽原型，明文存密碼也不行 —— 同學測試時用的很可能是他自己的常用密碼。
 */
import {
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { database } from "./sqlite";

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE = "campusflow_session";

/**
 * 介面與回答共用同一個語言設定。
 *
 * 跟著帳號走而不是只存在瀏覽器：同學換裝置、或在圖書館電腦登入，拿到的
 * 仍是自己設定的語言。模型選擇是存 localStorage 的（見 model-picker.tsx），
 * 那是「這次想用哪一家」的臨時選擇，和這個不同。
 */
export const LANGUAGES = ["zh-TW", "en"] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "zh-TW";

export function asLanguage(value: unknown): Language | null {
  return LANGUAGES.includes(value as Language) ? (value as Language) : null;
}

export type AuthUser = {
  id: string;
  username: string;
  displayName: string;
  language: Language;
  createdAt: string;
};

database.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE,
    username_fold TEXT NOT NULL UNIQUE,
    display_name  TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

/**
 * 語言欄位是後來加的，既有資料庫的 users 表已經建好，
 * `CREATE TABLE IF NOT EXISTS` 不會再補欄位（同 agent-engine.ts 的作法）。
 */
if (!(database.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>)
  .some((column) => column.name === "language")) {
  database.exec(`ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT '${DEFAULT_LANGUAGE}'`);
}

// ---------------------------------------------------------------------------
// 密碼
// ---------------------------------------------------------------------------

/** 存成自描述格式，日後要調參數也能跟舊紀錄並存。 */
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;

  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);

  // 長度不同時 timingSafeEqual 會丟錯，先擋掉
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------------
// 使用者
// ---------------------------------------------------------------------------

type UserRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  language: string | null;
  created_at: string;
};

const toAuthUser = (row: UserRow): AuthUser => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  // 舊列可能是 NULL，或存了已經不支援的值 —— 都退回預設，不讓它往外流。
  language: asLanguage(row.language) ?? DEFAULT_LANGUAGE,
  createdAt: row.created_at,
});

/** 回傳更新後的使用者；找不到帳號時回 null。 */
export function setUserLanguage(userId: string, language: Language): AuthUser | null {
  database.prepare("UPDATE users SET language = ? WHERE id = ?").run(language, userId);
  const row = database.prepare("SELECT * FROM users WHERE id = ?").get(userId) as UserRow | undefined;
  return row ? toAuthUser(row) : null;
}

/** 帳號比對不分大小寫，但顯示時保留使用者輸入的原樣。 */
const fold = (username: string) => username.trim().toLowerCase();

export class UsernameTakenError extends Error {
  constructor() {
    super("此帳號已被使用");
    this.name = "UsernameTakenError";
  }
}

export class InvalidUsernameError extends Error {
  constructor() {
    super("帳號不能是空字串");
    this.name = "InvalidUsernameError";
  }
}

export async function createUser(input: {
  username: string;
  password: string;
  displayName?: string | null;
}): Promise<AuthUser> {
  const username = input.username.trim();

  // 格式限制在 2026-12-10 為了測試而放寬（見 routes/auth.ts 的註解），
  // 但「不是空字串」這一條不能放寬：username_fold 的唯一性靠它，
  // 而且這一層不應該假設呼叫端已經檢查過。
  if (!username) throw new InvalidUsernameError();

  const existing = database
    .prepare("SELECT id FROM users WHERE username_fold = ?")
    .get(fold(username));

  if (existing) throw new UsernameTakenError();

  const row: UserRow = {
    id: randomUUID(),
    username,
    display_name: input.displayName?.trim() || username,
    password_hash: await hashPassword(input.password),
    // 註冊時還不知道同學習慣哪一種語言；登入後可以自己切，之後就跟著帳號。
    language: DEFAULT_LANGUAGE,
    created_at: new Date().toISOString(),
  };

  database
    .prepare(
      `INSERT INTO users (id, username, username_fold, display_name, password_hash, language, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.username, fold(username), row.display_name, row.password_hash,
      row.language, row.created_at);

  return toAuthUser(row);
}

export async function authenticate(
  username: string,
  password: string,
): Promise<AuthUser | null> {
  const row = database
    .prepare("SELECT * FROM users WHERE username_fold = ?")
    .get(fold(username)) as UserRow | undefined;

  // 帳號不存在時也跑一次雜湊，避免用回應時間反推帳號是否存在
  if (!row) {
    await hashPassword(password);
    return null;
  }

  return (await verifyPassword(password, row.password_hash)) ? toAuthUser(row) : null;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export function createSession(userId: string): { token: string; expiresAt: Date } {
  const token = randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  database
    .prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(token, userId, now.toISOString(), expiresAt.toISOString());

  return { token, expiresAt };
}

export function resolveSession(token: string | undefined): AuthUser | null {
  if (!token) return null;

  const row = database
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ?`,
    )
    .get(token) as (UserRow & { session_expires: string }) | undefined;

  if (!row) return null;

  if (new Date(row.session_expires).getTime() < Date.now()) {
    destroySession(token);
    return null;
  }

  return toAuthUser(row);
}

export function destroySession(token: string | undefined): void {
  if (!token) return;
  database.prepare("DELETE FROM sessions WHERE token = ?").run(token);
}

/** 啟動時清掉過期 session，不然這張表只會長不會縮。 */
export function pruneExpiredSessions(): number {
  const result = database
    .prepare("DELETE FROM sessions WHERE expires_at < ?")
    .run(new Date().toISOString());
  return Number(result.changes ?? 0);
}

// ---------------------------------------------------------------------------
// 固定本機測試帳號
// ---------------------------------------------------------------------------

/**
 * 由 SEED_DEMO_USERS 控制，方便本機重現測試。
 * 共用與正式環境必須關掉，因為密碼是公開在 repo 裡的。
 */
export async function seedDemoUsers(): Promise<string[]> {
  const demos = [
    { username: "demo", password: "campusflow", displayName: "示範學生 A（114 入學）" },
    { username: "demo2", password: "campusflow", displayName: "示範學生 B（113 入學）" },
  ];

  const created: string[] = [];
  for (const demo of demos) {
    try {
      await createUser(demo);
      created.push(demo.username);
    } catch (error) {
      if (!(error instanceof UsernameTakenError)) throw error;
    }
  }
  return created;
}
