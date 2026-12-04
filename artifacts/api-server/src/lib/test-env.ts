/**
 * 測試用的環境設定。**必須是測試檔的第一個 import。**
 *
 * ESM 的模組求值順序就是 import 宣告的順序，所以把這個檔放在第一行，
 * 它就會在 config.ts 讀取 process.env 之前執行完。
 *
 * 存在的理由：Workspace 進了 SQLite 之後，單元測試若用預設路徑就會寫進
 * 開發用的 .data/campus-agent.sqlite —— 測試資料與自己的對話紀錄混在一起，
 * 而且測試之間會互相汙染。`:memory:` 讓每個測試行程有自己乾淨的資料庫。
 */
process.env["CAMPUSFLOW_DB_PATH"] ??= ":memory:";
