# CampusFlow Agent

元智大學電機工程學系乙組的校園行政查詢助理。回答畢業條件、選課規定、應洽窗口，
並可在學生主動上傳並確認後，用他自己的修課摘要回答個人化的學分問題，
以及排出可比較、可修改的下學期課表（Plan A／B／C）。

目前狀態：**封閉試用準備中**（原為 napai 競賽專案）。待辦見本機的 `封測待辦清單.md`
（設計文件不進版控，見文末）。

> **這不是校方正式系統。** 沒有連接 Portal、選課系統或任何校務 API。
> `knowledge/` 是依官方公開資料做的**非官方整理**，可能過時。
> 個人化結果是規劃參考，不是正式畢業資格審查。

---

## ⚠️ 先讀這段：Node 版本

**系統的 Node 不能用。** 這個專案需要 Node 24，而且自帶一份在 `.tools/`：

| 需求 | 為什麼 |
| --- | --- |
| `node:sqlite` | 後端的資料庫層直接用內建模組，Node 20 沒有這個模組 |
| Vite 7 | 要求 `^20.19.0 \|\| >=22.12.0`，Node 20.11 缺 `crypto.hash` |

**每開一個新終端，第一件事都是這個**（PowerShell）：

```powershell
cd <repo 根目錄>
$env:PATH = "$PWD\.tools\node-v24.21.0-win-x64;$env:PATH"
node -v    # 必須是 v24.21.0
```

忘記這一步的典型症狀：

```
Error [ERR_UNKNOWN_BUILTIN_MODULE]: No such built-in module: node:sqlite
TypeError: crypto.hash is not a function
```

兩個都不是程式壞了，是 PATH 上的 Node 太舊。

pnpm 也在 `.tools/` 底下，一律這樣呼叫：

```powershell
node .tools\pnpm\bin\pnpm.cjs <指令>
```

---

## 安裝

```powershell
$env:PATH = "$PWD\.tools\node-v24.21.0-win-x64;$env:PATH"
node .tools\pnpm\bin\pnpm.cjs install
```

必須用 pnpm —— `scripts/preinstall.mjs` 會擋掉 npm 與 yarn，並刪掉它們的 lockfile。
`pnpm-workspace.yaml` 設了 `minimumReleaseAge: 1440`（套件必須發布滿一天才能安裝，
供應鏈防護）。**不要關掉這個設定。**

## 設定環境變數

```powershell
Copy-Item .env.example .env
```

