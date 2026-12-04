/**
 * 個人 RAG 的測試。
 *
 * 鎖住的是三件會直接影響學生的事，不是分數怎麼算：
 *
 *   1. 隱私：問通識學分的時候，四年的修課紀錄不會被送出去。
 *      這是把「不得揭露無關資料」從提示詞變成資料流事實的那一步，
 *      所以要有測試，不然它隨時會退回成一句願望。
 *   2. 可用性：學生用課名問，不是用課號問。
 *   3. 數字：差額必須在這裡算完。生成階段的驗證器只放行來源文字出現過的
 *      數字，所以「10」「6」給模型讓它自己減出「4」會讓整份草稿作廢。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { summarizeCredits } from "./calculate";
import {
  buildPersonalChunks,
  normalizeForMatch,
  renderPersonalChunks,
  retrievePersonalChunks,
  type PersonalChunk,
} from "./personal-index";
import type { CourseRecord, StudentAcademicProfile } from "./types";

function course(overrides: Partial<CourseRecord> = {}): CourseRecord {
  return {
    academicYear: "112",
    semester: "1",
    courseCode: "EEB102",
    courseName: "電路學",
    courseType: "departmentRequired",
    credits: 3,
    grade: 88,
    status: "passed",
    department: "本系",
    remark: null,
    ...overrides,
  };
}

function profile(
  overrides: Partial<StudentAcademicProfile> = {},
): StudentAcademicProfile {
  return {
    program: "元智大學電機工程學系乙組",
    entryYear: "114",
    records: [course()],
    untakenRequirements: [],
    auditFindings: [],
    officialEarnedCredits: null,
    officialTotalRequired: 128,
    confirmedAt: new Date().toISOString(),
    warnings: [],
    ...overrides,
  };
}

function chunksFor(input: StudentAcademicProfile): PersonalChunk[] {
  return buildPersonalChunks(input, summarizeCredits(input));
}

/** 典型的多學期資料：第一學期電路學，第二學期通識與一門被當掉的課。 */
function multiSemesterProfile(): StudentAcademicProfile {
  return profile({
    records: [
      course(),
      course({
        academicYear: "112",
        semester: "2",
        courseCode: "GE1234",
        courseName: "音樂與生活",
        courseType: "generalEducation",
        credits: 2,
      }),
      course({
        academicYear: "112",
        semester: "2",
        courseCode: "EEB110",
        courseName: "工程數學",
        credits: 3,
        status: "failed",
        grade: null,
      }),
      course({
        academicYear: "113",
        semester: "1",
        courseCode: "EEB211",
        courseName: "電子學",
        credits: 3,
        status: "withdrawn",
        grade: null,
      }),
    ],
  });
}

// --- 片段的組成 --------------------------------------------------------

test("總覽與待確認事項會被釘住，每次回答都附上", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const pinned = chunks.filter((chunk) => chunk.pinned);

  assert.ok(
    pinned.some((chunk) => chunk.kind === "overview"),
    "總覽要釘住：答案得對上是哪一屆的規定",
  );
  assert.ok(
    pinned.some((chunk) => chunk.kind === "manual"),
    "資料限制要釘住，否則只在剛好問到時才說出來",
  );
  assert.equal(chunks[0]?.id, "MY-RECORD#1", "#1 固定是總覽");
});

test("每個片段都有唯一的引用編號", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const ids = chunks.map((chunk) => chunk.id);

  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^MY-RECORD#\d+$/.test(id)));
});

test("差額在片段裡算完，不讓模型自己減", () => {
  // 114 入學：通識教育規定 10 學分。只修了 2，差額應該是 8。
  const chunks = chunksFor(multiSemesterProfile());
  const general = chunks.find((chunk) => chunk.title.startsWith("通識教育"));

  assert.ok(general, "應該有通識教育的片段");
  assert.ok(general.text.includes("已取得：2 學分"));
  assert.ok(general.text.includes("規定額度：10 學分"));
  assert.ok(
    general.text.includes("差額：8 學分"),
    "差額要是算好的字面數字，生成階段的數字驗證器才放行",
  );
});

