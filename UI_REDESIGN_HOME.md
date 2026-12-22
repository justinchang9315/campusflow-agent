# CampusFlow・元氣｜首頁 UI/UX 改版執行規格

> 給 Codex / coding agent 的執行指令。依照 `UI_REFERENCE.webp` 實作登入後首頁。只改視覺與排版，不新增、刪除或改變任何業務功能。若與舊版 UI_REDESIGN.md 衝突，以本次首頁範圍為準。

## 1. 任務與工作範圍

- 直接在現有 repository 的 `ui-redesign` 分支工作（先確認目前分支；若不是，停止並告知使用者，不自行切換或合併）。不要重新 clone、fork、reset、stash、commit、push。
- 先執行 `git status --short`、`git branch --show-current`、`git diff`，保留既有修改；若目標檔案有未提交修改，先確認是否會衝突。
- 讀取現有 `artifacts/campus-agent/src/pages/conversations.tsx`、`src/App.tsx`、`src/index.css` 及下列元件，確認最新版本與本規格一致；若不一致，以現有功能為準，先報告差異，不擅自覆蓋。
- 本次只改 `/`（登入後 Conversations 首頁）。不要把側欄套用到 Chat 或 Workspace；原始碼特別說明聊天頁已有工作區面板，避免三欄擁擠。
- 允許修改 `artifacts/campus-agent/src/pages/conversations.tsx` 的 JSX、展示用 import、樣式與必要的純 UI 狀態；新增同目錄 `conversations.css` 並由該頁 import；允許新增 `artifacts/campus-agent/public/campus-hero.webp`。其他檔案預設不動。
- 不修改 App.tsx、index.css 的全域 token、共享元件、hooks、API client、後端、資料庫、登入驗證、RAG、LLM、選課演算法、PDF 解析、環境變數、package.json、lockfile、Vite 設定。不要安裝新套件。

## 2. 既有功能契約（必須逐項保留）

已檢查上傳 ZIP 中的 `conversations.tsx`。保留以下 hooks、事件處理與資料來源，禁止重寫其業務邏輯：

| 現有功能 | 原始實作 | 新版位置 |
|---|---|---|
| 使用者資訊 | `useGetCurrentUser()`、`user.displayName`、`user.username` | 側欄底部、歡迎標題 |
| 開啟新對話 | `startNew` / `useCreateConversation` | 側欄及主卡片，沿用同一 handler 與 pending disabled |
| 歷史對話 | `useListConversations` | 側欄與主區列表，使用同一份 query 結果 |
| 接續對話 | `navigate(`/c/${conversation.id}`)` | 點擊既有紀錄 |
| 刪除對話 | `remove(id)` / `useDeleteConversation` | 主區每筆紀錄的獨立刪除按鈕 |
| 修課資料 | `StudentRecordsDialog` | 側欄與主卡片共用同一個 dialog 實例 |
| 使用說明 | `SystemGuideDialog` | 側欄底部 |
| 登出 | `signOut` / `useLogout` | 側欄底部，保留 pending disabled |
| 私人資料時限 | `WorkspaceTimer` | 主區頂部，保留原元件且只掛載一次 |
| 載入與空狀態 | `isLoading`、`Skeleton`、空清單分支 | 主區及側欄適當呈現 |

保留 `startNew`、`remove`、`signOut` 的 mutation 參數、成功/失敗 callback、query invalidation、toast、navigate、queryClient.clear 原樣。不得改成假資料、靜態按鈕或新增 API。保留刪除按鈕的 aria-label 與 disabled；不要把刪除按鈕放進另一個 button 內，也不要讓刪除觸發進入對話。

`StudentRecordsDialog` 已支援 `open`、`onOpenChange`、`trigger`。可在首頁新增純展示用 `recordsOpen` state，兩個入口均開啟同一實例，避免重複掛載及重複請求；保留主卡片原生 DialogTrigger，側欄使用同一 controlled state，關閉時確認焦點回到實際觸發入口（必要時在首頁做焦點管理）。不得修改 dialog 內部的三項同意、5 MB 限制、預覽確認、清除、規劃入口或資料保留機制。`SystemGuideDialog` 已支援自訂 trigger，直接沿用。`WorkspaceTimer` 在有有效工作區時顯示，不能因示意圖未畫出而隱藏；保留延長、完成清除、到期通知與警示 dialog。

