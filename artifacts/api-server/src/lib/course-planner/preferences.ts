/**
 * 規劃偏好的驗證與儲存（11_18Agent.md §6.3、§8）。
 *
 * 落地到 SQLite 而不是留在記憶體的理由：偏好本身**不是個人修課資料** ——
 * 它是「我想修 18 學分、星期五不要排課、想走 IC」這類條件，不含成績、
 * 不含修課史、不含姓名學號。但它仍然綁 workspace_id，所以會跟著
 * Workspace 一起過期清除，不會留在資料庫裡變成一份長期畫像。
 *
 * §8 的一條規則在這裡變成程式：
 *   「轉換結果必須顯示給學生確認，不能由 LLM 靜默修改規劃條件。」
 * → 這個模組只接受已經結構化的輸入並嚴格驗證；自然語言轉條件的那一步
 *   在上層（模型提議 → 前端顯示 → 學生按確認 → 才呼叫 PUT）。
 */
import { database } from "../sqlite";
import {
  CAREER_GOALS,
  type CareerGoal,
  type PlanningPreferences,
  type PlanningPreferencesInput,
  type WorkloadPreference,
} from "./types";

database.exec(`
  CREATE TABLE IF NOT EXISTS planning_preferences (
    workspace_id         TEXT PRIMARY KEY,
    target_semester      TEXT NOT NULL,
    current_grade        INTEGER NOT NULL,
    desired_credits      REAL,
    workload_preference  TEXT NOT NULL,
    career_goals         TEXT NOT NULL DEFAULT '[]',
    unavailable_weekdays TEXT NOT NULL DEFAULT '[]',
    unavailable_slots    TEXT NOT NULL DEFAULT '[]',
    preferred_courses    TEXT NOT NULL DEFAULT '[]',
    avoided_courses      TEXT NOT NULL DEFAULT '[]',
    notes                TEXT,
    updated_at           TEXT NOT NULL
  );
`);

/** 與 student-records/personal-index.ts 的課號樣式一致。 */
const COURSE_CODE_PATTERN = /^[A-Z]{1,4}\d{2,5}[A-Z]?$/;
const SEMESTER_PATTERN = /^\d{2,3}-[1-6]$/;
/** 時間代碼是三碼數字（見 course-catalog/time-code.ts）。 */
const SCHEDULE_CODE_PATTERN = /^\d{3}$/;

const MAX_GRADE = 8;
/** 25 學分上限加 6 學分超修再留一點餘裕；大於此值一定是輸入錯誤。 */
const MAX_DESIRED_CREDITS = 40;
const MAX_LIST_LENGTH = 40;
const MAX_NOTES_LENGTH = 500;

export type PreferencesValidationError = {
  field: keyof PlanningPreferencesInput | "preferredCourseCodes/avoidedCourseCodes";
  message: string;
};

export type PreferencesValidation =
  | { ok: true; value: PlanningPreferencesInput }
  | { ok: false; errors: PreferencesValidationError[] };

function uniqueUpperCodes(input: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of input) {
    const code = raw.trim().toUpperCase();
    if (code) seen.add(code);
  }
  return [...seen].sort();
}

/**
 * 嚴格驗證並正規化偏好。
 *
 * 不做「盡量猜」的修補：一個看不懂的年級或學期會讓整份方案的學分上下限、
 * 開課清單與候選篩選全部錯掉，而那些錯會以具體數字的形式送到學生眼前。
 * 寧可回一個指明欄位的錯誤。
 */
