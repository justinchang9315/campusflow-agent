/**
 * 解析校準工具（開發用，不在伺服器路徑上）。
 *
 *   pnpm --filter @workspace/api-server run verify-parse <pdf 路徑>
 *
 * 用途：拿真實報表驗證欄位對應與對帳結果。版型改版時先跑這支，
 * 確認欄位沒錯位、累計對得上，再改 COURSE_COLUMNS。
 *
 * ⚠️ 它會把解析出的課程印在終端機。請只在自己的機器上對自己的檔案使用，
 * 不要把輸出貼到任何地方 —— 輸出內容屬於個人修課紀錄。
 * 真實報表不得進版控（見 .gitignore）。
 */
import { readFile } from "node:fs/promises";
import { summarizeCredits } from "./calculate";
import { parseStudentRecordPdf, PdfRejectedError } from "./pdf-parser";

const path = process.argv[2];
if (!path) {
  console.error("用法：verify-parse <pdf 路徑>");
  process.exit(1);
}

const buffer = new Uint8Array(await readFile(path));

let result;
try {
  result = await parseStudentRecordPdf(buffer);
} catch (error) {
  if (error instanceof PdfRejectedError) {
    console.error(`\n❌ 已拒絕：${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

const { profile, rowWarnings, unparsedRows, confidence } = result;

console.log("\n── 頁首 ──────────────────────────────────────────────");
console.log(`  系組          ${profile.program ?? "（未辨識）"}`);
console.log(`  修業年度      ${profile.entryYear ?? "（未辨識）"}`);
console.log(`  最低畢業學分  ${profile.officialTotalRequired ?? "（未辨識）"}`);
console.log(`  報表累計學分  ${profile.officialEarnedCredits ?? "（未辨識）"}`);
console.log(`  解析信心      ${confidence}`);

console.log("\n── 解析結果 ──────────────────────────────────────────");
console.log(`  修課紀錄      ${profile.records.length} 筆`);
console.log(`  必修未修      ${profile.untakenRequirements.length} 筆`);
console.log(`  審查未通過    ${profile.auditFindings.length} 筆`);
console.log(`  無法辨識      ${unparsedRows.length} 列`);
console.log(`  列警告        ${rowWarnings.length} 則`);

const byType = new Map<string, { count: number; credits: number }>();
for (const record of profile.records) {
  const entry = byType.get(record.courseType) ?? { count: 0, credits: 0 };
  entry.count += 1;
  if (record.status === "passed") entry.credits += record.credits;
  byType.set(record.courseType, entry);
}

console.log("\n── 選別分布（學分只計通過）────────────────────────────");
for (const [type, entry] of [...byType.entries()].sort()) {
  console.log(`  ${type.padEnd(20)} ${String(entry.count).padStart(3)} 筆  ${String(entry.credits).padStart(3)} 學分`);
}

const byStatus = new Map<string, number>();
for (const record of profile.records) {
  byStatus.set(record.status, (byStatus.get(record.status) ?? 0) + 1);
}
console.log("\n── 狀態分布 ──────────────────────────────────────────");
for (const [status, count] of [...byStatus.entries()].sort()) {
  console.log(`  ${status.padEnd(12)} ${count} 筆`);
}

const summary = summarizeCredits({ ...profile, confirmedAt: new Date().toISOString() });

console.log("\n── 對帳（最重要的檢查）────────────────────────────────");
console.log(`  本系統計算    ${summary.earnedCredits} 學分`);
console.log(`  報表累計欄    ${summary.reconciliation.officialEarnedCredits} 學分`);
console.log(
  `  結果          ${
    summary.reconciliation.matches === null
      ? "無法對帳（報表未辨識出累計欄）"
      : summary.reconciliation.matches
        ? "✅ 一致"
        : `❌ 差 ${summary.reconciliation.difference} 學分`
  }`,
);

console.log("\n── 差額 ──────────────────────────────────────────────");
if (summary.missingRequirements.length === 0) {
  console.log("  （無學分差額，但不表示可以畢業）");
}
for (const item of summary.missingRequirements) console.log(`  · ${item}`);

console.log("\n── 報表列出的審查未通過原因 ──────────────────────────");
for (const finding of profile.auditFindings) {
  console.log(
    `  [${finding.category}] ${finding.courseCode ?? "—"} ${finding.courseName ?? finding.description}${
      finding.credits !== null ? ` (${finding.credits} 學分)` : ""
    }`,
  );
}

if (rowWarnings.length > 0) {
  console.log("\n── 列警告 ────────────────────────────────────────────");
  for (const warning of rowWarnings.slice(0, 20)) {
    console.log(`  列 ${String(warning.row).padStart(3)} ${warning.field}：${warning.message}`);
  }
  if (rowWarnings.length > 20) console.log(`  …另有 ${rowWarnings.length - 20} 則`);
}

if (unparsedRows.length > 0) {
  console.log("\n── 無法辨識的列 ──────────────────────────────────────");
  for (const row of unparsedRows) console.log(`  列 ${row.row}：${row.text}`);
}

console.log();
