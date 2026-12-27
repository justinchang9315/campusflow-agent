# knowledge/ — Agent 的可信知識庫

放進這個資料夾的 `.md` 檔就是 Agent 唯一能引用的依據。
**除了這裡的內容，Agent 不准回答任何校規問題。**

## 檔案格式

每份文件開頭要有 front matter：

```markdown
---
id: EXAMPLE-DOC             # 請改成唯一編號，例如 [DEPT-GRAD#2]
title: 文件標題
source: https://www.yzu.edu.tw/  # 必須換成直接支持內容的元智官方網址
effectiveYear: "請填適用年度或學期"
---

## 第一條 最低畢業學分
內文…

## 第二條 通識課程
內文…
```

- 用 `##` / `###` 分條，切段器會照標題切，一條規定會完整落在一個 chunk 裡
- `source` 會顯示在回答的引用來源，請填真實網址
- `effectiveYear` 讓 Agent 能講出「本條適用 114 學年度」

## 共同課程開課清單

115-2 學期的共同課程文件依官方開課單位代碼命名。通識教學部涵蓋國文、經典選讀與通識各領域，國際語言文化中心涵蓋英語及其他語言課程。

| 檔名 | 開課單位 |
| --- | --- |
| `course-offering-115-2-901.md` | 通識教學部 |
| `course-offering-115-2-903.md` | 軍訓室（全民國防教育） |
| `course-offering-115-2-904.md` | 體育室 |
| `course-offering-115-2-906.md` | 國際語言文化中心 |
| `course-offering-115-2-909.md` | 探索跨域 |

2026-12-19 查詢 115-2 學期時，全球事務處（907）、磨課師（908）、大專院校人工智慧學程聯盟（910）、永續發展暨社會責任中心（911）、半導體研究中心（912）及創新創業中心（913）均回傳無課程資料，後續開課異動可重新查詢。

在專案根目錄更新共同課程（PowerShell）。

```powershell
foreach ($department in @('901', '903', '904', '906', '909')) {
    pnpm import:yzu-courses -- --semester 115-2 --department-code $department --markdown-only --delay-ms 1000
    if ($LASTEXITCODE -ne 0) { throw "課程更新失敗，開課單位 $department" }
}
```

開課清單依公開訪客查詢與課綱提供當期班別、學分、授課教師、時間代碼與選課限制等資訊。重新建立 RAG 後即可用於校務及課程問答。課表規劃器的結構化資料目錄目前仍以 `course-catalog/115-2.json` 的電機乙組資料為準。

## 校級共同必修與通識

`general-education-115.md`（`GE-COMMON-115`）整理 115 學年度入學適用的共同必修科目表：七個必修項目的學分、通識四大領域（人文藝術 LE、社會科學 GS、自然科學 GN、生命科學 LS）各修 2 學分、通識跨域課程 2 學分（ID），以及外籍生與四個學院英語學士班不適用跨域自由選課的例外。

這份文件的適用範圍是**全校學士班**，和 `graduation-114.md` 只涵蓋電機工程學系乙組不同。兩者有一處容易混淆，已在文件第六條寫明：經典選讀（FC003）計入共同必修 17 學分，不計入通識教育 10 學分；開課清單把它的「選別」標成「通識教育課程」是開課單位的分類，不是畢業學分的歸類。

## 改完內容後

```powershell
cd artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\ingest.mjs --check
node --enable-source-maps .\dist\ingest.mjs
```

加上 `--check` 可預先檢查文件與切段，不呼叫模型也不更新索引。若發現舊版「引用 ID」標記，會顯示檔名及行號。

沒有重建索引，改動不會生效。切換向量模型之後也要重建一次 ——
索引會記住自己是哪個模型建的，不一致時後端啟動就會警告。