export function validatePreferences(input: {
  targetSemester?: unknown;
  currentGrade?: unknown;
  desiredCredits?: unknown;
  workloadPreference?: unknown;
  careerGoals?: unknown;
  unavailableWeekdays?: unknown;
  unavailableSlots?: unknown;
  preferredCourseCodes?: unknown;
  avoidedCourseCodes?: unknown;
  notes?: unknown;
}): PreferencesValidation {
  const errors: PreferencesValidationError[] = [];

  const targetSemester =
    typeof input.targetSemester === "string" ? input.targetSemester.trim() : "";
  if (!SEMESTER_PATTERN.test(targetSemester)) {
    errors.push({
      field: "targetSemester",
      message: "目標學期格式應為「學年度-學期」，例如 115-2。",
    });
  }

  const currentGrade = Number(input.currentGrade);
  if (
    !Number.isInteger(currentGrade) ||
    currentGrade < 1 ||
    currentGrade > MAX_GRADE
  ) {
    errors.push({
      field: "currentGrade",
      message: `請填目前實際年級（1～${MAX_GRADE}）。延修請填 5 以上。`,
    });
  }

  let desiredCredits: number | null = null;
  if (input.desiredCredits !== null && input.desiredCredits !== undefined) {
    const value = Number(input.desiredCredits);
    if (!Number.isFinite(value) || value < 0 || value > MAX_DESIRED_CREDITS) {
      errors.push({
        field: "desiredCredits",
        message: `希望的總學分請填 0～${MAX_DESIRED_CREDITS}，或留空只給負荷偏好。`,
      });
    } else {
      desiredCredits = value;
    }
  }

  const workload = input.workloadPreference;
  if (workload !== "light" && workload !== "balanced" && workload !== "heavy") {
    errors.push({
      field: "workloadPreference",
      message: "負荷偏好請選輕量、一般或較重。",
    });
  }

  const rawGoals = Array.isArray(input.careerGoals) ? input.careerGoals : [];
  const careerGoals: CareerGoal[] = [];
  for (const goal of rawGoals) {
    if (CAREER_GOALS.includes(goal as CareerGoal)) {
      if (!careerGoals.includes(goal as CareerGoal)) {
        careerGoals.push(goal as CareerGoal);
      }
    } else {
      errors.push({
        field: "careerGoals",
        message: `無法識別的發展方向：${String(goal)}`,
      });
    }
  }

  const rawWeekdays = Array.isArray(input.unavailableWeekdays)
    ? input.unavailableWeekdays
    : [];
  const weekdaySet = new Set<number>();
  for (const value of rawWeekdays) {
    const day = Number(value);
    if (!Number.isInteger(day) || day < 1 || day > 7) {
      errors.push({
        field: "unavailableWeekdays",
        message: "不排課的星期請用 1（一）到 7（日）。",
      });
      break;
    }
    weekdaySet.add(day);
  }
  if (weekdaySet.size >= 7) {
    errors.push({
      field: "unavailableWeekdays",
      message: "七天都不能上課的話沒有任何課表排得出來，請至少留一天。",
    });
  }

  const rawSlots = Array.isArray(input.unavailableSlots)
    ? input.unavailableSlots
    : [];
  const slots = new Set<string>();
  for (const value of rawSlots) {
    const code = String(value).trim();
    if (!SCHEDULE_CODE_PATTERN.test(code)) {
      errors.push({
        field: "unavailableSlots",
        message: `不可上課時段要用三碼時間代碼，收到：${code || "(空值)"}`,
      });
      break;
    }
    slots.add(code);
  }

  const preferred = uniqueUpperCodes(
    Array.isArray(input.preferredCourseCodes)
      ? input.preferredCourseCodes.map(String)
      : [],
  );
  const avoided = uniqueUpperCodes(
    Array.isArray(input.avoidedCourseCodes)
      ? input.avoidedCourseCodes.map(String)
      : [],
  );

  for (const [field, codes] of [
    ["preferredCourseCodes", preferred],
    ["avoidedCourseCodes", avoided],
  ] as const) {
    if (codes.length > MAX_LIST_LENGTH) {
      errors.push({ field, message: `最多 ${MAX_LIST_LENGTH} 個課號。` });
      continue;
    }
    const bad = codes.filter((code) => !COURSE_CODE_PATTERN.test(code));
    if (bad.length > 0) {
      errors.push({ field, message: `無法識別的課號：${bad.join("、")}` });
    }
  }

  // 同一門課同時「必選」又「不想選」是矛盾條件。不替學生裁決哪一邊才是
  // 他的真意 —— 那正是 §8 所說「不能由系統靜默修改規劃條件」。
  const both = preferred.filter((code) => avoided.includes(code));
  if (both.length > 0) {
    errors.push({
      field: "preferredCourseCodes/avoidedCourseCodes",
      message: `這些課號同時被列為必選與不想選，請先決定一邊：${both.join("、")}`,
    });
  }

  let notes: string | null = null;
  if (input.notes !== null && input.notes !== undefined) {
    const text = String(input.notes).trim();
    if (text.length > MAX_NOTES_LENGTH) {
      errors.push({
        field: "notes",
        message: `補充說明請在 ${MAX_NOTES_LENGTH} 字以內。`,
      });
    } else if (text) {
      notes = text;
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      targetSemester,
      currentGrade,
      desiredCredits,
      workloadPreference: workload as WorkloadPreference,
      careerGoals,
      unavailableWeekdays: [...weekdaySet].sort((a, b) => a - b),
      unavailableSlots: [...slots].sort(),
      preferredCourseCodes: preferred,
      avoidedCourseCodes: avoided,
      notes,
    },
  };
}

