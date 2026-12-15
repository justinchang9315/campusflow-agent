/**
 * 候選課程產生與排序的測試。
 *
 * 分兩類，分得很清楚：
 *
 *   **排除**（excluded）—— 這些是對錯問題。已通過的課不能再被推薦，
 *   學生排除的時段不能被排進去。錯了會讓學生白修一門課或錯過實習。
 *
 *   **排序**（score）—— 這些是偏好問題，權重可以調。唯一不能動的是
 *   「學生自己指定的課排在系統判斷之前」。
 */
import "../test-env";

import assert from "node:assert/strict";
import test from "node:test";
import { importCatalog, listOfferings } from "../course-catalog/repository";
import {
  categoryToCourseType,
  computeCategoryGaps,
  generateCandidates,
  isProgramLabel,
  TAG_WEIGHTS,
} from "./candidates";
import { findRequirement } from "../student-records/graduation-requirements";
import {
  catalog,
  course,
  freshSemester,
  offering,
  preferences,
  profile,
  summaryOf,
} from "./test-fixtures";
import type { CatalogOffering } from "../course-catalog/types";
import type { StudentAcademicProfile } from "../student-records/types";

const NO_PREREQ = { rulesAvailable: false, checks: [] };

/** 匯入一份目錄並回傳可直接給 generateCandidates() 的 offerings。 */
function seed(offerings: CatalogOffering[]) {
  const semester = freshSemester();
  importCatalog(catalog(semester, offerings));
  return { semester, offerings: listOfferings(semester) };
}

function run(
  offerings: CatalogOffering[],
  student: StudentAcademicProfile,
  prefOverrides: Parameters<typeof preferences>[1] = {},
) {
  const seeded = seed(offerings);
  return generateCandidates({
    offerings: seeded.offerings,
    profile: student,
    summary: summaryOf(student),
    preferences: preferences(seeded.semester, prefOverrides),
    prerequisites: NO_PREREQ,
  });
}

// --- 選別對應 -----------------------------------------------------------

test("選別對應到修課類型，認不出來的回 null 而不是猜一個", () => {
  assert.equal(categoryToCourseType("系必修"), "departmentRequired");
  assert.equal(categoryToCourseType("必選修"), "requiredElective");
  assert.equal(categoryToCourseType("選修"), "elective");
  // 猜錯會讓某個類別的學分差額整個算錯。
  assert.equal(categoryToCourseType("體育"), null);
  assert.equal(categoryToCourseType(""), null);
});

// --- 類別差額 -----------------------------------------------------------

test("系必修差額用「基礎共同必修＋乙組必修」的合計", () => {
  // 成績單的選別欄只寫「系必」，這兩項分不開，所以只能給合計。
  const student = profile([
    course({ courseCode: "TST901", courseType: "departmentRequired", credits: 6 }),
  ]);
  const gaps = computeCategoryGaps(summaryOf(student));
  const dept = gaps.find((gap) => gap.courseType === "departmentRequired");
  const requirement = findRequirement("114");
  assert.ok(dept && requirement);
  assert.equal(
    dept.required,
    requirement.requiredBreakdown.eeFoundation +
      requirement.requiredBreakdown.groupRequired,
  );
  assert.equal(dept.earned, 6);
  assert.equal(dept.remaining, dept.required - 6);
  assert.match(dept.note ?? "", /無法分出/);
});

test("入學年度不在規定表裡時不給任何差額，而不是給 0", () => {
  const student = profile([], { entryYear: null });
  assert.deepEqual(computeCategoryGaps(summaryOf(student)), []);
});

test("已取得超過規定時差額是 0，不會變成負數", () => {
  const student = profile([
    course({ courseCode: "TST902", courseType: "elective", credits: 200 }),
  ]);
  const gaps = computeCategoryGaps(summaryOf(student));
  const elective = gaps.find((gap) => gap.courseType === "elective");
  assert.ok(elective);
  assert.equal(elective.remaining, 0);
});

