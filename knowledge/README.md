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

## 改完內容後

```powershell
cd artifacts\api-server
node .\build.mjs
node --enable-source-maps .\dist\ingest.mjs
```

沒有重建索引，改動不會生效。切換向量模型之後也要重建一次 ——
索引會記住自己是哪個模型建的，不一致時後端啟動就會警告。
