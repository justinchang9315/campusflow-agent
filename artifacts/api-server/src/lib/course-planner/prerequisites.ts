/**
 * 先修、擋修與限修規則（11_18Agent.md §6.6、§9.2 的 RULES_UNAVAILABLE）。
 *
 * **目前這張表是空的，而這正是本模組存在的理由。**
 *
 * 公開查詢頁與官方課綱頁都沒有先修規則（§19.2 已記）。所以規劃器面對的不是
 * 「這門課沒有先修條件」，而是「我查不到這門課有沒有先修條件」。這兩件事
 * 對學生的後果完全不同：前者可以放心選，後者選下去可能被教務處退掉。
 *
 * 關鍵設計：**規則的「沒有」與資料的「沒有」必須分得開。**
 *
 *   有匯入紀錄（prerequisite_rule_imports 有這個範圍）
 *     → 某門課查不到規則＝它確實沒有先修條件，可以判定滿足。
 *   沒有匯入紀錄
 *     → 一律 RULES_UNAVAILABLE，標成「尚待人工確認」，不得宣稱滿足。
 *
 * 少了這個區分，一張空表會被讀成「全系所有課都沒有先修條件」——
 * 那是這份規格最明確禁止的一種錯（§9.2 第 6 點、§16「沒有正式規則時
 * 顯示無法確認，不宣稱已滿足」）。
 */
import { randomUUID } from "node:crypto";
import { database } from "../sqlite";

database.exec(`
  CREATE TABLE IF NOT EXISTS prerequisite_rules (
    id                   TEXT PRIMARY KEY,
    scope                TEXT NOT NULL,
    target_course_code   TEXT NOT NULL,
    required_course_code TEXT NOT NULL,
    rule_type            TEXT NOT NULL,
    effective_year       TEXT,
    source_url           TEXT NOT NULL,
    reviewed_at          TEXT,
    note                 TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_prereq_target
    ON prerequisite_rules(scope, target_course_code);

  CREATE TABLE IF NOT EXISTS prerequisite_rule_imports (
    scope        TEXT PRIMARY KEY,
    source_url   TEXT NOT NULL,
    reviewed_by  TEXT NOT NULL,
    reviewed_at  TEXT NOT NULL,
    rule_count   INTEGER NOT NULL DEFAULT 0,
    imported_at  TEXT NOT NULL
  );
`);

/**
 * 規則的適用範圍，例如 `EE:115-2`（系所代碼:學期）。
 *
 * 用範圍而不是全域旗標：日後可能只拿到某一學期或某一系的正式規則，
 * 那時其他範圍仍然必須是「無法確認」。
 */
export function ruleScope(departmentCode: string, semester: string): string {
  return `${departmentCode.toUpperCase()}:${semester}`;
}

export type PrerequisiteRuleType =
  /** 先修：要先通過某課才能修。 */
  | "prerequisite"
  /** 擋修：未通過某課則不得修。 */
  | "blocking"
  /** 限修：年級、系所或資格限制。 */
  | "restriction";

export type StoredPrerequisiteRule = {
  id: string;
  scope: string;
  targetCourseCode: string;
  requiredCourseCode: string;
  ruleType: PrerequisiteRuleType;
  effectiveYear: string | null;
  sourceUrl: string;
  reviewedAt: string | null;
  note: string | null;
};

type Row = {
  id: string;
  scope: string;
  target_course_code: string;
  required_course_code: string;
  rule_type: string;
  effective_year: string | null;
  source_url: string;
  reviewed_at: string | null;
  note: string | null;
};

const toRule = (row: Row): StoredPrerequisiteRule => ({
  id: row.id,
  scope: row.scope,
  targetCourseCode: row.target_course_code,
  requiredCourseCode: row.required_course_code,
  ruleType: row.rule_type as PrerequisiteRuleType,
  effectiveYear: row.effective_year,
  sourceUrl: row.source_url,
  reviewedAt: row.reviewed_at,
  note: row.note,
});

/**
 * 這個範圍是否有經人工核對的規則資料。
 *
 * 匯入時必須填 reviewedBy 與 sourceUrl —— 先修規則錯了會讓學生選不到課或
 * 被退選，不能由爬蟲靜默產生。沒有這筆紀錄就代表「沒有人核對過」。
 */
export function hasPrerequisiteData(scope: string): boolean {
  const row = database
    .prepare("SELECT scope FROM prerequisite_rule_imports WHERE scope = ?")
    .get(scope) as { scope: string } | undefined;
  return row !== undefined;
}