test("入學年度未知時不假設任何規定額度", () => {
  const chunks = chunksFor(profile({ entryYear: null }));
  const overview = chunks[0]!;

  assert.ok(overview.text.includes("入學年度：未知"));
  assert.ok(
    overview.text.includes("不得代為假設"),
    "112～115 的必修學分不同，挑一個當通用答案就是斷言未驗證的事實",
  );
  assert.ok(
    overview.text.includes("無法對應畢業總學分規定"),
    "要明說對應不上，而不是安靜地不提",
  );
  assert.ok(
    !overview.text.includes("總學分差額"),
    "沒有年度就算不出差額，不能給一個看起來很確定的數字",
  );
  assert.ok(
    overview.text.includes("報表註記的最低畢業學分：128"),
    "報表自己寫的數字可以照抄 —— 那不是我們的假設，是他上傳的內容",
  );

  const categories = chunks.filter((chunk) => chunk.kind === "category");
  assert.ok(
    categories.every((chunk) => !chunk.text.includes("差額：")),
    "年度不明就算不出差額，不能給一個看起來很確定的數字",
  );
});

test("數值成績與「說明」欄原文都不進片段", () => {
  const chunks = chunksFor(
    profile({
      records: [course({ grade: 93, remark: "重修；原始分數 58" })],
    }),
  );
  const all = renderPersonalChunks(chunks);

  assert.ok(!all.includes("93"), "數值成績是對外承諾排除的那一項");
  assert.ok(!all.includes("58"));
  assert.ok(
    !all.includes("原始分數"),
    "說明欄是 PDF 原文，內容不受控，狀態已由解析器正規化",
  );
  assert.ok(all.includes("電路學"), "課名要在，學生是用課名問的");
});

test("學校審查結論被標明權威性高於本系統計算", () => {
  const chunks = chunksFor(
    profile({
      auditFindings: [
        {
          category: "通識教育",
          courseCode: null,
          courseName: null,
          credits: 2,
          description: "通識跨域任一領域 2 學分未達成",
        },
      ],
    }),
  );
  const audit = chunks.find((chunk) => chunk.kind === "audit");

  assert.ok(audit);
  assert.ok(audit.text.includes("以這裡為準"));
  assert.ok(audit.text.includes("通識跨域任一領域 2 學分未達成"));
});

test("對帳不一致時片段會說出來，而不是照樣報差額", () => {
  const chunks = chunksFor(
    profile({
      records: [course()],
      // 本系統只看到 3 學分，報表說 50 —— 解析一定漏了。
      officialEarnedCredits: 50,
    }),
  );
  const overview = chunks[0]!;

  assert.ok(overview.text.includes("對帳結果：不一致"));
  assert.ok(
    overview.text.includes("不可信"),
    "對不上的時候差額數字沒有意義，必須讓學生知道",
  );
});

// --- 檢索 -------------------------------------------------------------

test("用課名問得到那個學期的紀錄", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const { chunks: picked } = retrievePersonalChunks("我修過電路學了嗎", chunks);
  const text = renderPersonalChunks(picked);

  assert.ok(text.includes("電路學"));
  assert.ok(text.includes("112 學年度上學期"));
});

test("用課號問也找得到", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const text = renderPersonalChunks(
    retrievePersonalChunks("EEB110 的狀況", chunks).chunks,
  );

  assert.ok(text.includes("EEB110"));
});

/**
 * 修課紀錄採全有或全無，這兩個測試是那個決定的理由。
 *
 * 給一半的修課史比完全不給更糟：模型看不出自己手上是不是全部，於是
 * 「你沒修過這門課」與「這次沒查到」會混成同一句話，而這兩句對學生的
 * 意思正好相反 —— 一個是去修，一個是別白修第二次。
 */
test("問到修課史時，全部學期都會給，模型才有資格說沒修過", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const result = retrievePersonalChunks("我修過電路學了嗎", chunks);
  const semesterTotal = chunks.filter((chunk) => chunk.kind === "semester").length;

  assert.equal(result.historyComplete, true);
  assert.equal(
    result.chunks.filter((chunk) => chunk.kind === "semester").length,
    semesterTotal,
    "不能只給命中的那一個學期",
  );
  // 問的是電路學，但電子學也在裡面 —— 這是刻意的：有完整歷史才能回答否定。
  assert.ok(renderPersonalChunks(result.chunks).includes("電子學"));
});

