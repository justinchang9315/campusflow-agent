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

const databasePath =
  config.databasePath || fromRepoRoot(".data/campus-agent.sqlite");

/** `:memory:` 沒有目錄，不能也不需要 mkdir。 */
export const databaseIsInMemory = databasePath === ":memory:";

if (!databaseIsInMemory) {
  mkdirSync(dirname(databasePath), { recursive: true });
}

export const database = new DatabaseSync(databasePath);
