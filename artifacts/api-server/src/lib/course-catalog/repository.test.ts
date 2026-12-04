/**
 * 課程目錄儲存層的測試。
 *
 * 重點不是 SQL 寫對沒有，而是三件會直接害到學生的事：
 *   1. 重新匯入後，停開的課必須真的消失（不能被排進課表）。
 *   2. 沒有學分的課維持 null，不能變成 0。
 *   3. 無法解讀的時間代碼要被記下來，不能默默消失。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import {
  findOffering,
  getCatalogStatus,
  importCatalog,
  listImportedSemesters,
  listOfferings,
  offeringId,
} from "./repository";
import { parseCatalogFile, STALE_AFTER_DAYS } from "./types";
import type { CatalogFile, CatalogOffering } from "./types";

function offering(overrides: Partial<CatalogOffering> = {}): CatalogOffering {
  return {
    courseCode: "TST101",
    classCode: "A",
    courseName: "測試課程",
    englishName: "Test Course",
    departmentAndGrade: "測試系學士班 1年級",
    grade: 1,
    category: "系必修",
    credits: 3,
    teachingHours: 3,
    scheduleCodes: ["102", "103"],
    instructor: "測試教師",
    labels: [],
    details: [],
    syllabusUrl: "https://example.invalid/syllabus",
    ...overrides,
  };
}

let semesterCounter = 0;
/** 每個測試用自己的學期，避免互相覆蓋（匯入是整批取代）。 */
function freshSemester(): string {
  semesterCounter += 1;
  return `9${String(semesterCounter).padStart(2, "0")}-1`;
}

function catalog(
  semester: string,
  offerings: CatalogOffering[],
  overrides: Partial<CatalogFile> = {},
): CatalogFile {
  return {
    semester,
    departmentCode: "312",
    departmentName: "測試系組",
    source: "https://example.invalid/query",
    creditSource: "https://example.invalid/syllabus",
    fetchedAt: new Date().toISOString().slice(0, 10),
    sourceSha256: "abc123",
    reviewStatus: "測試資料",
    offerings,
    ...overrides,
  };
}

test("匯入後查得到班別與上課時段", () => {
  const semester = freshSemester();
  const result = importCatalog(catalog(semester, [offering()]));

  assert.equal(result.offeringCount, 1);
  assert.equal(result.meetingCount, 2, "102 與 103 兩個時段");

  const stored = findOffering(offeringId(semester, "TST101", "A"));
  assert.equal(stored?.courseName, "測試課程");
  assert.equal(stored?.credits, 3);
  assert.deepEqual(stored?.scheduleCodes, ["102", "103"]);
});

test("重新匯入會整批取代，停開的課不會留下來", () => {
  const semester = freshSemester();
  importCatalog(
    catalog(semester, [
      offering({ courseCode: "TST101" }),
      offering({ courseCode: "TST202" }),
    ]),
  );
  assert.equal(listOfferings(semester).length, 2);

  // 第二次匯入少了 TST202（停開）
  importCatalog(catalog(semester, [offering({ courseCode: "TST101" })]));

  const remaining = listOfferings(semester);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.courseCode, "TST101");
  assert.equal(
    findOffering(offeringId(semester, "TST202", "A")),
    null,
    "已停開的課必須從資料庫消失，否則會被排進課表",
  );
});

test("沒有學分的課維持 null，不會變成 0", () => {
  const semester = freshSemester();
  const result = importCatalog(
    catalog(semester, [offering({ credits: null, teachingHours: null })]),
  );

  assert.equal(result.missingCreditCount, 1);
  const stored = findOffering(offeringId(semester, "TST101", "A"));
  assert.equal(stored?.credits, null, "0 學分與未知學分是兩件事");
  assert.equal(stored?.teachingHours, null);
});

test("無法解讀的時間代碼會被記錄下來，不會默默消失", () => {
  const semester = freshSemester();
  const result = importCatalog(
    catalog(semester, [offering({ scheduleCodes: ["102", "待補"] })]),
  );

  assert.deepEqual(result.unparsedScheduleOfferings, [
    offeringId(semester, "TST101", "A"),
  ]);
  assert.equal(result.meetingCount, 1, "只有看得懂的那一個進 meetings");

  const stored = findOffering(offeringId(semester, "TST101", "A"));
  assert.deepEqual(stored?.unparsedScheduleCodes, ["待補"]);
  assert.deepEqual(
    stored?.scheduleCodes,
    ["102", "待補"],
    "原始代碼要原樣保留，供人工核對與衝堂比對",
  );
});

