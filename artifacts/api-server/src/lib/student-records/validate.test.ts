import assert from "node:assert/strict";
import test from "node:test";
import {
  interpretStatus,
  isUntakenRequirementRow,
  normalizeAcademicYear,
  normalizeCourseType,
  normalizeCredits,
  normalizeSemester,
  stripIdentifiers,
} from "./normalize";
import { scoreConfidence, validateRow, type RawRow } from "./validate";

function raw(overrides: Partial<RawRow> = {}): RawRow {
  return {
    academicYear: "114",
    semester: "1",
    courseCode: "TEST001",
    courseName: "測試課程",
    courseType: "系必",
    credits: "3",
    department: "本系",
    remark: "",
    status: { grade: 85, status: "passed", note: null },
    ...overrides,
  };
}

// --- 學年度與學期 ------------------------------------------------------

test("學年度接受多種寫法，超出合理範圍回 null", () => {
  assert.equal(normalizeAcademicYear("114"), "114");
  assert.equal(normalizeAcademicYear("114學年度"), "114");
  assert.equal(normalizeAcademicYear("1141"), "114", "年度學期連寫取前三碼");
  assert.equal(normalizeAcademicYear("5"), null);
  assert.equal(normalizeAcademicYear("2024"), null, "西元年不是民國學年度");
  assert.equal(normalizeAcademicYear(""), null);
});

test("學期辨識上下學期與暑修，不明代碼回 other", () => {
  assert.equal(normalizeSemester("1"), "1");
  assert.equal(normalizeSemester("2"), "2");
  assert.equal(normalizeSemester("3"), "summer");
  assert.equal(normalizeSemester("上"), "1");
  assert.equal(normalizeSemester("下學期"), "2");
  assert.equal(
    normalizeSemester("5"),
    "other",
    "報表的校際課程出現過 5，不得臆測成暑修",
  );
  assert.equal(normalizeSemester("第三學期"), null);
});

// --- 選別 --------------------------------------------------------------

test("選別能分出共同必修、通識、院必修與系必", () => {
  assert.equal(normalizeCourseType("共同必修"), "commonRequired");
  assert.equal(normalizeCourseType("共必"), "commonRequired");
  assert.equal(normalizeCourseType("通識"), "generalEducation");
  assert.equal(normalizeCourseType("院必修"), "collegeRequired");
  assert.equal(normalizeCourseType("系必"), "departmentRequired");
  assert.equal(normalizeCourseType("選"), "elective");
  assert.equal(normalizeCourseType("校際"), "interSchool");
});

test("必選修不會被當成普通選修", () => {
  assert.equal(
    normalizeCourseType("必選"),
    "requiredElective",
    "EEB221 電機專題的選別是「必選」，與「選」是不同條件",
  );
});

test("含「必」字的類別不會互相混淆", () => {
  // 若先判「必」字，共同必修與院必修都會落到系必，各類別學分就再也分不開
  assert.notEqual(normalizeCourseType("共同必修"), "departmentRequired");
  assert.notEqual(normalizeCourseType("院必修"), "departmentRequired");
});

test("選別欄缺漏回 unknown", () => {
  assert.equal(normalizeCourseType(""), "unknown");
  assert.equal(normalizeCourseType("—"), "unknown");
});

// --- 學分 --------------------------------------------------------------

test("學分允許 0，拒絕異常值", () => {
  assert.equal(normalizeCredits("3"), 3);
  assert.equal(normalizeCredits("0"), 0, "體育與服務學習是 0 學分必修");
  assert.equal(normalizeCredits("99"), null);
  assert.equal(normalizeCredits("無"), null);
});

// --- 修課狀態（得分＋分數＋說明三欄一起判）-----------------------------

test("通過與未過取數值成績", () => {
  assert.deepEqual(interpretStatus("通過", "85", ""), {
    grade: 85,
    status: "passed",
    note: null,
  });
  assert.deepEqual(interpretStatus("未過", "45", ""), {
    grade: 45,
    status: "failed",
    note: null,
  });
});

test("停修由說明欄判定，分數欄的 0 不是成績", () => {
  const result = interpretStatus("未過", "0", "停修");
  assert.equal(result.status, "withdrawn");
  assert.equal(result.grade, null, "停修不留成績，0 是報表的占位值");
});

/**
 * 這是最關鍵的一項。報表「得分」欄只有通過／未過兩個值，
 * 當期正在修的課是「未過」＋說明「未送成績」＋分數「*」。
 * 只看得分欄會把本學期所有課都報成未通過。
 */
test("未送成績是當期未結算，不是未通過", () => {
  const byRemark = interpretStatus("未過", "", "未送成績");
  assert.equal(byRemark.status, "inProgress");

  const byAsterisk = interpretStatus("未過", "*", "");
  assert.equal(byAsterisk.status, "inProgress");
  assert.equal(byAsterisk.grade, null);
});

test("應過而未過仍是未通過", () => {
  assert.equal(interpretStatus("未過", "51", "應過而未過").status, "failed");
});

test("說明欄有重修紀錄時留下提醒", () => {
  const result = interpretStatus("未過", "37", "1141 重修 (63)");
  assert.equal(result.status, "failed");
  assert.ok(result.note?.includes("重修"));
});

