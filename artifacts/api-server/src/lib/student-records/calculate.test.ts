import assert from "node:assert/strict";
import test from "node:test";
import { checkPrerequisites, summarizeCredits, toLlmSummary } from "./calculate";
import { REQUIREMENTS } from "./graduation-requirements";
import type { CourseRecord, StudentAcademicProfile } from "./types";

/** 測試資料全部虛構，課號刻意用 TEST 前綴，避免與真實科目表混淆（§13）。 */
function course(overrides: Partial<CourseRecord> = {}): CourseRecord {
  return {
    academicYear: "114",
    semester: "1",
    courseCode: "TEST001",
    courseName: "測試課程",
    courseType: "departmentRequired",
    credits: 3,
    grade: 80,
    status: "passed",
    department: "本系",
    remark: null,
    ...overrides,
  };
}

function profile(
  records: CourseRecord[],
  overrides: Partial<StudentAcademicProfile> = {},
): StudentAcademicProfile {
  return {
    program: null,
    entryYear: "114",
    records,
    untakenRequirements: [],
    auditFindings: [],
    officialEarnedCredits: null,
    officialTotalRequired: null,
    confirmedAt: new Date("2026-11-16T00:00:00Z").toISOString(),
    warnings: [],
    ...overrides,
  };
}

// --- 知識庫數字漂移防線 -------------------------------------------------
// graduation-requirements.ts 是 knowledge/graduation-114.md 第二條的轉錄。
// 知識庫改了必修學分而這裡沒跟上時，這兩項要先失敗。

test("各年度必修細項相加等於必修總額", () => {
  for (const requirement of Object.values(REQUIREMENTS)) {
    const b = requirement.requiredBreakdown;
    const sum =
      b.commonRequired +
      b.generalEducation +
      b.collegeRequired +
      b.eeFoundation +
      b.groupRequired;
    assert.equal(
      sum,
      requirement.requiredCredits,
      `${requirement.entryYear} 入學：細項相加 ${sum} 不等於必修總額 ${requirement.requiredCredits}`,
    );
  }
});

test("各年度必修加選修等於畢業總學分", () => {
  for (const requirement of Object.values(REQUIREMENTS)) {
    assert.equal(
      requirement.requiredCredits + requirement.electiveCredits,
      requirement.totalCredits,
      `${requirement.entryYear} 入學：必修加選修不等於總學分`,
    );
  }
});

// --- §13.2 計算測試 ----------------------------------------------------

test("各類別學分依選別分別加總", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TESTC", courseType: "commonRequired", credits: 2 }),
      course({ courseCode: "TESTG", courseType: "generalEducation", credits: 2 }),
      course({ courseCode: "TESTO", courseType: "collegeRequired", credits: 2 }),
      course({ courseCode: "TESTD", courseType: "departmentRequired", credits: 3 }),
      course({ courseCode: "TESTE", courseType: "elective", credits: 3 }),
    ]),
  );

  assert.equal(summary.earnedCredits, 12);
  assert.equal(summary.earned.commonRequired, 2);
  assert.equal(summary.earned.generalEducation, 2);
  assert.equal(summary.earned.collegeRequired, 2);
  assert.equal(summary.earned.departmentRequired, 3);
  assert.equal(summary.earned.elective, 3);
});

test("停修與未通過不計入取得學分，但計入已修總學分", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TEST001", credits: 3, status: "passed" }),
      course({ courseCode: "TEST002", credits: 3, status: "failed", grade: 45 }),
      course({ courseCode: "TEST003", credits: 3, status: "withdrawn", grade: null }),
    ]),
  );

  assert.equal(summary.earnedCredits, 3, "只有通過的 3 學分算取得");
  assert.equal(summary.attemptedCredits, 9, "已修總學分含未通過與停修");
  assert.deepEqual(summary.failedCourseCodes, ["TEST002"]);
  assert.deepEqual(summary.withdrawnCourseCodes, ["TEST003"]);
});

test("重複修課只計一次學分", () => {
  const summary = summarizeCredits(
    profile([
      course({ academicYear: "113", credits: 3, status: "failed", grade: 40 }),
      course({ academicYear: "114", credits: 3, status: "passed", grade: 75 }),
    ]),
  );

  assert.equal(summary.earnedCredits, 3, "先不及格後及格只算一次");
  assert.deepEqual(summary.completedCourseCodes, ["TEST001"]);
  assert.deepEqual(summary.failedCourseCodes, [], "已重修通過的課不應再列為未通過");
  assert.deepEqual(summary.repeatedCourses, [
    { courseCode: "TEST001", attempts: 2, passed: true },
  ]);
});

test("停修後重修通過不列為停修", () => {
  const summary = summarizeCredits(
    profile([
      course({ academicYear: "113", status: "withdrawn", grade: null }),
      course({ academicYear: "114", status: "passed", grade: 70 }),
    ]),
  );

  assert.equal(summary.earnedCredits, 3);
  assert.deepEqual(summary.withdrawnCourseCodes, []);
});