test("完全沒有時間的課會被單獨列出", () => {
  const semester = freshSemester();
  const result = importCatalog(
    catalog(semester, [offering({ scheduleCodes: [] })]),
  );

  assert.deepEqual(result.unscheduledOfferings, [
    offeringId(semester, "TST101", "A"),
  ]);
  assert.equal(result.meetingCount, 0);
});

test("同課號不同班別各自獨立", () => {
  const semester = freshSemester();
  importCatalog(
    catalog(semester, [
      offering({ classCode: "A", scheduleCodes: ["102"] }),
      offering({ classCode: "B", scheduleCodes: ["202"] }),
    ]),
  );

  const all = listOfferings(semester, { courseCodes: ["TST101"] });
  assert.equal(all.length, 2);
  assert.deepEqual(
    all.map((item) => item.classCode).sort(),
    ["A", "B"],
  );
});

test("可以按年級篩選", () => {
  const semester = freshSemester();
  importCatalog(
    catalog(semester, [
      offering({ courseCode: "TST101", grade: 1 }),
      offering({ courseCode: "TST301", grade: 3 }),
    ]),
  );

  assert.equal(listOfferings(semester, { grade: 3 }).length, 1);
  assert.equal(listOfferings(semester, { grade: 3 })[0]?.courseCode, "TST301");
});

test("匯入紀錄帶抓取日期與保鮮狀態", () => {
  const semester = freshSemester();
  importCatalog(catalog(semester, [offering()]));

  const status = getCatalogStatus(semester);
  assert.equal(status?.offeringCount, 1);
  assert.equal(status?.missingCreditCount, 0);
  assert.equal(status?.stale, false, "剛抓的資料不該被當成過舊");
  assert.ok(listImportedSemesters().includes(semester));
});

test("超過保鮮期的目錄會被標記為過舊", () => {
  const semester = freshSemester();
  const old = new Date(Date.now() - (STALE_AFTER_DAYS + 5) * 86400000);
  importCatalog(
    catalog(semester, [offering()], {
      fetchedAt: old.toISOString().slice(0, 10),
    }),
  );

  const status = getCatalogStatus(semester);
  assert.equal(status?.stale, true);
  assert.ok((status?.ageDays ?? 0) > STALE_AFTER_DAYS);
});

test("沒匯入過的學期回 null，而不是空目錄", () => {
  assert.equal(
    getCatalogStatus("888-1"),
    null,
    "沒有資料與有資料但沒有課是兩件事",
  );
});

// --- 檔案格式驗證 ------------------------------------------------------

test("格式錯誤的目錄檔會被明確拒絕", () => {
  assert.throws(() => parseCatalogFile(null), /必須是物件/);
  assert.throws(() => parseCatalogFile({ semester: "115" }), /semester 格式錯誤/);
  assert.throws(
    () => parseCatalogFile({ semester: "115-2", departmentCode: "312" }),
    /offerings 必須是非空陣列/,
  );
  assert.throws(
    () =>
      parseCatalogFile({
        semester: "115-2",
        departmentCode: "312",
        fetchedAt: "2026-11-20",
        offerings: [{ courseCode: "A", classCode: "A", courseName: "x", credits: -1 }],
      }),
    /credits 必須是非負數或 null/,
  );
});

test("重複的課號班別會被拒絕", () => {
  assert.throws(
    () =>
      parseCatalogFile({
        semester: "115-2",
        departmentCode: "312",
        fetchedAt: "2026-11-20",
        offerings: [
          { courseCode: "EEB102", classCode: "A", courseName: "x" },
          { courseCode: "EEB102", classCode: "A", courseName: "y" },
        ],
      }),
    /重複的課號班別/,
  );
});

test("學分是 null 的檔案可以通過驗證（未知是合法狀態）", () => {
  const file = parseCatalogFile({
    semester: "115-2",
    departmentCode: "312",
    fetchedAt: "2026-11-20",
    offerings: [
      { courseCode: "EEB102", classCode: "A", courseName: "x", credits: null },
    ],
  });
  assert.equal(file.offerings[0]?.credits, null);
});