// ---------------------------------------------------------------------------
// 儲存
// ---------------------------------------------------------------------------

type Row = {
  workspace_id: string;
  target_semester: string;
  current_grade: number;
  desired_credits: number | null;
  workload_preference: string;
  career_goals: string;
  unavailable_weekdays: string;
  unavailable_slots: string;
  preferred_courses: string;
  avoided_courses: string;
  notes: string | null;
  updated_at: string;
};

function jsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const toPreferences = (row: Row): PlanningPreferences => ({
  workspaceId: row.workspace_id,
  targetSemester: row.target_semester,
  currentGrade: Number(row.current_grade),
  desiredCredits: row.desired_credits === null ? null : Number(row.desired_credits),
  workloadPreference: row.workload_preference as WorkloadPreference,
  // 認不得的方向代碼直接丟掉，不是原樣回傳：發展方向改版（例如換成
  // 三個特色學程）之後，舊工作區存的舊代碼會讓整份偏好在回應時驗證失敗，
  // 學生看到的是「讀取失敗」而不是「少了一個方向」。
  careerGoals: jsonArray<CareerGoal>(row.career_goals).filter((goal) =>
    CAREER_GOALS.includes(goal),
  ),
  unavailableWeekdays: jsonArray<number>(row.unavailable_weekdays),
  unavailableSlots: jsonArray<string>(row.unavailable_slots),
  preferredCourseCodes: jsonArray<string>(row.preferred_courses),
  avoidedCourseCodes: jsonArray<string>(row.avoided_courses),
  notes: row.notes,
  updatedAt: row.updated_at,
});

export function savePreferences(
  workspaceId: string,
  input: PlanningPreferencesInput,
  now = Date.now(),
): PlanningPreferences {
  const updatedAt = new Date(now).toISOString();
  database
    .prepare(
      `INSERT INTO planning_preferences
         (workspace_id, target_semester, current_grade, desired_credits,
          workload_preference, career_goals, unavailable_weekdays,
          unavailable_slots, preferred_courses, avoided_courses, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         target_semester = excluded.target_semester,
         current_grade = excluded.current_grade,
         desired_credits = excluded.desired_credits,
         workload_preference = excluded.workload_preference,
         career_goals = excluded.career_goals,
         unavailable_weekdays = excluded.unavailable_weekdays,
         unavailable_slots = excluded.unavailable_slots,
         preferred_courses = excluded.preferred_courses,
         avoided_courses = excluded.avoided_courses,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
    )
    .run(
      workspaceId,
      input.targetSemester,
      input.currentGrade,
      input.desiredCredits,
      input.workloadPreference,
      JSON.stringify(input.careerGoals),
      JSON.stringify(input.unavailableWeekdays),
      JSON.stringify(input.unavailableSlots),
      JSON.stringify(input.preferredCourseCodes),
      JSON.stringify(input.avoidedCourseCodes),
      input.notes,
      updatedAt,
    );

  return { workspaceId, ...input, updatedAt };
}

export function findPreferences(workspaceId: string): PlanningPreferences | null {
  const row = database
    .prepare("SELECT * FROM planning_preferences WHERE workspace_id = ?")
    .get(workspaceId) as Row | undefined;
  return row ? toPreferences(row) : null;
}

/** Workspace 結束時一起清掉 —— 偏好不該比持有它的任務活得久。 */
export function deletePreferences(workspaceId: string): boolean {
  const result = database
    .prepare("DELETE FROM planning_preferences WHERE workspace_id = ?")
    .run(workspaceId);
  return Number(result.changes ?? 0) > 0;
}