範本預設用 Ollama 的 `qwen3:8b` 對話及 `bge-m3` 向量，可透過 SSH 連線到 AI-Stack H200，兩者都使用 Ollama 時可以留空付費 API 金鑰。既有環境請直接修改 `.env` 中的 provider 設定。 [AI-Stack 設定與切換步驟](AIStackStep.md#讓-campusflow-使用-h200)

使用 OpenAI 或 Gemini 時，將對應 provider 改成 `openai` 或 `gemini` 並填入該服務的金鑰。`.env` 已被 Git 忽略。

這兩個 provider 設定只是**預設值**：同學可以在網頁上自己改用別家，見[同學可以自己選模型](#同學可以自己選模型)。

幾個值得注意的：

| 變數 | 說明 |
| --- | --- |
| `FREE_TEXT_MODE` | `live` = 自由輸入走真實 LLM；`disabled` = 完全離線 |
| `AGENT_MODE` | 情境按鈕用的。`mock` = 固定測試資料，不花 API 額度 |
| `PAID_RUNS_PER_DAY` | 每人 24 小時內可用付費模型（OpenAI／Gemini）幾次，預設 20，`0` = 不限。對話與課表指令共用同一個額度；自架模型不計入。同學可以自己選模型，但帳是你在付 |
| `RAG_MIN_SCORE` | 語意候選門檻，另以關鍵字檢索與重排確認依據。可用 `RAG_MIN_SCORE_OPENAI`、`RAG_MIN_SCORE_GEMINI`、`RAG_MIN_SCORE_OLLAMA` 分別設定；見 `封測待辦清單.md` §5 |
| `RERANK_CANDIDATES` | 混合檢索後交給模型審核的候選數量，預設 40 |
| `SEED_DEMO_USERS` | 共用或正式環境必須維持 `false` |
| `ALLOW_SELF_REGISTER` | 預設 `false`，也就是邀請制：`POST /api/auth/register` 回 403，帳號用下面的 CLI 配發。改成 `true` 之前先想清楚，網址交出去就收不回來 |
| `AUTH_RATE_LIMIT_PER_10MIN` | 登入與註冊每個 IP 每 10 分鐘幾次，預設 20，`0` = 關閉。失敗的嘗試也計數 |
| `MODEL_RATE_LIMIT_PER_MINUTE` | 會呼叫模型或解析 PDF 的端點每位使用者每分鐘幾次，預設 12，`0` = 關閉。擋尖峰；每日花費另看 `PAID_RUNS_PER_DAY` |
| `ALERT_WEBHOOK_URL` | 5 分鐘內 5 次 5xx 就推一則訊息（冷卻 15 分鐘）。留空只寫日誌。送出的只有計數與狀態碼。**封測請務必設定** —— 沒有人會一直盯著日誌；`NODE_ENV=production` 而這欄是空的時候，啟動會留下一行警示。Discord 或 Slack 的 incoming webhook 都可以，網址本身就是憑證 |
| `CAMPUSFLOW_DB_PATH` | 留空用 `.data/campus-agent.sqlite`。上線必須指向持久化磁碟 |

## 配發封測帳號

封測是邀請制。不讓同學自助註冊的理由是他們很可能輸入自己的常用密碼，
而這是一個學生自製的原型系統。改由 CLI 產生隨機密碼就沒有這個問題。

在 `.data/pilot-roster.txt` 寫下代號，一行一個（空行與 `#` 開頭的行會略過）：

```
ee-b01
ee-b02
```

```powershell
cd artifacts\api-server
node ..\..\.tools\node-v24.21.0-win-x64\node.exe `
  ..\..\node_modules\.pnpm\tsx@4.23.13\node_modules\tsx\dist\cli.mjs `
  src\scripts\pilot-users.ts
```

密碼會**附加**到 `.data/pilot-accounts.csv`（不覆寫 —— 資料庫存的是 scrypt
雜湊，密碼只存在這個檔案裡）。這支可以重複執行，已存在的代號會跳過。
名冊格式有錯時整批不做，不會配發到一半。

`displayName` 也用代號，不要放真名；帳號與同學的對應只留本機。
配發時一人一組個別私訊，不要貼在群組。

## SQLite 資料表

API 使用 [node:sqlite 連線](artifacts/api-server/src/lib/sqlite.ts)。目前有 13 張應用資料表，建表及既有資料庫的升級邏輯位於各模組。

| 用途 | 資料表 | 定義位置 |
| --- | --- | --- |
| 帳號與登入 | `users`、`sessions` | [auth.ts](artifacts/api-server/src/lib/auth.ts) |
| 對話與執行紀錄 | `conversations`、`agent_runs` | [conversations.ts](artifacts/api-server/src/lib/conversations.ts)、[agent-engine.ts](artifacts/api-server/src/lib/agent-engine.ts) |
| 工作區與規劃偏好 | `agent_workspaces`、`planning_preferences` | [工作區 repository.ts](artifacts/api-server/src/lib/agent-workspace/repository.ts)、[preferences.ts](artifacts/api-server/src/lib/course-planner/preferences.ts) |
| 開課資料 | `course_offerings`、`course_meetings`、`course_catalog_imports` | [課程 repository.ts](artifacts/api-server/src/lib/course-catalog/repository.ts) |
| 先修規則 | `prerequisite_rules`、`prerequisite_rule_imports` | [prerequisites.ts](artifacts/api-server/src/lib/course-planner/prerequisites.ts) |
| 模型用量 | `paid_model_calls` | [paid-usage.ts](artifacts/api-server/src/lib/llm/paid-usage.ts) |
| RAG 索引 | `kb_chunks` | [store.ts](artifacts/api-server/src/lib/rag/store.ts) |

現有升級包括補上 `users.language`、`agent_runs` 的歸屬與模型欄位，以及將 `kb_chunks` 舊主鍵轉為複合主鍵。這些升級由各模組初始化時執行。

### 結構版本與降版保護

[schema-version.ts](artifacts/api-server/src/lib/schema-version.ts) 把「這顆檔案是哪個版本寫的」記在 `PRAGMA user_version`，目前是 `1`。它不是遷移框架 —— 上面那些各模組自己的建表與 `ALTER TABLE` 都保持原樣，這裡只補那套做法唯一缺的東西。

規則是不對稱的：

- 檔案版本 **大於** 程式版本 → **拒絕啟動**。這是真正會出事的方向：同一顆資料庫被新版寫過之後再用舊版開，舊版的 `CREATE TABLE IF NOT EXISTS` 看到表已存在就什麼都不做，然後對一個它不認得的結構讀寫，不報錯、只寫出壞資料。檢查擺在 `sqlite.ts` 連線的當下，在任何模組建表之前。
- 檔案版本 **小於或等於** → 照常啟動，各模組的升級邏輯照跑，啟動完成後蓋上目前版本並留下一行 `Upgraded the database schema version record` 的警示日誌。

`user_version = 0` 同時代表「全新的檔案」和「這個記錄出現之前的檔案」，兩者走同一條路。

### 備份、升級與還原

資料庫是單一檔案，備份就是複製它。**先停掉伺服器**再複製 —— 執行中的連線可能有還沒寫回的頁面。

```bash
# 備份
cp .data/campus-agent.sqlite .data/campus-agent.$(date +%Y%m%d).sqlite

# 還原
cp .data/campus-agent.20261228.sqlite .data/campus-agent.sqlite
```

2026-12-28 用開發資料庫的副本演練過一輪（14 個帳號、71 則對話、306 筆執行紀錄、747 段索引）：

| 步驟 | 結果 |
| --- | --- |
| 舊檔案（`user_version = 0`）啟動 | 成功，記錄升為 `1`，13 張表都在 |
| 帳號、對話、索引 | 14 / 71 / 747 段（`openai/text-embedding-3-small`）全數保留，`users.language` 欄位已補上 |
| 執行紀錄 | 306 → 298。少的 8 筆是對話功能之前留下、沒有 `user_id` 的孤兒 run，由啟動時的 `deleteOrphanRuns()` 清掉，這是預期行為 |
| 把副本標成 `user_version = 2` 再啟動 | 離開碼 1，訊息指出要改用對應版本的程式或從備份還原 |
| 用備份覆蓋後啟動 | 成功，14 / 71 / 747 全數回來 |

上傳後的修課摘要和課表草稿存在行程記憶體。帳號、對話與 Agent 執行紀錄會持久化，備份 SQLite 時也會包含這些紀錄。 [修課摘要](artifacts/api-server/src/lib/student-records/session-store.ts)、[課表草稿](artifacts/api-server/src/lib/course-planner/store.ts)

## 建立知識庫索引

**每一家模型要各建一份索引。** 三家的向量維度不同（bge-m3 1024、
text-embedding-3-small 1536、gemini-embedding-001 3072），互不相容；拿 A 的向量
去查 B 的索引只會得到看起來正常、實際上毫無意義的相似度。

三份索引可以並存，互不干擾：重建其中一份不會動到另外兩份。同學在網頁上也
只選得到「已經有索引」的那幾家。選用 Ollama 時，向量由自己的 Ollama 服務計算。

```powershell
cd artifacts\api-server
node .\build.mjs

node --enable-source-maps .\dist\ingest.mjs            # 用 EMBEDDING_PROVIDER 的設定
node --enable-source-maps .\dist\ingest.mjs ollama     # 指定某一家
node --enable-source-maps .\dist\ingest.mjs openai
node --enable-source-maps .\dist\ingest.mjs gemini
```

跑完會列出資料庫裡目前有哪幾份索引。後端啟動時也會列一次（`knowledgeIndexes`），
預設那一家沒有索引時會多一行警告。

> **目前只有 OpenAI 的索引建好了**（747 段 / `text-embedding-3-small`）。
> `.env.example` 的 `LLM_PROVIDER` 與 `EMBEDDING_PROVIDER` 因此預設 `openai` ——
> 設成 ollama 卻沒有對應索引的話，第一次查詢就會撞到錯誤而不是拿到答案。
> bge-m3 與 Gemini 的索引尚未建立，門檻（`RAG_MIN_SCORE`）也還沒各自校準。
>
> 程式裡的預設值仍是 `ollama`，**這是刻意的**：完全沒設定時倒向自架模型，
> 最糟是查不到；倒向付費模型則可能在沒有人打算花錢的情況下開始花錢。
> 理由寫在 [config.ts](artifacts/api-server/src/lib/config.ts) 那兩行上面。

匯入結構化課程目錄（不呼叫模型，不花額度）：

```powershell
node --enable-source-maps .\dist\ingest-courses.mjs 115-2
```

---

## 起服務

開兩個終端，**各自都要先設 PATH**。

> **封測部署不是這樣起的。** 下面兩個終端是開發用的；封測是單一 Node 行程
> 同時供前端與 API（同源，不必設 CORS），TLS 交給 Cloudflare Tunnel 或 Caddy：
>
> ```powershell
> node .tools\pnpm\bin\pnpm.cjs --filter @workspace/campus-agent run build
> cd artifacts\api-server; node .\build.mjs
> $env:NODE_ENV = "production"; node --enable-source-maps .\dist\index.mjs
> ```
>
> API 行程偵測到 `artifacts/campus-agent/dist/public` 存在就會一併供應它，
> 並處理 SPA 深連結；`/api` 底下的漏網路徑仍然回 JSON 404。
> `NODE_ENV=production` 會讓 session cookie 帶上 `Secure`。

### 終端 A — 後端（port 5000）

```powershell
cd artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\index.mjs
```

### 終端 B — 前端（port 5173）

```powershell
node .tools\pnpm\bin\pnpm.cjs --filter @workspace/campus-agent run dev
```

開 http://localhost:5173 。Vite 會把 `/api` proxy 到 `127.0.0.1:5000`，所以是同源請求，
session cookie 才會正常帶上。

選課規劃頁在 `/workspace/:id`。三個入口：標題列的「排課表」、
「我的修課資料」確認後出現的「開始規劃選課」，以及在對話裡直接說
「幫我排下學期的課表」—— 那條路線由程式回答，不花 API 額度。

**不要用 `pnpm --filter @workspace/api-server run dev`。** 那個 script 內部鏈了 `pnpm`，
而 pnpm 不在 script 的 PATH 上，會失敗。所以後端固定分兩步手動跑。
同樣的理由，`ingest` / `eval-rag` / `ingest-courses` 這些 script 也都要手動分兩步。

### 起不來時先檢查

舊的 dev server 沒關是最常見的原因 —— 你會連到舊版程式，然後以為改動沒生效：

```powershell
Get-NetTCPConnection -LocalPort 5000,5173 -State Listen |
  ForEach-Object { "$($_.LocalPort) → PID $($_.OwningProcess)" }
```

---

## 開發時的錯誤顯示

- 編譯與 HMR 錯誤：Vite 內建的 overlay。
- React render 階段的錯誤：`components/error-boundary.tsx` 會顯示可重試的畫面。
- 其他 runtime 錯誤（事件處理函式、`await` 失敗、沒有 catch 的 Promise）：
  `src/lib/dev-error-reporter.ts` 會在畫面右下角列出訊息與堆疊。
  它只在 `import.meta.env.DEV` 執行，production bundle 不含這段程式。

這一層原本是 `@replit/vite-plugin-runtime-error-modal`，2026-12-10 與 Replit
脫鉤時改成專案自己的實作（約 30 行、零相依）。

## 測試

```powershell
node .tools\pnpm\bin\pnpm.cjs --filter @workspace/api-server run test
```

後端測試會自動載入 `src/**/*.test.ts`，包含 HTTP 測試與用 115-2 開課目錄跑的規劃器回歸測試。
會走模型流程的測試應模擬供應商回應，因為 `test-env.ts` 不會停用 `.env` 裡設定的模型。
測試會把 `CAMPUSFLOW_DB_PATH` 覆寫為 `:memory:`、`LOG_LEVEL` 覆寫為 `silent`
（`src/lib/test-env.ts`，必須是測試檔的第一個 import），所以不會污染開發資料庫，
HTTP 測試的請求日誌也不會蓋掉測試結果。

### 前端回歸測試

```powershell
node tests\browser\run.mjs
```

一條指令跑完 10 項瀏覽器檢查：註冊、對話切換與草稿保留、虛構 PDF 的解析與確認、排課、手機寬度、回答語言跨登入保留，以及 `ANSWERED` / `UNGROUNDED` / `UNVERIFIED` 三顆徽章。

它自己建一顆暫存資料庫、起一個 API 行程（由它同網域供應前端，跟正式上線同一條路徑）、跑完再拆掉，**不碰 `.data/campus-agent.sqlite`**，也不呼叫模型。需要 Python 的 `playwright` 套件；細節與可調的環境變數見 [tests/browser/README.md](tests/browser/README.md)。

全部套件的 typecheck：

```powershell
node .tools\pnpm\bin\pnpm.cjs run typecheck
```

RAG 檢索品質評估會使用目前設定的向量模型，啟用重排時也會使用目前的聊天模型。

```powershell
cd artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\evaluate.mjs
```

---

## 目錄結構

```
artifacts/
  api-server/        Express + node:sqlite 後端
  campus-agent/      React + Vite 前端
  mockup-sandbox/    介面草稿
lib/
  api-spec/          openapi.yaml —— API 的唯一來源
  api-zod/           由 openapi 產生的 zod schema
  api-client-react/  由 openapi 產生的 React Query hooks
knowledge/           RAG 的來源文件（官方公開資料的非官方整理）
course-catalog/      結構化開課資料（由爬蟲產生，公開資料）
fixtures/            demo 用的虛構知識檔
scripts/             課程匯入爬蟲等一次性工具
```

API 改動的流程是 **先改 `lib/api-spec/openapi.yaml`，再用 orval 重新產生 client**，
不要手改 `generated/` 底下的檔案。

後端的重要模組：

| 路徑 | 負責 |
| --- | --- |
| `lib/rag/retrieve.ts` | 檢索 + 門檻判定 |
| `lib/rag/grounded-answer.ts` | 事實草稿與語氣編排分層，含引用與數字驗證 |
| `lib/rag/ungrounded.ts` | 無依據回答的兩種標示 |
| `lib/course-planner/validate.ts` | `validateCoursePlan()`：方案的單一出口，自動產生與手動修改都走它 |
| `lib/agent-engine-live.ts` | 路線分派（ACTION / CAMPUS_RULE / GENERAL / SMALLTALK） |
| `lib/student-records/` | PDF 解析、學分計算、個人檢索 |
| `lib/agent-workspace/` | 私人資料的工作區與期限 |
| `lib/course-catalog/` | 結構化開課目錄、時間代碼與衝堂判斷 |
| `lib/course-planner/` | 確定性選課規劃器、方案驗證、受控 Agent 工具 |
| `lib/course-planner/conversation.ts` | 排課請求的對話路線（回答由程式產生，不呼叫模型） |

---

## 同學可以自己選模型

對話框上方有一排「回答用的模型」：**校內自架（Ollama）**、**OpenAI**、
**Google Gemini**。選擇只影響之後的提問，存在瀏覽器的 localStorage。

一則請求只認一家：意圖分類、重排、事實草稿、潤稿與向量檢索全部用同一家，
不會出現「一半由 A 回答、一半由 B 回答」。回答會記下實際用了哪一家
（`AgentRun.modelProvider`，工作區的過程記錄也看得到）。

能選的條件有兩個，缺一個就顯示為不可選並寫出原因：

1. 連線設定齊備 —— 付費供應商要有金鑰，自架要有合法的服務網址
2. **這一家的向量索引已經建好**

有三件事是刻意這樣設計的：

- **選了不能用的模型回 409，不會悄悄換成預設。** 同學選了 A 卻由 B 回答，
  是他完全看不出來的錯 —— 他會以為自己在比較兩個模型，其實兩次都是同一個。
- **每一家都寫明資料會送到哪裡。** 選雲端模型等於把自己的問題與修課摘要送到
  校外公司的伺服器，那是他該知道、也該由他自己決定的事。
- **付費模型有每人每日上限**（`PAID_RUNS_PER_DAY`，預設 20，滾動 24 小時），
  超過回 429。自架模型不計入，所以額度用完不會讓整個服務停擺。

`GET /api/models` 回報目前每一家的可用狀態、不可用的理由、資料流向說明，
以及這個人剩下幾次付費額度。

---

## 用一句話改課表

選課規劃頁的週課表下面有一個指令框：「把星期五的課移掉」、「加一門電力電子」、
「鎖定電磁學」。改完直接套用到草稿，並列出改了哪幾門，附一顆復原。

拆成兩步是刻意的：

1. `POST /agent-workspaces/{id}/plans/{planId}/interpret-edit` **只解讀，不寫入**，
   回傳一份 selection。
2. 前端把那份 selection 交給既有的 `/modify`。

所以打字改課表和在週課表上用手點，經過的是**同一條寫入路徑** —— 同一道
`expectedVersion` 檢查、同一次衝堂／先修／學分上限重新驗證、同一條「課名與
學分一律由伺服器從目錄重取」。多開一條寫入路徑就是多一個會漏掉檢查的地方。

模型在這裡的權限被切得很窄，四件事寫在程式裡而不是 prompt 裡：

- **模型只看得到臨時代號**（`P1`＝課表裡第一門、`C3`＝可加入的第三門）。
  真正的 `offeringId` 不進 prompt，所以它沒機會編一個很像的出來；回傳的代號
  對不上就算沒聽懂，不會挑最接近的那一門。
- **鎖定的課不會被指令移除**，會回一句說明要先解鎖。
- **指令不能把課表清空。**
- **學生讀到的每一句話都由程式從實際套用的差異產生**，模型寫的解釋不取用。
  理由跟 `conversation.ts` 一樣：那是系統自己的狀態，模型不可能比程式更清楚，
  讓它改寫只會生出「我已經幫你換成 X」這種沒發生過的事。

一則指令固定一次模型呼叫，計入 `PAID_RUNS_PER_DAY`。模型連不上時回 502，
並告訴學生還有「直接點週課表」這條不經過模型的路 —— 那條路永遠可用。

---

## 絕對不進版控的東西

`.gitignore` 已經擋住，但這幾項值得知道為什麼：

- **`.env`** —— 真實 API 金鑰。
- **`ExportedReport.pdf`、`*成績*.pdf`、`*transcript*.pdf`** —— 真實的畢業資格審查報表，
  含姓名與學號。測試樣本一律虛構或去識別化。
- **`.data/`** —— SQLite 資料庫，含帳號、對話紀錄與向量索引。
- **`.tools/`** —— 自帶的 Node 與 pnpm（體積大，各平台自行取得）。
- **`.replit-artifact/`** —— Replit 平台的部署設定。專案已不在 Replit 上跑，
  檔案留在本機（裡面的 `id` 是平台配發的，拿掉補不回來）。

私人修課資料的處理原則：原始 PDF 只在記憶體解析；確認後的摘要也只在記憶體，
綁定登入 session，兩小時後過期；回答時只依問題取出相關片段送給 LLM。
姓名、學號與數值成績不會進入提示詞。

**課表方案與規劃偏好也只在記憶體**，跟著工作區一起清除。一份課表會明確列出
學生還缺哪些必修，所以它和摘要一樣敏感 —— 代價是目前不支援多台 API 部署
（理由見 `11_18Agent.md` §21.1 第 2 項）。

---

## 設計文件

下面四份**只留在本機，不進版控**（2026-12-10 起）。它們是規格、驗收條件與待辦，
不是建置或執行需要的東西，clone 這個 repo 不會拿到檔案本身 —— 需要的話向維護者索取。

程式註解仍然大量引用它們的節號（例如「見 11_18Agent.md §21.1」），所以檔名與節號
維持原樣。

| 文件 | 內容 |
| --- | --- |
| `11_18Agent.md` | 個人化選課規劃的規格與實作紀錄（§19～§21 是已完成的部分） |
| `封測待辦清單.md` | 封閉試用前的阻擋項與施作順序 |
| `同學試用上線規劃.md` | 驗收條件（「做到什麼算過」） |
| `個人化選課.md` | 私人資料處理的原則與分層 |
