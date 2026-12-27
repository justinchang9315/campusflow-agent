/**
 * 全程式共用同一個 SQLite 連線。
 * 同一個 process 開兩次同一個檔案會互相鎖，所以集中在這裡。
 *
 * 路徑由 CAMPUSFLOW_DB_PATH 決定（見 config.ts）。預設是 repo 下的
 * `.data/campus-agent.sqlite`；測試傳 `:memory:`，上線傳持久化磁碟的路徑。
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config";
import { fromRepoRoot } from "./paths";
import { assertSchemaNotTooNew } from "./schema-version";

const databasePath =
  config.databasePath || fromRepoRoot(".data/campus-agent.sqlite");

/** `:memory:` 沒有目錄，不能也不需要 mkdir。 */
export const databaseIsInMemory = databasePath === ":memory:";

if (!databaseIsInMemory) {
  mkdirSync(dirname(databasePath), { recursive: true });
}

export const database = new DatabaseSync(databasePath);

/**
 * 降版檢查要在這裡，不能在啟動流程後段。
 *
 * 各模組是在自己被 import 的當下就建表的，而它們都 import 這個檔案 ——
 * 所以這一行是「任何人碰到這顆資料庫之前」的最後一刻。擺到 index.ts
 * 的話，等檢查跑到時 users、sessions、agent_runs 都已經被動過了。
 */
assertSchemaNotTooNew(database);
