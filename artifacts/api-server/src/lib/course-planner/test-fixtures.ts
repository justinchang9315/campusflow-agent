/**
 * 規劃器測試共用的資料建構器。
 *
 * 測試資料全部虛構。課號刻意用 TST 前綴，不用真實的 EEB 課號 ——
 * 一個寫錯的測試期望值如果掛在真實課號上，日後很容易被誤讀成
 * 「系統認為 EEB211 有這個性質」。
 */
import type { CatalogFile, CatalogOffering } from "../course-catalog/types";
import type {
  CourseRecord,
  CreditSummary,
  StudentAcademicProfile,
} from "../student-records/types";
import { summarizeCredits } from "../student-records/calculate";
import type { PlanningPreferences } from "./types";

export function offering(
  overrides: Partial<CatalogOffering> = {},
): CatalogOffering {
  return {
    courseCode: "TST101",
    classCode: "A",
    courseName: "測試課程",
    englishName: "Test Course",
    departmentAndGrade: "測試系學士班 2年級",
    grade: 2,
    category: "選修",
    credits: 3,
    teachingHours: 3,
    scheduleCodes: ["102", "103", "104"],
    instructor: "測試教師",
    labels: [],
    details: [],
    syllabusUrl: "https://example.invalid/syllabus",
    ...overrides,
  };
}

let semesterCounter = 0;

/** 每個測試用自己的學期：匯入是整批取代，共用學期會互相覆蓋。 */
export function freshSemester(): string {
  semesterCounter += 1;
  return `8${String(semesterCounter).padStart(2, "0")}-2`;
}

export function catalog(
  semester: string,
  offerings: CatalogOffering[],
  overrides: Partial<CatalogFile> = {},
): CatalogFile {
  return {
    semester,
    departmentCode: "312",
    departmentName: "測試系組",
    source: "https://example.invalid/query",
    creditSource: "https://example.invalid/plan",
    fetchedAt: new Date("2026-12-01T00:00:00Z").toISOString(),
    sourceSha256: "a".repeat(64),
    reviewStatus: "測試資料",
    offerings,
    ...overrides,
  };
}

export function course(overrides: Partial<CourseRecord> = {}): CourseRecord {
  return {
    academicYear: "114",
    semester: "1",
    courseCode: "TST900",
    courseName: "已修測試課程",
    courseType: "departmentRequired",
    credits: 3,
    grade: 80,
    status: "passed",
    department: "本系",
    remark: null,
    ...overrides,
  };
}

export function profile(
  records: CourseRecord[] = [],
  overrides: Partial<StudentAcademicProfile> = {},
): StudentAcademicProfile {
  return {
    program: "電機工程學系乙組",
    entryYear: "114",
    records,
    untakenRequirements: [],
    auditFindings: [],
    officialEarnedCredits: null,
    officialTotalRequired: null,
    confirmedAt: new Date("2026-12-01T00:00:00Z").toISOString(),
    warnings: [],
    ...overrides,
  };
}

export function summaryOf(input: StudentAcademicProfile): CreditSummary {
  return summarizeCredits(input);
}

export function preferences(
  semester: string,
  overrides: Partial<PlanningPreferences> = {},
): PlanningPreferences {
  return {
    workspaceId: "ws-test",
    targetSemester: semester,
    currentGrade: 2,
    desiredCredits: null,
    workloadPreference: "balanced",
    careerGoals: [],
    unavailableWeekdays: [],
    unavailableSlots: [],
    preferredCourseCodes: [],
    avoidedCourseCodes: [],
    notes: null,
    updatedAt: new Date("2026-12-01T00:00:00Z").toISOString(),
    ...overrides,
  };
}