## 3. 視覺目標

以 `UI_REFERENCE.webp` 為唯一版面參考，採 Modern SaaS + 校園科技風格，白色、淺藍、深藍、青綠，輕量波浪裝飾。示意圖不是可直接使用的整頁背景，不得將截圖當作 UI 或用絕對座標覆蓋假按鈕。

### 3.1 Desktop layout

- 左側白色 sidebar 約 240–260px，右側主區 flex:1、min-width:0，背景 #F2F6FC。主區 padding 24–32px，內容最大寬約 1280px；正常文件流，可垂直捲動。
- 側欄頂部品牌 `CampusFlow・元氣` / `校園學習助理`。保留 PRODUCT_NAME、MASCOT_NAME、現有 MascotAvatar（海豚品牌），可用首頁局部樣式調整藍色底與圓角，不修改共享 mascot.tsx。參考圖的學士帽不要求替換既有品牌。
- 側欄依序：首頁總覽（目前頁面 aria-current=page）、開啟新對話（藍色主按鈕）、上傳我的修課資料、分隔線、歷史對話清單。底部使用說明、登出、使用者姓名與學號。歷史區可獨立捲動，底部操作不被長清單擠出。
- 主區順序：麵包屑「首頁 / 學生工作台」、WorkspaceTimer（有資料才顯示）、非官方公告、歡迎區、快速開始、繼續先前的對話。

### 3.2 公告（不可刪減）

保留原始全文，不折疊、不省略、不弱化成難以閱讀的小字：

**封閉試用版 · 非校方正式系統**

這是學生自行開發的測試系統，未連接 Portal、選課系統或任何校務 API，回答屬於依公開資料整理的非官方內容，不能作為正式答覆。重要事項請向系辦或教務處確認。

淺黃色底 #FFFAEB、邊框 #F5DDA5、深棕文字 #854D0E、警示圖示；內距 14–18px，文字 13–14px，自然換行。

### 3.3 歡迎區與校園照片

- 標題 `你好，{user.displayName}！`，資料未就緒使用中性 fallback「你好！」；不要硬編碼趙同學或 s1234567，不要重複加「同學」。
- 副標題固定為 **今天想完成什麼？**。不要加入「讓元氣陪你一起規畫學習。」或任何類似標語。
- 標題 32–40px、700 weight；副標 20–24px、600 weight，深藍色。右側呈現元智大學遠東電信大樓照片，使用隨附 `campus-hero.webp`，複製至 public/；以 `import.meta.env.BASE_URL` 組合本地圖片路徑，兼容既有 Vite base。照片以 CSS mask/漸層柔化左緣，搭配淺藍與青綠波浪，不遮擋文字。裝飾圖 alt=""，pointer-events:none。若素材缺失先使用 CSS 波浪並回報，不下載不明素材、不用整張示意圖替代。
- 歡迎區約 180–230px 高，可隨內容調整；不需要新增輸入框、模型選擇或搜尋功能。

### 3.4 快速開始

兩張等寬卡片，gap 16–24px；白底、細邊框、圓角 14–18px、輕陰影，右下角淡色波浪。卡片內為圖示、標題、說明、按鈕。每張卡片只使用一個可操作 button（可讓整卡成為 button，內部 CTA 用 span），禁止巢狀 button。

| 左卡（藍色） | 右卡（青綠色） |
|---|---|
| 開啟新對話 | 上傳我的修課資料 |
| 選擇服務領域，或直接輸入自己的問題，開始探索。 | 自願上傳並確認校務系統 PDF，取得個人化學分分析與選課建議。 |
| 開始對話 → | 上傳修課資料 → |
| 原 startNew | 原 StudentRecordsDialog |

使用現有 Icons 或已安裝 lucide-react；不新增 icon 套件。主按鈕 #075CC7，次按鈕 #087F76，白字，最小高度 44px。hover、focus-visible、disabled 有清楚狀態；pending 時兩個新對話入口都 disabled。

### 3.5 歷史對話

- 主區標題「繼續先前的對話」。列表使用真實 `conversations.map`，保留 title、runCount、updatedAt、id，順序沿用原始資料，不自行篩選或截斷筆數。
- 每列白色卡片、對話圖示、標題、請求數、相對時間、右箭頭與獨立刪除按鈕。刪除在桌面 hover/focus 時明顯，觸控裝置常駐可見；不能只靠 hover 才能操作。
- 時間可用既有 date-fns 的 `zhTW` locale 進行顯示本地化，保留 `formatDistanceToNow` 與 addSuffix，不改時間資料。
- 保留原本 Skeleton 及「還沒有任何對話」狀態；空清單提示如何開啟新對話。側欄與主區不得建立額外查詢或獨立假清單。

