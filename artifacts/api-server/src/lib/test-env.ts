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

/**
 * 測試輸出不要被 HTTP 請求日誌蓋掉。
 *
 * HTTP 層測試會把整個 app 掛起來，pino-http 於是把每一個請求都印出來，
 * 一次跑完的輸出裡測試結果會被淹沒。日誌本身仍然在運作（錯誤處理器
 * 依賴它），只是提高門檻。
 */
process.env["LOG_LEVEL"] ??= "silent";

/**
 * 速率限制在測試裡預設調高。
 *
 * HTTP 測試會在幾毫秒內對同一個帳號連送十幾次請求，那正是防護要擋的
 * 形狀，但那不是測試想驗的事。限制本身的邏輯由
 * `middlewares/rate-limit.test.ts` 逐條驗；套在真實端點上的行為由
 * `routes/rate-limit.http.test.ts` 自己把上限調低來驗。
 */
process.env["AUTH_RATE_LIMIT_PER_10MIN"] ??= "100000";
process.env["MODEL_RATE_LIMIT_PER_MINUTE"] ??= "100000";