test("沒問到修課史時 historyComplete 為 false，不得判斷修過沒修過", () => {
  const chunks = chunksFor(multiSemesterProfile());

  for (const question of ["我通識還差幾學分", "幫我看一下"]) {
    const result = retrievePersonalChunks(question, chunks);
    assert.equal(result.historyComplete, false, question);
    assert.equal(
      result.chunks.filter((chunk) => chunk.kind === "semester").length,
      0,
      question,
    );
  }
});

test("全形課號也比得到", () => {
  const chunks = chunksFor(multiSemesterProfile());
  // 從 Portal 複製貼上常常是全形。
  const text = renderPersonalChunks(
    retrievePersonalChunks("ＥＥＢ１０２ 我修過嗎", chunks).chunks,
  );

  assert.ok(text.includes("電路學"));
});

test("學生寫的簡稱也比得到對應的類別", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const { chunks: picked } = retrievePersonalChunks("通識還差幾學分", chunks);

  // 只用正式名稱「通識教育」當關鍵詞的話，這個問題一個類別都比不到，
  // 六個類別會拿到相同的意圖分數 —— 排序失去意義。
  assert.equal(
    picked.find((chunk) => chunk.kind === "category")?.title,
    "通識教育學分",
    "通識該排在所有類別的最前面，不是跟其他五個同分",
  );
});

test("問通識學分時，四年的修課紀錄不會被送出去", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const { chunks: picked } = retrievePersonalChunks(
    "我通識還差幾學分",
    chunks,
  );

  assert.ok(
    picked.some((chunk) => chunk.title.startsWith("通識教育")),
    "該給的要給",
  );
  assert.equal(
    picked.filter((chunk) => chunk.kind === "semester").length,
    0,
    "這才是這一層存在的理由：無關的紀錄不只是不顯示，是根本沒送出去",
  );
  const text = renderPersonalChunks(picked);
  assert.ok(!text.includes("電子學"));
  assert.ok(!text.includes("音樂與生活"));
});

test("問被當掉的課會拿到未通過與停修的片段", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const text = renderPersonalChunks(
    retrievePersonalChunks("我有哪幾科被當要重修", chunks).chunks,
  );

  assert.ok(text.includes("EEB110"), "未通過的課號");
  assert.ok(text.includes("EEB211"), "停修的課號");
});

test("沒有命中關鍵詞時改用畢業進度視角，但不給逐學期紀錄", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const result = retrievePersonalChunks("幫我看一下", chunks);

  assert.equal(result.usedFallback, true);
  assert.ok(result.chunks.length > 1, "不是什麼都不給");
  assert.equal(
    result.chunks.filter((chunk) => chunk.kind === "semester").length,
    0,
    "最細、最敏感的那一層不在預設視角裡",
  );
});

test("釘住的片段在任何情況下都會出現", () => {
  const chunks = chunksFor(multiSemesterProfile());
  for (const question of ["我修過電路學嗎", "通識還差幾學分", "幫我看一下", ""]) {
    const { chunks: picked } = retrievePersonalChunks(question, chunks);
    assert.ok(
      picked.some((chunk) => chunk.kind === "overview"),
      `總覽在「${question}」時消失了`,
    );
  }
});

test("片段數量上限只約束非修課紀錄的部分", () => {
  const chunks = chunksFor(multiSemesterProfile());
  const limit = 2;
  const { chunks: picked } = retrievePersonalChunks(
    "學分 通識 必修 停修 修過 畢業",
    chunks,
    limit,
  );

  const capped = picked.filter(
    (chunk) => !chunk.pinned && chunk.kind !== "semester",
  );
  assert.equal(capped.length, limit, "可截斷的部分受上限約束");
  assert.ok(
    picked.some((chunk) => chunk.pinned),
    "釘住的片段不受上限影響",
  );
  assert.equal(
    picked.filter((chunk) => chunk.kind === "semester").length,
    chunks.filter((chunk) => chunk.kind === "semester").length,
    "修課紀錄也不受上限影響 —— 它只能全給或全不給",
  );
});

test("正規化會處理全形與空白", () => {
  assert.equal(normalizeForMatch("ｅｅｂ１０２"), "EEB102");
  assert.equal(normalizeForMatch(" eeb 102 "), "EEB102");
});
