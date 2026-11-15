# knowledge/ — Agent 的可信知識庫

放進這個資料夾的 `.md` 檔就是 Agent 唯一能引用的依據。
**除了這裡的內容，Agent 不准回答任何校規問題。**

## 檔案格式

每份文件開頭要有 front matter：

```markdown
---
id: ACAD-114-GRAD          # 會變成引用編號的前綴，例如 [ACAD-114-GRAD#2]
title: 114 學年度畢業學分規定
source: https://aca.example.edu.tw/rules/graduation
effectiveYear: "114"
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

```bash
pnpm --filter @workspace/api-server run ingest
```

沒有重建索引，改動不會生效。