// --- 排除 ---------------------------------------------------------------

test("已通過的課被排除，並說明重複修不會再採計", () => {
  const student = profile([
    course({ courseCode: "TST101", status: "passed", credits: 3 }),
  ]);
  const result = run([offering({ courseCode: "TST101" })], student);

  assert.equal(result.candidates.length, 0);
  assert.equal(result.excluded.length, 1);
  assert.equal(result.excluded[0]!.code, "ALREADY_COMPLETED");
  assert.match(result.excluded[0]!.reason, /不會再採計/);
});

test("本學期還在修的課被排除，理由是成績還沒出來", () => {
  // 這和「已通過」要分開：還在修的課如果最後沒過，下一份報表會把它
  // 變成未通過，那時才會以重修的身分被推薦。
  const student = profile([
    course({ courseCode: "TST101", status: "inProgress", grade: null }),
  ]);
  const result = run([offering({ courseCode: "TST101" })], student);

  assert.equal(result.candidates.length, 0);
  assert.equal(result.excluded[0]!.code, "IN_PROGRESS");
  assert.match(result.excluded[0]!.reason, /還在修/);
});

test("未通過的課不會被排除，而且帶重修標籤", () => {
  const student = profile([
    course({ courseCode: "TST101", status: "failed", grade: 40 }),
  ]);
  const result = run([offering({ courseCode: "TST101" })], student);

  assert.equal(result.candidates.length, 1);
  assert.ok(result.candidates[0]!.requirementTags.includes("RETAKE_FAILED"));
});

test("學生標明不想選的課被排除", () => {
  const result = run([offering({ courseCode: "TST101" })], profile(), {
    avoidedCourseCodes: ["TST101"],
  });
  assert.equal(result.candidates.length, 0);
  assert.equal(result.excluded[0]!.code, "AVOIDED");
});

test("排除整個星期時，那天的課不會進候選，而且說得出是哪個代碼", () => {
  const result = run(
    [
      offering({ courseCode: "TST101", scheduleCodes: ["502", "503"] }),
      offering({ courseCode: "TST102", scheduleCodes: ["102", "103"] }),
    ],
    profile(),
    { unavailableWeekdays: [5] },
  );

  assert.deepEqual(
    result.candidates.map((candidate) => candidate.courseCode),
    ["TST102"],
  );
  const removed = result.excluded.find((item) => item.courseCode === "TST101");
  assert.ok(removed);
  assert.equal(removed.code, "UNAVAILABLE_WEEKDAY");
  assert.match(removed.reason, /502/);
});

test("排除個別時段用原始代碼比對", () => {
  const result = run(
    [
      offering({ courseCode: "TST101", scheduleCodes: ["108"] }),
      offering({ courseCode: "TST102", scheduleCodes: ["109"] }),
    ],
    profile(),
    { unavailableSlots: ["108"] },
  );

  assert.deepEqual(
    result.candidates.map((candidate) => candidate.courseCode),
    ["TST102"],
  );
  assert.equal(result.excluded[0]!.code, "UNAVAILABLE_SLOT");
});

// --- 標籤 ---------------------------------------------------------------

test("報表的必修未修與審查未通過原因都會變成標籤", () => {
  const student = profile([], {
    untakenRequirements: [
      {
        courseCode: "TST101",
        courseName: "測試課程",
        courseType: "departmentRequired",
        credits: 3,
      },
    ],
    auditFindings: [
      {
        category: "系必修",
        courseCode: "TST102",
        courseName: "另一門",
        credits: 3,
        description: "尚未修習",
      },
    ],
  });

  const result = run(
    [offering({ courseCode: "TST101" }), offering({ courseCode: "TST102" })],
    student,
  );

  const byCode = new Map(
    result.candidates.map((candidate) => [candidate.courseCode, candidate]),
  );
  assert.ok(byCode.get("TST101")!.requirementTags.includes("UNTAKEN_REQUIRED"));
  assert.ok(byCode.get("TST102")!.requirementTags.includes("AUDIT_FINDING"));
});

