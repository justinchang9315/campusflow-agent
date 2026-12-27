# 前端回歸測試

封測待辦清單第 1 項。一條指令：

```bash
node tests/browser/run.mjs
```

## 前置

| 需要 | 怎麼確認 |
| --- | --- |
| Python 3 與 `playwright` 套件 | `python -c "import playwright"` |
| 一個 Chromium（系統 Chrome 或 Playwright 自己下載的） | 見下方「找不到瀏覽器」 |

Python 不在 PATH、或名字不是 `python` 時，用 `PYTHON` 指定：

```bash
PYTHON=/c/Python312/python node tests/browser/run.mjs
```

## 它會做什麼

`run.mjs` 自己把環境準備好再拆掉，**不碰 `.data/campus-agent.sqlite`**：

1. 在系統暫存區建一顆空的測試資料庫
2. 建前端與後端
3. 起一個 API 行程，由它同網域供應前端（跟正式上線同一條路徑）
4. 匯入 115-2 課表（排課要有課可以排；這一步不呼叫模型）
5. 塞進三則固定狀態的 run，給徽章測試用
6. 跑 `smoke.py`
7. 收掉行程，刪掉測試資料庫

測試環境刻意跟正式不同的地方，每一處都有理由：

| 設定 | 測試 | 正式 | 為什麼 |
| --- | --- | --- | --- |
| `ALLOW_SELF_REGISTER` | `true` | `false` | 測試要走完整的註冊流程 |
| `AGENT_MODE` / `FREE_TEXT_MODE` | `disabled` | `live` | 不呼叫模型。這份測試驗的是介面，不是答案品質 —— 那是 `evaluate.ts` 的工作。每跑一次就付一次錢的測試沒有人會跑 |
| 速率限制 | 關閉 | 有上限 | 測試會連續送出很多請求，限制在這裡只會製造假失敗 |

## 涵蓋範圍

| # | 檢查 |
| --- | --- |
| 1 | 註冊、首頁與校園圖 |
| 2 | 開新對話、沒有預設問題、對話切換與草稿保留 |
| 3 | 送出訊息（離線模式） |
| 4 | 虛構 PDF 的解析、同意、預覽與確認 |
| 5 | 產生選課方案並保留安排理由 |
| 6 | 方案切換、候選搜尋、課程細節與推薦理由 |
| 7 | 手機寬度沒有橫向溢出 |
| 8 | 回答語言切換會存到帳號，登出重登仍在 |
| 9 | `ANSWERED` / `UNGROUNDED` / `UNVERIFIED` 三顆徽章，而且兩種「無依據」長得不一樣 |
| 10 | 整段過程沒有未捕捉的前端錯誤 |

### 兩個刻意的取捨

**PDF 是程式當場畫出來的**，不是版控裡的檔案。版控裡不該有長得像真成績單的東西，即使它是假的。內容是 `TST900`「虛構測試課程」。

**徽章用預先寫好的 run，不靠模型。** 要讓模型自然產出 `UNVERIFIED`，得準備一題知識庫刻意查不到的問題，然後祈禱它這次真的分到那條路線 —— 那是在測模型，不是在測徽章，而且每跑一次都要付錢、都可能換答案。狀態是伺服器寫進 payload 的一個字串，直接寫進去，徽章該壞的時候一樣會壞。

註冊、上傳、確認、排課這些路徑仍然全程走真的請求。

## 產出

截圖與測試用 PDF 放在 `.runtime/browser-test/`（不進版控）。失敗時先看那幾張圖。用 `BROWSER_TEST_OUTPUT` 可以換位置。

## 找不到瀏覽器

`smoke.py` 會依序找系統 Chrome 的常見路徑，都找不到就交給 Playwright 用它自己下載的 chromium（需要先 `python -m playwright install chromium`）。要指定特定執行檔：

```bash
BROWSER_TEST_CHROME="/path/to/chrome" node tests/browser/run.mjs
```

## 其他可調的環境變數

| 變數 | 預設 |
| --- | --- |
| `BROWSER_TEST_PORT` | `5180` |
| `BROWSER_TEST_SEMESTER` | `115-2` |
| `BROWSER_TEST_OUTPUT` | `.runtime/browser-test` |