export function listPrerequisiteRules(
  scope: string,
  targetCourseCodes?: readonly string[],
): StoredPrerequisiteRule[] {
  if (targetCourseCodes && targetCourseCodes.length === 0) return [];

  const clauses = ["scope = ?"];
  const values: string[] = [scope];

  if (targetCourseCodes) {
    clauses.push(
      `target_course_code IN (${targetCourseCodes.map(() => "?").join(", ")})`,
    );
    values.push(...targetCourseCodes.map((code) => code.toUpperCase()));
  }

  return (
    database
      .prepare(
        `SELECT * FROM prerequisite_rules
          WHERE ${clauses.join(" AND ")}
          ORDER BY target_course_code, required_course_code`,
      )
      .all(...values) as Row[]
  ).map(toRule);
}

/**
 * 把逐列規則收成 checkPrerequisites() 吃的形狀（一門課一筆，requires 是全部）。
 *
 * 只收 prerequisite 與 blocking：限修（年級、系所、資格）不是「修過某門課」
 * 能表達的條件，硬塞進 requires 會變成一個永遠不滿足的假先修。
 * 限修另外由 listRestrictions() 取出，交給呼叫端當成待人工確認。
 */
export function toPrerequisiteRules(
  rules: readonly StoredPrerequisiteRule[],
): Array<{ courseCode: string; requires: string[]; note?: string }> {
  const byTarget = new Map<string, { requires: string[]; notes: string[] }>();

  for (const rule of rules) {
    if (rule.ruleType === "restriction") continue;
    const entry = byTarget.get(rule.targetCourseCode) ?? {
      requires: [],
      notes: [],
    };
    if (!entry.requires.includes(rule.requiredCourseCode)) {
      entry.requires.push(rule.requiredCourseCode);
    }
    if (rule.note && !entry.notes.includes(rule.note)) entry.notes.push(rule.note);
    byTarget.set(rule.targetCourseCode, entry);
  }

  return [...byTarget.entries()].map(([courseCode, entry]) => ({
    courseCode,
    requires: entry.requires,
    ...(entry.notes.length > 0 ? { note: entry.notes.join("；") } : {}),
  }));
}

export function listRestrictions(
  rules: readonly StoredPrerequisiteRule[],
): StoredPrerequisiteRule[] {
  return rules.filter((rule) => rule.ruleType === "restriction");
}

// ---------------------------------------------------------------------------
// 匯入（目前沒有來源，介面先備好）
// ---------------------------------------------------------------------------

export type PrerequisiteImportInput = {
  scope: string;
  sourceUrl: string;
  /** 核對的人。空字串不接受 —— 無人負責的規則不該被當成正式規則。 */
  reviewedBy: string;
  reviewedAt?: string;
  rules: Array<{
    targetCourseCode: string;
    requiredCourseCode: string;
    ruleType: PrerequisiteRuleType;
    effectiveYear?: string | null;
    note?: string | null;
  }>;
};

export function importPrerequisiteRules(
  input: PrerequisiteImportInput,
  now = Date.now(),
): number {
  if (!input.reviewedBy.trim()) {
    throw new Error(
      "匯入先修規則必須填 reviewedBy：這份資料會決定學生能不能選課，必須有人負責核對。",
    );
  }
  if (!input.sourceUrl.trim()) {
    throw new Error("匯入先修規則必須填 sourceUrl。");
  }

  const timestamp = new Date(now).toISOString();
  const reviewedAt = input.reviewedAt ?? timestamp;

  database.exec("BEGIN");
  try {
    database
      .prepare("DELETE FROM prerequisite_rules WHERE scope = ?")
      .run(input.scope);

    const insert = database.prepare(
      `INSERT INTO prerequisite_rules
         (id, scope, target_course_code, required_course_code, rule_type,
          effective_year, source_url, reviewed_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const rule of input.rules) {
      insert.run(
        randomUUID(),
        input.scope,
        rule.targetCourseCode.toUpperCase(),
        rule.requiredCourseCode.toUpperCase(),
        rule.ruleType,
        rule.effectiveYear ?? null,
        input.sourceUrl,
        reviewedAt,
        rule.note ?? null,
      );
    }

    database
      .prepare(
        `INSERT INTO prerequisite_rule_imports
           (scope, source_url, reviewed_by, reviewed_at, rule_count, imported_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope) DO UPDATE SET
           source_url = excluded.source_url,
           reviewed_by = excluded.reviewed_by,
           reviewed_at = excluded.reviewed_at,
           rule_count = excluded.rule_count,
           imported_at = excluded.imported_at`,
      )
      .run(
        input.scope,
        input.sourceUrl,
        input.reviewedBy.trim(),
        reviewedAt,
        input.rules.length,
        timestamp,
      );

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }

  return input.rules.length;
}

/** 對外顯示用的一句話，說明這個範圍的先修資料處於什麼狀態。 */
export const RULES_UNAVAILABLE_MESSAGE =
  "系統沒有經核對的正式先修、擋修與限修規則，因此無法檢查這些條件。" +
  "方案中的每一門課都標為「先修尚待人工確認」—— 這不表示沒有先修條件，" +
  "而是表示系統查不到；請以系辦公告與選課系統的實際擋修結果為準。";