test("必選修的理由寫明「要選課但不一定要及格」", () => {
  const result = run(
    [offering({ courseCode: "TST101", category: "必選修" })],
    profile(),
  );
  const candidate = result.candidates[0]!;
  assert.ok(candidate.requirementTags.includes("REQUIRED_ELECTIVE"));
  assert.ok(
    candidate.scoreReasons.some((reason) => reason.includes("不一定要及格")),
  );
});

test("英語授課不算學程標籤", () => {
  // 授課語言不是學程。把它算成學程會讓「這門課對學程有貢獻」變成假話。
  assert.equal(isProgramLabel("*英語授課"), false);
  assert.equal(isProgramLabel("*積體電路設計學程"), true);

  const result = run(
    [offering({ courseCode: "TST101", labels: ["*英語授課"] })],
    profile(),
  );
  assert.ok(!result.candidates[0]!.requirementTags.includes("PROGRAM_LABEL"));
});

test("學程方向比對的是選課訊息，而且分得出學程必修與學程選修", () => {
  // 學程歸屬是學校自己標在公開查詢補充資訊裡的，不需要從課名猜。
  // 猜課名的話「電磁學」會被算成高頻技術學程 —— 它確實是，但同樣含
  // 「電磁」的課不一定是，而這個差別決定學生以為自己的學程還差幾學分。
  const result = run(
    [
      offering({
        courseCode: "TST101",
        courseName: "數位通訊",
        details: ["選課訊息： 電信工程學程必修；"],
      }),
      offering({
        courseCode: "TST102",
        courseName: "微電腦系統",
        details: ["選課訊息： 電信工程學程選修；智慧資訊學程選修；"],
      }),
      offering({
        courseCode: "TST103",
        courseName: "太空科技應用",
        details: ["選課訊息： 太空與系統工程微學程選修；"],
      }),
    ],
    profile(),
    { careerGoals: ["telecom"] },
  );

  const byCode = new Map(
    result.candidates.map((candidate) => [candidate.courseCode, candidate]),
  );
  assert.ok(byCode.get("TST101")!.requirementTags.includes("PROGRAM_REQUIRED"));
  assert.ok(!byCode.get("TST101")!.requirementTags.includes("CAREER_MATCH"));
  assert.ok(byCode.get("TST102")!.requirementTags.includes("CAREER_MATCH"));
  assert.ok(!byCode.get("TST102")!.requirementTags.includes("PROGRAM_REQUIRED"));
  assert.ok(!byCode.get("TST103")!.requirementTags.includes("PROGRAM_REQUIRED"));
  assert.ok(!byCode.get("TST103")!.requirementTags.includes("CAREER_MATCH"));

  assert.ok(
    byCode
      .get("TST101")!
      .scoreReasons.some((reason) => reason.includes("電信工程學程必修")),
  );
  // 擋住學程的是必修那幾門，所以它要排在學程選修前面。
  assert.ok(byCode.get("TST101")!.score > byCode.get("TST102")!.score);
});

test("院級微學程不會被當成乙組的特色學程", () => {
  // 「物聯網「感知層」深耕跨域微學程必修」也含有「學程必修」四個字。
  // 只比後綴會讓學生以為這門課對他的特色學程有貢獻，然後少修一門。
  const result = run(
    [
      offering({
        courseCode: "TST101",
        details: ["選課訊息： 物聯網「感知層」深耕跨域微學程必修(4選1)；"],
      }),
    ],
    profile(),
    { careerGoals: ["telecom", "smart-info", "high-frequency"] },
  );

  assert.deepEqual(
    result.candidates[0]!.requirementTags.filter(
      (tag) => tag === "PROGRAM_REQUIRED" || tag === "CAREER_MATCH",
    ),
    [],
  );
});

