/**
 * 把 course-catalog/<學期>.json 匯入 SQLite 的 CLI。
 *
 *   在 artifacts/api-server 下：node ./build.mjs 之後 node ./dist/ingest-courses.mjs 115-2
 *
 * 與 RAG 的 ingest 分開：那一支把知識文件切塊並建向量，這一支只搬結構化
 * 資料，不呼叫任何模型、不花任何 API 額度。
 */
import { config } from "../config";
import { logger } from "../logger";
import {
  getCatalogStatus,
  importCatalogFromFile,
  listOfferings,
} from "./repository";

// pnpm 10 會把用來分隔 script 與參數的 `--` 一併轉交給子 script，所以要略過它。
const semester = process.argv.slice(2).find((argument) => argument !== "--");

if (!semester || !/^\d{2,3}-[1-6]$/.test(semester)) {
  console.error("用法：ingest-courses -- <學期>，例如 115-2");
  process.exit(1);
}

const result = importCatalogFromFile(semester);
const status = getCatalogStatus(semester);

console.log(`已匯入 ${result.semester}`);
console.log(`  班別：${result.offeringCount}`);
console.log(`  上課時段：${result.meetingCount}`);
console.log(
  `  缺學分的班別：${result.missingCreditCount}${
    result.missingCreditCount > 0 ? "（規劃器會視為未知，不計入總學分）" : ""
  }`,
);

if (result.unparsedScheduleOfferings.length > 0) {
  console.log(
    `  時間代碼無法解讀：${result.unparsedScheduleOfferings.length} 個班別 —— ${result.unparsedScheduleOfferings.join("、")}`,
  );
}
if (result.unscheduledOfferings.length > 0) {
  console.log(
    `  沒有時間代碼（時間未定）：${result.unscheduledOfferings.length} 個班別 —— ${result.unscheduledOfferings.join("、")}`,
  );
}

if (status) {
  console.log(
    `  資料抓取日期：${status.fetchedAt}（${status.ageDays} 天前）${
      status.stale ? " —— 已超過保鮮期，請重新執行 import:yzu-courses" : ""
    }`,
  );
}

const unique = new Set(listOfferings(semester).map((item) => item.courseCode));
console.log(`  不重複課號：${unique.size}`);
console.log(`  資料庫：${config.databasePath || "預設 .data/campus-agent.sqlite"}`);

logger.info(
  {
    semester: result.semester,
    offerings: result.offeringCount,
    meetings: result.meetingCount,
    missingCredits: result.missingCreditCount,
  },
  "Course catalog imported",
);