/**
 * 真實報表的情形：EEB111 邏輯電路設計 112-2 以「選」修並停修，
 * 114-2 以「系必」修過。採計必須用通過那一次的選別。
 */
test("同一課號在不同學期掛不同選別時，採計通過那一次", () => {
  const summary = summarizeCredits(
    profile([
      course({
        academicYear: "112",
        semester: "2",
        courseType: "elective",
        status: "withdrawn",
        grade: null,
      }),
      course({
        academicYear: "114",
        semester: "2",
        courseType: "departmentRequired",
        status: "passed",
      }),
    ]),
  );

  assert.equal(summary.earned.departmentRequired, 3, "應計入通過時的系必");
  assert.equal(summary.earned.elective, 0, "不應計入先前停修時的選修");
});

test("同一課號有多筆通過會要求人工確認，不靜默合併", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TESTPE", academicYear: "113", semester: "1", credits: 0 }),
      course({ courseCode: "TESTPE", academicYear: "113", semester: "2", credits: 0 }),
    ]),
  );

  assert.ok(
    summary.requiresManualConfirmation.some((item) => item.includes("TESTPE")),
    "可重複採計課程必須提示人工確認",
  );
});

test("當期未結算的課只計入 inProgress，不計入已取得", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TEST001", credits: 3, status: "passed" }),
      course({ courseCode: "TEST002", credits: 3, status: "inProgress", grade: null }),
    ]),
  );

  assert.equal(summary.earnedCredits, 3);
  assert.equal(summary.inProgressCredits, 3);
});

test("unknown 選別計入總學分但不計入任何類別，並標記差額不精確", () => {
  const summary = summarizeCredits(
    profile([course({ courseType: "unknown", credits: 3 })]),
  );

  assert.equal(summary.earnedCredits, 3);
  assert.equal(summary.earned.unknown, 3);
  assert.equal(summary.earned.departmentRequired, 0);
  assert.ok(
    summary.requiresManualConfirmation.some((item) => item.includes("無法辨識")),
    "必須說明各類別差額不是精確值",
  );
});

test("必選修與校際課程計入選修，但各自留下採計提醒", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TESTRE", courseType: "requiredElective", credits: 2 }),
      course({ courseCode: "TESTIS", courseType: "interSchool", credits: 3 }),
    ]),
  );

  const electiveGap = summary.missingRequirements.find((item) =>
    item.startsWith("選修"),
  );
  assert.ok(electiveGap?.includes("已取得 5"), `必選修與校際應計入選修：${electiveGap}`);
  assert.ok(summary.requiresManualConfirmation.some((i) => i.includes("校際")));
  assert.ok(summary.requiresManualConfirmation.some((i) => i.includes("必選修")));
});

// --- 對帳 --------------------------------------------------------------

test("與報表累計欄一致時標記為相符", () => {
  const summary = summarizeCredits(
    profile([course({ credits: 3 })], { officialEarnedCredits: 3 }),
  );

  assert.equal(summary.reconciliation.matches, true);
  assert.equal(summary.reconciliation.difference, 0);
});

test("對帳不符時明確警告不要採信本系統的差額", () => {
  const summary = summarizeCredits(
    profile([course({ credits: 3 })], { officialEarnedCredits: 50 }),
  );

  assert.equal(summary.reconciliation.matches, false);
  assert.equal(summary.reconciliation.difference, -47);
  assert.ok(
    summary.requiresManualConfirmation[0]?.includes("對帳不符"),
    "對帳不符必須排在提醒的第一則",
  );
  assert.ok(summary.requiresManualConfirmation[0]?.includes("以報表為準"));
});

test("報表沒有累計欄時對帳結果是未知，不是相符", () => {
  const summary = summarizeCredits(profile([course({ credits: 3 })]));
  assert.equal(summary.reconciliation.matches, null);
});

test("總學分門檻以報表記載為優先", () => {
  const summary = summarizeCredits(
    profile([course({ credits: 3 })], { officialTotalRequired: 136 }),
  );

  assert.ok(
    summary.missingRequirements.some((item) => item.includes("136")),
    "報表寫 136 就該用 136，不是知識庫的 128",
  );
});

// --- 不同入學年度套用不同規定 ------------------------------------------

test("112 與 114 入學套用不同的系必修門檻", () => {
  const records = [course({ courseType: "departmentRequired", credits: 10 })];

  const gap112 = summarizeCredits(
    profile(records, { entryYear: "112" }),
  ).missingRequirements.join("\n");
  const gap114 = summarizeCredits(
    profile(records, { entryYear: "114" }),
  ).missingRequirements.join("\n");

  // 112：電機專業基礎 11 ＋ 乙組必修 25 ＝ 36
  assert.ok(gap112.includes("合計 36"), `112 應以 36 為系必門檻：${gap112}`);
  // 114：11 ＋ 27 ＝ 38
  assert.ok(gap114.includes("合計 38"), `114 應以 38 為系必門檻：${gap114}`);
});