test("抵免視為通過但附採計提醒", () => {
  const result = interpretStatus("通過", "", "抵免");
  assert.equal(result.status, "passed");
  assert.ok(result.note?.includes("系辦"));
});

test("得分欄無法辨識時不臆測成通過或未通過", () => {
  const result = interpretStatus("???", "80", "");
  assert.equal(result.status, "inProgress");
  assert.ok(result.note?.includes("無法辨識"));
});

test("超出 0～100 的分數不被採信", () => {
  assert.equal(interpretStatus("通過", "150", "").grade, null);
});

// --- 必修未修列 --------------------------------------------------------

test("必修未修列由分數欄的 # 或說明欄判別", () => {
  assert.equal(isUntakenRequirementRow("#", ""), true);
  assert.equal(isUntakenRequirementRow("", "必修未修"), true);
  assert.equal(isUntakenRequirementRow("85", ""), false);
  assert.equal(
    isUntakenRequirementRow("*", "未送成績"),
    false,
    "當期未結算不是必修未修",
  );
});

// --- 去識別化 ----------------------------------------------------------

test("去識別化移除姓名學號與信箱", () => {
  const cleaned = stripIdentifiers(
    "姓名：王小明 學號：s1234567 Email: test.user@example.edu.tw",
  );

  assert.ok(!cleaned.includes("王小明"));
  assert.ok(!cleaned.includes("s1234567"));
  assert.ok(!cleaned.includes("test.user@example.edu.tw"));
  assert.ok(cleaned.includes("[已移除]"));
});

test("去識別化移除報表頁首無標籤的七碼學號", () => {
  const cleaned = stripIdentifiers("畢業資格審查個人詳細報表 1234567 王小明");
  assert.ok(!cleaned.includes("1234567"));
});

test("去識別化不會誤刪課程資料", () => {
  const cleaned = stripIdentifiers("114 1 TEST001 電路學 系必 3 85");
  assert.ok(cleaned.includes("TEST001"));
  assert.ok(cleaned.includes("電路學"));
  assert.ok(cleaned.includes("85"));
});

// --- 列驗證 ------------------------------------------------------------

test("完整的一列通過驗證且沒有警告", () => {
  const { record, warnings } = validateRow(1, raw());

  assert.ok(record);
  assert.equal(record.academicYear, "114");
  assert.equal(record.courseType, "departmentRequired");
  assert.equal(record.status, "passed");
  assert.equal(record.grade, 85);
  assert.deepEqual(warnings, []);
});

test("必要欄位缺漏時退回 null 並說明哪個欄位", () => {
  for (const [field, override] of [
    ["academicYear", { academicYear: "" }],
    ["semester", { semester: "第三學期" }],
    ["courseCode", { courseCode: "!!" }],
    ["courseName", { courseName: "   " }],
    ["credits", { credits: "無" }],
  ] as Array<[string, Partial<RawRow>]>) {
    const { record, warnings } = validateRow(7, raw(override));
    assert.equal(record, null, `${field} 無法辨識時不得產生紀錄`);
    assert.equal(warnings[0]?.row, 7, "警告要帶原始列序");
    assert.equal(warnings[0]?.field, field);
  }
});

test("選別無法辨識仍收下該列，但標記 unknown 並警告", () => {
  const { record, warnings } = validateRow(3, raw({ courseType: "—" }));

  assert.ok(record);
  assert.equal(record.courseType, "unknown");
  assert.ok(warnings.some((item) => item.field === "courseType"));
});

test("不明學期代碼收下該列但留下警告", () => {
  const { record, warnings } = validateRow(5, raw({ semester: "5" }));

  assert.ok(record);
  assert.equal(record.semester, "other");
  assert.ok(warnings.some((item) => item.field === "semester"));
});

test("解析器算出的狀態說明會成為該列警告", () => {
  const { warnings } = validateRow(9, raw({
    status: { grade: null, status: "inProgress", note: "成績欄為空" },
  }));

  assert.ok(warnings.some((item) => item.field === "status"));
});

test("系所欄的 -- 正規化成 null", () => {
  assert.equal(validateRow(1, raw({ department: "--" })).record?.department, null);
  assert.equal(validateRow(1, raw({ department: "本系" })).record?.department, "本系");
});

// --- 信心分數 ----------------------------------------------------------

test("信心分數只把完全乾淨的列算進分子", () => {
  assert.equal(scoreConfidence({ acceptedRows: 10, cleanRows: 10, unparsedRows: 0 }), 1);
  assert.equal(scoreConfidence({ acceptedRows: 10, cleanRows: 8, unparsedRows: 0 }), 0.8);
  assert.equal(
    scoreConfidence({ acceptedRows: 8, cleanRows: 8, unparsedRows: 2 }),
    0.8,
    "無法解析的列要計入分母",
  );
});

test("一列都沒偵測到時信心為 0，不是 1", () => {
  assert.equal(
    scoreConfidence({ acceptedRows: 0, cleanRows: 0, unparsedRows: 0 }),
    0,
    "空結果通常表示版型不符，不是解析完美",
  );
});
