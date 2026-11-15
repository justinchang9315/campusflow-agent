/**
 * 全程式共用同一個 SQLite 連線。
 * 同一個 process 開兩次同一個檔案會互相鎖，所以集中在這裡。
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fromRepoRoot } from "./paths";

const databasePath = fromRepoRoot(".data/campus-agent.sqlite");
mkdirSync(dirname(databasePath), { recursive: true });

export const database = new DatabaseSync(databasePath);