test("未確認入學年度時不比對規定，而且明說原因", () => {
  const summary = summarizeCredits(profile([course()], { entryYear: null }));

  assert.deepEqual(summary.missingRequirements, [], "年度未知時不得產生差額數字");
  assert.ok(
    summary.requiresManualConfirmation.some((item) => item.includes("尚未確認入學年度")),
  );
});

test("涵蓋範圍外的入學年度不會被硬套規定", () => {
  const summary = summarizeCredits(profile([course()], { entryYear: "111" }));

  assert.deepEqual(summary.missingRequirements, []);
  assert.ok(summary.requiresManualConfirmation.some((item) => item.includes("111")));
});

test("115 入學額外的三擇一門檻會被列出", () => {
  const summary = summarizeCredits(profile([course()], { entryYear: "115" }));
  assert.ok(summary.requiresManualConfirmation.some((i) => i.includes("跨域學習")));
});

test("學分修滿也不宣稱可畢業，特色學程等門檻仍待確認", () => {
  const summary = summarizeCredits(
    profile([
      course({ courseCode: "TESTC", courseType: "commonRequired", credits: 17 }),
      course({ courseCode: "TESTG", courseType: "generalEducation", credits: 10 }),
      course({ courseCode: "TESTO", courseType: "collegeRequired", credits: 4 }),
      course({ courseCode: "TESTD", courseType: "departmentRequired", credits: 38 }),
      course({ courseCode: "TESTE", courseType: "elective", credits: 59 }),
    ]),
  );

  assert.deepEqual(summary.missingRequirements, [], "各類別都已達標");
  assert.ok(
    summary.requiresManualConfirmation.some((item) => item.includes("特色學程")),
    "即使沒有學分差額，仍必須提示學程等無法判定的門檻",
  );
});

test("報表自列的審查未通過原因會被標示為優先依據", () => {
  const summary = summarizeCredits(
    profile([course()], {
      auditFindings: [
        {
          category: "系必修",
          courseCode: "TESTX",
          courseName: "測試必修",
          credits: 3,
          description: "TESTX(1)3學分/測試必修",
        },
      ],
    }),
  );

  assert.ok(
    summary.requiresManualConfirmation.some((item) => item.includes("審查未通過原因")),
  );
});

// --- 先修條件 ----------------------------------------------------------

test("先修條件全部通過才算滿足", () => {
  const summary = summarizeCredits(
    profile([course({ courseCode: "TEST001" }), course({ courseCode: "TEST002" })]),
  );

  const checks = checkPrerequisites(summary, [
    { courseCode: "TEST900", requires: ["TEST001", "TEST002"] },
    { courseCode: "TEST901", requires: ["TEST001", "TEST003"] },
  ]);

  assert.equal(checks[0]!.satisfied, true);
  assert.deepEqual(checks[0]!.missing, []);
  assert.equal(checks[1]!.satisfied, false);
  assert.deepEqual(checks[1]!.missing, ["TEST003"]);
});

test("未通過的先修課不算滿足", () => {
  const summary = summarizeCredits(
    profile([course({ status: "failed", grade: 30 })]),
  );

  const checks = checkPrerequisites(summary, [
    { courseCode: "TEST900", requires: ["TEST001"] },
  ]);

  assert.equal(checks[0]!.satisfied, false);
  assert.deepEqual(checks[0]!.missing, ["TEST001"]);
});

test("沒有先修規則時回空陣列，不得推論成已滿足", () => {
  const summary = summarizeCredits(profile([course()]));
  assert.deepEqual(checkPrerequisites(summary, []), []);
});

// --- 送進 LLM 的摘要 ---------------------------------------------------

test("給 LLM 的摘要不含課名與數值成績", () => {
  const studentProfile = profile([
    course({ courseName: "機密課名", grade: 93 }),
  ]);
  const summary = summarizeCredits(studentProfile);

  const serialized = JSON.stringify(toLlmSummary(summary, studentProfile));
  assert.ok(!serialized.includes("機密課名"), "摘要不得包含課程名稱");
  assert.ok(!serialized.includes("93"), "摘要不得包含數值成績");
  assert.ok(serialized.includes("TEST001"), "課號仍需保留以比對先修條件");
});

test("摘要保留報表的審查結論與未修必修，那是「還缺什麼」的必要資訊", () => {
  const studentProfile = profile([course()], {
    auditFindings: [
      {
        category: "共同必修",
        courseCode: "TESTEL",
        courseName: "英語檢定",
        credits: 1,
        description: "TESTEL(1)1學分/英語檢定",
      },
    ],
    untakenRequirements: [
      {
        courseCode: "TESTST",
        courseName: "服務學習",
        courseType: "commonRequired",
        credits: 1,
      },
    ],
  });

  const serialized = JSON.stringify(
    toLlmSummary(summarizeCredits(studentProfile), studentProfile),
  );
  assert.ok(serialized.includes("英語檢定"));
  assert.ok(serialized.includes("服務學習"));
});
