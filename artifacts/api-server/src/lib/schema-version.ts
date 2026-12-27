/**
 * SQLite 結構的版本記錄。封測待辦清單第 3 項。
 *
 * 這裡**不是**一套遷移框架。13 張資料表散在 9 個模組裡，各自用
 * `CREATE TABLE IF NOT EXISTS` 建立，少數欄位用臨機的 `ALTER TABLE`
 * 補上（`auth.ts` 的 `language`、`agent-engine.ts` 的 run 欄位、
 * `rag/store.ts` 的 `kb_chunks` 重建）。那套做法在封測規模下可以運作，
 * 把它換掉的風險遠大於收益，所以留著。
 *
 * 這裡補的是那套做法唯一缺的東西：**一個檔案是哪個版本寫的**。
 *
 * 缺了它最具體的後果是降版。同一顆資料庫被新版寫過之後，再用舊版開起來，
 * 舊版的 `CREATE TABLE IF NOT EXISTS` 看到表已存在就什麼都不做，然後
 * 開始對一個它不認得的結構讀寫 —— 不會報錯，只會寫出壞資料，而且是在
 * 同學的帳號與對話上。封測期間很可能同時存在「正在跑的版本」和
 * 「手邊的舊版」，這不是假想的情況。
 *
 * 所以規則只有一條，而且是不對稱的：
 *   檔案版本 >  程式版本 → 拒絕啟動。降版無法安全進行。
 *   檔案版本 <= 程式版本 → 照常啟動，啟動完成後蓋上目前版本。
 *
 * 升版不擋，是因為既有的 `CREATE TABLE IF NOT EXISTS` 與臨機 ALTER
 * 本來就會把舊檔案補成新結構 —— 這條路已經在實際的舊資料庫上走過。
 * user_version = 0 同時代表「全新的檔案」和「這個記錄存在之前的檔案」，
 * 兩者都走同一條路，不需要分辨。
 */
import type { DatabaseSync } from "node:sqlite";

/**
 * 目前的結構版本。
 *
 * 1 = 2026-12-28 封測的 13 張表。往後**只有在舊版讀新檔案會壞掉時**
 * 才加一：新增一張表、或新增一個有預設值的欄位，舊版都還讀得動，
 * 不需要動這個數字。改欄位型別、改語意、刪欄位才需要。
 */
export const SCHEMA_VERSION = 1;

function readUserVersion(database: DatabaseSync): number {
  const row = database.prepare("PRAGMA user_version").get() as
    | { user_version?: number }
    | undefined;
  return row?.user_version ?? 0;
}

export class SchemaTooNewError extends Error {
  constructor(
    readonly fileVersion: number,
    readonly codeVersion: number,
  ) {
    super(
      `這顆資料庫是結構版本 ${fileVersion} 寫的，但目前的程式只認得 ${codeVersion}。\n` +
        "用舊版開新檔案會寫出壞資料，所以直接停住。\n" +
        "請改用對應版本的程式，或從備份還原一份舊版的資料庫。",
    );
    this.name = "SchemaTooNewError";
  }
}

/**
 * 連線後、任何模組建表之前呼叫。只讀不寫。
 *
 * 擋在這裡而不是啟動流程後段，是因為後段已經有模組寫過東西了 ——
 * 要拒絕一顆太新的資料庫，就得在碰它之前拒絕。
 */
export function assertSchemaNotTooNew(database: DatabaseSync): void {
  const fileVersion = readUserVersion(database);
  if (fileVersion > SCHEMA_VERSION) {
    throw new SchemaTooNewError(fileVersion, SCHEMA_VERSION);
  }
}

/**
 * 所有建表與臨機遷移都跑完之後呼叫，蓋上目前版本。
 *
 * 回傳蓋章前的版本，給啟動日誌用 —— 「這顆檔案本來是 0」是升級演練
 * 唯一看得到的證據。
 *
 * PRAGMA 不吃參數綁定，所以用字串組；SCHEMA_VERSION 是本檔的常數，
 * 不是外部輸入。
 */
export function stampSchemaVersion(database: DatabaseSync): number {
  const before = readUserVersion(database);
  if (before !== SCHEMA_VERSION) {
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  return before;
}

/** 這顆資料庫實際有哪些表。備份還原演練用來確認東西都回來了。 */
export function listTables(database: DatabaseSync): string[] {
  const rows = database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}
