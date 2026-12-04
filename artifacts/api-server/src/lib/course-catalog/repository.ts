/**
 * 結構化課程目錄的儲存與查詢（11_18Agent.md §6.4、§6.5）。
 *
 * 這些都是公開資料（開課清單與官方課綱頁的學分），不是個人資料，
 * 所以可以也應該落地到 SQLite —— 規劃器需要能用 SQL 篩選與比對。
 *
 * 與 §6.4 的欄位名稱有兩處刻意不同：
 *   grade_limit → department_and_grade（存的是「開課系級」原文）＋ grade
 *   course_meetings 不含 classroom（公開頁面的時間欄只有代碼，沒有教室；
 *   留一個永遠 null 的欄位會讓人以為「已確認沒有教室」）
 */
import { readFileSync } from "node:fs";
import { database } from "../sqlite";
import { fromRepoRoot } from "../paths";
import { parseScheduleCodes } from "./time-code";
import {
  parseCatalogFile,
  STALE_AFTER_DAYS,
  type CatalogFile,
  type CatalogStatus,
  type StoredOffering,
} from "./types";

database.exec(`
  CREATE TABLE IF NOT EXISTS course_offerings (
    id                   TEXT PRIMARY KEY,
    semester             TEXT NOT NULL,
    department_code      TEXT NOT NULL,
    course_code          TEXT NOT NULL,
    class_code           TEXT NOT NULL,
    course_name          TEXT NOT NULL,
    english_name         TEXT NOT NULL DEFAULT '',
    department_and_grade TEXT NOT NULL DEFAULT '',
    grade                INTEGER NOT NULL DEFAULT 0,
    category             TEXT NOT NULL DEFAULT '',
    credits              REAL,
    teaching_hours       REAL,
    schedule_codes       TEXT NOT NULL DEFAULT '[]',
    unparsed_codes       TEXT NOT NULL DEFAULT '[]',
    instructor           TEXT NOT NULL DEFAULT '',
    labels               TEXT NOT NULL DEFAULT '[]',
    details              TEXT NOT NULL DEFAULT '[]',
    syllabus_url         TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_offerings_semester
    ON course_offerings(semester, course_code);
  CREATE INDEX IF NOT EXISTS idx_offerings_grade
    ON course_offerings(semester, grade);

  CREATE TABLE IF NOT EXISTS course_meetings (
    offering_id TEXT NOT NULL,
    weekday     INTEGER NOT NULL,
    period      INTEGER NOT NULL,
    raw_code    TEXT NOT NULL,
    PRIMARY KEY (offering_id, weekday, period)
  );

  CREATE INDEX IF NOT EXISTS idx_meetings_slot
    ON course_meetings(weekday, period);

  CREATE TABLE IF NOT EXISTS course_catalog_imports (
    semester              TEXT PRIMARY KEY,
    fetched_at            TEXT NOT NULL,
    imported_at           TEXT NOT NULL,
    source_sha256         TEXT NOT NULL DEFAULT '',
    source                TEXT NOT NULL DEFAULT '',
    credit_source         TEXT NOT NULL DEFAULT '',
    review_status         TEXT NOT NULL DEFAULT '',
    offering_count        INTEGER NOT NULL DEFAULT 0,
    missing_credit_count  INTEGER NOT NULL DEFAULT 0
  );
`);

export function offeringId(
  semester: string,
  courseCode: string,
  classCode: string,
): string {
  return `${semester}:${courseCode.toUpperCase()}:${classCode.toUpperCase()}`;
}

type OfferingRow = {
  id: string;
  semester: string;
  department_code: string;
  course_code: string;
  class_code: string;
  course_name: string;
  english_name: string;
  department_and_grade: string;
  grade: number;
  category: string;
  credits: number | null;
  teaching_hours: number | null;
  schedule_codes: string;
  unparsed_codes: string;
  instructor: string;
  labels: string;
  details: string;
  syllabus_url: string;
};

function jsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const toOffering = (row: OfferingRow): StoredOffering => ({
  id: row.id,
  semester: row.semester,
  departmentCode: row.department_code,
  courseCode: row.course_code,
  classCode: row.class_code,
  courseName: row.course_name,
  englishName: row.english_name,
  departmentAndGrade: row.department_and_grade,
  grade: Number(row.grade),
  category: row.category,
  credits: row.credits === null ? null : Number(row.credits),
  teachingHours: row.teaching_hours === null ? null : Number(row.teaching_hours),
  scheduleCodes: jsonArray(row.schedule_codes),
  unparsedScheduleCodes: jsonArray(row.unparsed_codes),
  instructor: row.instructor,
  labels: jsonArray(row.labels),
  details: jsonArray(row.details),
  syllabusUrl: row.syllabus_url,
});

// ---------------------------------------------------------------------------
// 匯入
// ---------------------------------------------------------------------------

export type ImportResult = {
  semester: string;
  offeringCount: number;
  meetingCount: number;
  missingCreditCount: number;
  /** 有無法解讀時間代碼的班別；這些課不能參與衝堂判斷。 */
  unparsedScheduleOfferings: string[];
  /** 完全沒有時間代碼的班別。 */
  unscheduledOfferings: string[];
};

/**
 * 匯入一個學期的目錄。
 *
 * 整批取代而不是逐筆更新：停開的課程必須從資料庫消失，
 * 否則規劃器會把一門已經不開的課排進課表。
 */