test("研究所準備沒有學程標記，比對的是考科課名", () => {
  const result = run(
    [
      offering({ courseCode: "TST101", courseName: "工程數學（二）" }),
      offering({ courseCode: "TST102", courseName: "遊戲程式設計" }),
    ],
    profile(),
    { careerGoals: ["graduate-school"] },
  );

  const byCode = new Map(
    result.candidates.map((candidate) => [candidate.courseCode, candidate]),
  );
  assert.ok(byCode.get("TST101")!.requirementTags.includes("CAREER_MATCH"));
  assert.ok(!byCode.get("TST102")!.requirementTags.includes("CAREER_MATCH"));
  assert.ok(
    byCode.get("TST101")!.scoreReasons.some((reason) => reason.includes("考科")),
  );
});

// --- 不可自動排入 -------------------------------------------------------

test("學分不明的課仍然出現在候選清單，但不可自動排入", () => {
  // 不能直接丟掉：學生看不到它就無法判斷要不要自己加。
  // 也不能自動排：學分不明時總學分無法驗證，上限檢查就失效了。
  const result = run(
    [offering({ courseCode: "TST101", credits: null })],
    profile(),
  );
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.candidates[0]!.blockedReasons, ["CREDITS_UNKNOWN"]);
});

test("沒有時間代碼的課標成時間未知，但不會被擋住", () => {
  // 畢業專題沒有時間代碼，而它是畢業條件之一；擋掉等於讓規劃器
  // 無法安排必修。
  const result = run(
    [offering({ courseCode: "TST101", scheduleCodes: [] })],
    profile(),
  );
  assert.equal(result.candidates[0]!.scheduleUnknown, true);
  assert.deepEqual(result.candidates[0]!.blockedReasons, []);
});

// --- 排序 ---------------------------------------------------------------

test("學生指定的課拿到最高的單項權重", () => {
  // 這一層只保證「指定有被算進分數」，而且它是所有標籤裡最重的一項。
  //
  // 真正的保證不在這裡：幾個畢業急迫性標籤疊起來仍然可能加總超過 60，
  // 所以「指定的課一定會進方案」是由 planner.ts 的選課順序負責的
  // （見 planner.test.ts 的「學生指定的課一定會進方案」）。
  // 用加權去保證一件必須成立的事，本來就是錯的做法。
  const highest = Math.max(...Object.values(TAG_WEIGHTS));
  assert.equal(TAG_WEIGHTS.STUDENT_PREFERRED, highest);

  const result = run(
    [offering({ courseCode: "TST101", courseName: "我自己要修的" })],
    profile(),
    { preferredCourseCodes: ["TST101"] },
  );

  const candidate = result.candidates[0]!;
  assert.ok(candidate.requirementTags.includes("STUDENT_PREFERRED"));
  assert.ok(candidate.scoreReasons.some((reason) => reason.includes("必選")));
});

test("同一份輸入兩次得到完全相同的順序", () => {
  // 不可重現的排序會讓「剛剛不是這樣」永遠無法追查。
  const offerings = [
    offering({ courseCode: "TST103", courseName: "甲" }),
    offering({ courseCode: "TST101", courseName: "乙" }),
    offering({ courseCode: "TST102", courseName: "丙" }),
  ];
  const student = profile();
  const seeded = seed(offerings);
  const input = {
    offerings: seeded.offerings,
    profile: student,
    summary: summaryOf(student),
    preferences: preferences(seeded.semester),
    prerequisites: NO_PREREQ,
  };

  const first = generateCandidates(input).candidates.map((c) => c.offeringId);
  const second = generateCandidates(input).candidates.map((c) => c.offeringId);
  assert.deepEqual(first, second);
  // 同分時用課號排序，所以順序是可預測的。
  assert.deepEqual(
    first.map((id) => id.split(":")[1]),
    ["TST101", "TST102", "TST103"],
  );
});
