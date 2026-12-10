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

然後填入 `OPENAI_API_KEY`（或 `GEMINI_API_KEY`）。`.env` 已被忽略，不會進版控。

幾個值得注意的：

| 變數 | 說明 |
| --- | --- |
| `FREE_TEXT_MODE` | `live` = 自由輸入走真實 LLM；`disabled` = 完全離線 |
| `AGENT_MODE` | 情境按鈕用的。`mock` = 固定測試資料，不花 API 額度 |
| `RAG_MIN_SCORE` | 決定回答標示為「有依據」還是「未經 RAG 確認」。**目前沒有 eval 證據**，見 `封測待辦清單.md` §5.1 |
| `SEED_DEMO_USERS` | 共用或正式環境必須維持 `false` |
| — | **註冊的帳號／密碼格式限制目前為了測試而放寬**，開放給同學前要還原，見 `封測待辦清單.md` §1 |
| `CAMPUSFLOW_DB_PATH` | 留空用 `.data/campus-agent.sqlite`。上線必須指向持久化磁碟 |

## 建立知識庫索引

第一次跑之前必須做，否則查詢會直接報「知識庫是空的」。這一步會呼叫 embedding API，
**會花額度**：

```powershell
cd artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\ingest.mjs
```

匯入結構化課程目錄（不呼叫模型，不花額度）：

```powershell
node --enable-source-maps .\dist\ingest-courses.mjs 115-2
```

---

## 起服務

開兩個終端，**各自都要先設 PATH**。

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

## 測試

```powershell
node .tools\pnpm\bin\pnpm.cjs --filter @workspace/api-server run test
```

334 項測試，不呼叫任何 API（含 27 項 HTTP 層測試，用 `app.listen(0)` 取隨機埠，
以及 11 項用 repo 裡真實 115-2 開課目錄跑的規劃器回歸測試）。
測試會把 `CAMPUSFLOW_DB_PATH` 覆寫為 `:memory:`、`LOG_LEVEL` 覆寫為 `silent`
（`src/lib/test-env.ts`，必須是測試檔的第一個 import），所以不會污染開發資料庫，
HTTP 測試的請求日誌也不會蓋掉測試結果。

全部套件的 typecheck：

```powershell
node .tools\pnpm\bin\pnpm.cjs run typecheck
```

RAG 檢索品質評估（**會花 API 額度**，23 案）：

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

## 絕對不進版控的東西

`.gitignore` 已經擋住，但這幾項值得知道為什麼：

- **`.env`** —— 真實 API 金鑰。
- **`ExportedReport.pdf`、`*成績*.pdf`、`*transcript*.pdf`** —— 真實的畢業資格審查報表，
  含姓名與學號。測試樣本一律虛構或去識別化。
- **`.data/`** —— SQLite 資料庫，含帳號、對話紀錄與向量索引。
- **`.tools/`** —— 自帶的 Node 與 pnpm（體積大，各平台自行取得）。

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