export function importCatalog(file: CatalogFile): ImportResult {
  const importedAt = new Date().toISOString();
  const unparsedScheduleOfferings: string[] = [];
  const unscheduledOfferings: string[] = [];
  let meetingCount = 0;
  let missingCreditCount = 0;

  database.exec("BEGIN");
  try {
    const ids = database
      .prepare("SELECT id FROM course_offerings WHERE semester = ?")
      .all(file.semester) as Array<{ id: string }>;
    const deleteMeetings = database.prepare(
      "DELETE FROM course_meetings WHERE offering_id = ?",
    );
    for (const row of ids) deleteMeetings.run(row.id);
    database
      .prepare("DELETE FROM course_offerings WHERE semester = ?")
      .run(file.semester);

    const insertOffering = database.prepare(
      `INSERT INTO course_offerings
         (id, semester, department_code, course_code, class_code, course_name,
          english_name, department_and_grade, grade, category, credits,
          teaching_hours, schedule_codes, unparsed_codes, instructor, labels,
          details, syllabus_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertMeeting = database.prepare(
      `INSERT OR IGNORE INTO course_meetings (offering_id, weekday, period, raw_code)
       VALUES (?, ?, ?, ?)`,
    );

    for (const offering of file.offerings) {
      const id = offeringId(
        file.semester,
        offering.courseCode,
        offering.classCode,
      );
      const { slots, unparsed } = parseScheduleCodes(offering.scheduleCodes);

      if (offering.credits === null) missingCreditCount += 1;
      if (unparsed.length > 0) unparsedScheduleOfferings.push(id);
      if (offering.scheduleCodes.filter((code) => code.trim()).length === 0) {
        unscheduledOfferings.push(id);
      }

      insertOffering.run(
        id,
        file.semester,
        file.departmentCode,
        offering.courseCode.toUpperCase(),
        offering.classCode.toUpperCase(),
        offering.courseName,
        offering.englishName,
        offering.departmentAndGrade,
        offering.grade,
        offering.category,
        offering.credits,
        offering.teachingHours,
        JSON.stringify(offering.scheduleCodes),
        JSON.stringify(unparsed),
        offering.instructor,
        JSON.stringify(offering.labels),
        JSON.stringify(offering.details),
        offering.syllabusUrl,
      );

      for (const slot of slots) {
        insertMeeting.run(id, slot.weekday, slot.period, slot.raw);
        meetingCount += 1;
      }
    }

    database
      .prepare(
        `INSERT INTO course_catalog_imports
           (semester, fetched_at, imported_at, source_sha256, source,
            credit_source, review_status, offering_count, missing_credit_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(semester) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           imported_at = excluded.imported_at,
           source_sha256 = excluded.source_sha256,
           source = excluded.source,
           credit_source = excluded.credit_source,
           review_status = excluded.review_status,
           offering_count = excluded.offering_count,
           missing_credit_count = excluded.missing_credit_count`,
      )
      .run(
        file.semester,
        file.fetchedAt,
        importedAt,
        file.sourceSha256,
        file.source,
        file.creditSource,
        file.reviewStatus,
        file.offerings.length,
        missingCreditCount,
      );

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }

  return {
    semester: file.semester,
    offeringCount: file.offerings.length,
    meetingCount,
    missingCreditCount,
    unparsedScheduleOfferings,
    unscheduledOfferings,
  };
}

/** 從 repo 的 course-catalog/<學期>.json 匯入。 */
export function importCatalogFromFile(semester: string): ImportResult {
  const path = fromRepoRoot(`course-catalog/${semester}.json`);
  const raw = readFileSync(path, "utf8");
  const file = parseCatalogFile(JSON.parse(raw));
  if (file.semester !== semester) {
    throw new Error(
      `檔名與內容的學期不一致：檔名 ${semester}，內容 ${file.semester}`,
    );
  }
  return importCatalog(file);
}

// ---------------------------------------------------------------------------
// 查詢
// ---------------------------------------------------------------------------

export function listOfferings(
  semester: string,
  filters: { grade?: number; courseCodes?: readonly string[] } = {},
): StoredOffering[] {
  const clauses = ["semester = ?"];
  const values: Array<string | number> = [semester];

  if (filters.grade !== undefined) {
    clauses.push("grade = ?");
    values.push(filters.grade);
  }
  if (filters.courseCodes && filters.courseCodes.length > 0) {
    clauses.push(
      `course_code IN (${filters.courseCodes.map(() => "?").join(", ")})`,
    );
    values.push(...filters.courseCodes.map((code) => code.toUpperCase()));
  }

  return (
    database
      .prepare(
        `SELECT * FROM course_offerings
          WHERE ${clauses.join(" AND ")}
          ORDER BY grade, course_code, class_code`,
      )
      .all(...values) as OfferingRow[]
  ).map(toOffering);
}

export function findOffering(id: string): StoredOffering | null {
  const row = database
    .prepare("SELECT * FROM course_offerings WHERE id = ?")
    .get(id) as OfferingRow | undefined;
  return row ? toOffering(row) : null;
}

/** 某個學期是否有可用的目錄資料。 */
export function getCatalogStatus(
  semester: string,
  now = Date.now(),
): CatalogStatus | null {
  const row = database
    .prepare("SELECT * FROM course_catalog_imports WHERE semester = ?")
    .get(semester) as
    | {
        semester: string;
        fetched_at: string;
        imported_at: string;
        source_sha256: string;
        offering_count: number;
        missing_credit_count: number;
      }
    | undefined;

  if (!row) return null;

  const fetchedMs = Date.parse(row.fetched_at);
  const ageDays = Number.isFinite(fetchedMs)
    ? Math.max(0, Math.floor((now - fetchedMs) / (24 * 60 * 60 * 1000)))
    : Number.POSITIVE_INFINITY;

  return {
    semester: row.semester,
    fetchedAt: row.fetched_at,
    importedAt: row.imported_at,
    sourceSha256: row.source_sha256,
    offeringCount: Number(row.offering_count),
    missingCreditCount: Number(row.missing_credit_count),
    ageDays,
    stale: ageDays > STALE_AFTER_DAYS,
  };
}

export function listImportedSemesters(): string[] {
  return (
    database
      .prepare(
        "SELECT semester FROM course_catalog_imports ORDER BY semester DESC",
      )
      .all() as Array<{ semester: string }>
  ).map((row) => row.semester);
}