## 4. 局部 Design tokens 與響應式

在 `.cf-home` 作用域設定 CSS 變數，不覆蓋 :root、body、全站 button 或共享 UI 元件。建議色彩：背景 #F2F6FC、卡片 #FFFFFF、標題 #10264D、次文字 #52647D、藍 #075CC7、綠 #087F76、邊框 #DCE5F0、藍淡底 #E5F0FF、綠淡底 #E2F7F1。字體沿用 Inter，中文 fallback `Noto Sans TC`, `Microsoft JhengHei`, sans-serif；不增加遠端字體請求。正文 14–16px，卡片標題 18–20px，區塊標題 20–22px，間距採 8px 倍數。保留既有 dark 模式可讀性（若啟用），只在首頁 scope 內設定深色替代值。

- >=1024px：固定寬側欄、雙卡並排。
- 768–1023px：側欄縮窄或改為上方導覽，卡片視可用寬度換行。
- <768px：側欄改為上方區塊或可收合的純 UI 導覽；所有既有入口仍可操作，卡片單欄、照片縮小或移至文字下方，不產生水平捲動。不要為手機建立另一套業務元件。
- 測試 1440、1280、1024、768、390px；鍵盤 Tab/Enter/Space、可見 focus、文字長度、長對話清單、200% zoom、prefers-reduced-motion。裝飾層不阻擋點擊。

## 5. 執行順序與驗收

1. 先讀檔與確認 git 狀態，列出預計修改檔案；若需要超出白名單，停止並詢問。
2. 保留所有 hooks 與 handler，重構首頁 JSX 排版，新增局部 CSS 及本地照片。
3. 執行既有檢查（從 repo 根目錄）：

```powershell
pnpm --filter @workspace/campus-agent run typecheck
pnpm --filter @workspace/campus-agent run build
git status --short
git diff --stat
git diff -- artifacts/campus-agent/src/pages/conversations.tsx
```

若環境採 README 的 `.tools` 版本，使用 `node .tools\pnpm\bin\pnpm.cjs` 替代 pnpm。不要為了讓檢查通過而修改其他程式或設定。若既有錯誤阻擋，記錄錯誤並停止擴大範圍。

4. 本機預覽：沿用既有兩個 PowerShell 啟動方式。

```powershell
# PowerShell 1：後端（僅啟動，不修改）
cd D:\CampusFlow_Project\campusflow-agent\artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\index.mjs
```

```powershell
# PowerShell 2：前端
cd D:\CampusFlow_Project\campusflow-agent
pnpm --filter @workspace/campus-agent run dev
```

開啟 http://localhost:5173/。使用測試帳號及測試資料驗證，不刪除使用者真實對話、不上傳真實個資、不呼叫付費模型來做 UI 測試。

### 功能回歸檢查清單

- [ ] 登入後首頁正常；未登入仍由原 AuthGate 導向登入。
- [ ] 姓名、學號、歷史資料均來自原 query；無硬編碼假資料。
- [ ] 兩個新對話入口皆沿用 startNew；成功進入原路由，失敗 toast 正常。
- [ ] 兩個上傳入口開啟同一原 dialog；同意、預覽、確認、取消、清除與規劃入口未改。
- [ ] 歷史對話點擊、刪除、載入、空狀態與 pending 正常。
- [ ] 使用說明、登出、WorkspaceTimer 的提醒與控制功能保留。
- [ ] 公告完整、手機與桌面可操作、鍵盤焦點清楚。
- [ ] Chat、Workspace、Login、後端、API、依賴與 lockfile 未被修改。
- [ ] Typecheck/build 結果及未能測試的項目如實回報。

## 6. 最終交付回報

實際完成首頁改版，不只提供建議。列出修改檔案、各檔案用途、與參考圖的差異、保留功能、檢查結果、尚未驗證項目。若無法取得素材或後端無法啟動，明確指出，不用 mock 掩蓋。不要自動 commit/push，不修改其他頁面，等待使用者確認首頁後再進行下一階段。
