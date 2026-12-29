/**
 * 伺服器端的使用者可見字串。
 *
 * 為什麼後端需要這個：有很大一部分回答不是模型寫的，是程式用樣板拼出來的
 * —— 開課查詢的「共 21 門、133 個班別」、無依據回答的前後警語、後續查詢
 * 按鈕的文字。這些切語言時模型幫不上忙，必須逐句備兩份。
 *
 * 原則：
 * 1. 學分數、課號、條號、學期代碼、官方文件名稱一律不翻譯，兩種語言共用。
 *    學生會拿這些字串去跟系辦或 Portal 核對，翻掉就對不上了。
 * 2. 只放「一定會顯示給使用者」的字串。錯誤記錄、trace 標題留在中文，
 *    那是給維運看的。
 * 3. 有參數的字串寫成函式，不要在呼叫端拼接 —— 中英文的語序不一樣。
 */
import { DEFAULT_LANGUAGE, type Language } from "./auth";

type Entry<Arguments extends unknown[] = []> = Record<
  Language,
  Arguments extends [] ? string : (...args: Arguments) => string
>;

const text = <const T extends Entry>(value: T) => value;
const fn = <Arguments extends unknown[]>(value: Entry<Arguments>) => value;

export const STRINGS = {
  /** 有依據的回答結尾。 */
  groundingFooter: text({
    "zh-TW": "提醒：這是規章資料的初步整理，正式認定仍以教務處為準。",
    en: "Note: this is a first pass over the regulations. The Office of Academic Affairs makes the formal determination.",
  }),

  /** 問題不屬於校務查詢。 */
  offtopicNotice: text({
    "zh-TW": "先說明：這題不屬於校內規章查詢，以下是一般性回答。",
    en: "First, a note: this is not a campus regulation question, so the answer below is general.",
  }),
  offtopicFooter: text({
    "zh-TW": "以上內容未經規章核對。若涉及校內規定，請以系辦或教務處的正式說明為準。",
    en: "Nothing above was checked against the regulations. For anything involving campus rules, rely on the department office or the Office of Academic Affairs.",
  }),

  /** 是校務問題，但知識庫沒有可引用的條文 —— 最需要講清楚的一種。 */
  campusMissNotice: text({
    "zh-TW":
      "先說明：RAG 檢索在校內規章裡沒有找到這題的正規解答。以下是語言模型依一般認知給的回答，未經 RAG 確認。",
    en: "First, a note: retrieval found no citable article in the campus regulations for this question. The answer below is the language model's general knowledge and has not been confirmed against any regulation.",
  }),
  campusMissFooter: text({
    "zh-TW":
      "以上沒有校內條文依據，講的是一般常見做法，可能與元智大學的實際規定不同。" +
      "學分、期限、申請流程與金額請以系辦或教務處的正式說明為準，不要只依這段話行動。",
    en:
      "None of the above rests on a campus regulation; it describes common practice, which may differ from what Yuan Ze University actually requires. " +
      "For credits, deadlines, application procedures and amounts, rely on the department office or the Office of Academic Affairs — do not act on this answer alone.",
  }),

  /** 即時名額：公開查詢拿不到，說明為什麼而不是猜。 */
  capacityUnavailable: text({
    "zh-TW": "公開課程查詢沒有提供選課人數與人數上限，因此無法確認目前剩餘名額。請至當期個人 Portal 查詢。",
    en: "The public course search does not publish enrolment counts or caps, so the number of remaining places cannot be confirmed. Check your personal Portal for the current semester.",
  }),

  /** 回答下方帶了後續查詢按鈕時的引導句。 */
  followUpPrompt: text({
    "zh-TW": "需要我接著查下面其中一項嗎？",
    en: "Want me to look up one of these next?",
  }),
  followUpPromptShort: text({
    "zh-TW": "想接著查看哪一項？",
    en: "Which would you like to look at next?",
  }),

  // -- 開課查詢 ------------------------------------------------------------
  // 門數與班別數是學生會拿去跟 Portal 對的數字，所以數字本身與學期代碼
  // （115-2）在兩種語言裡長得一樣。

  offeringCount: fn<[semester: string, scope: string, filters: string[], courses: number, sections: number]>({
    "zh-TW": (semester, scope, filters, courses, sections) =>
      `${semester} 公開開課清單的${scope}${filters.length ? `（${filters.join("、")}）` : ""}` +
      `共 ${courses} 門、${sections} 個班別。`,
    en: (semester, scope, filters, courses, sections) =>
      `The ${semester} public course list has ${courses} course${courses === 1 ? "" : "s"} ` +
      `(${sections} section${sections === 1 ? "" : "s"}) under ${scope}` +
      `${filters.length ? ` — filtered by ${filters.join(", ")}` : ""}.`,
  }),
  offeringCountMilitary: fn<[semester: string, courses: number, sections: number]>({
    "zh-TW": (semester, courses, sections) =>
      `${semester} 公開開課清單有 ${courses} 門軍訓選修、${sections} 個班別。`,
    en: (semester, courses, sections) =>
      `The ${semester} public course list has ${courses} military training elective${courses === 1 ? "" : "s"} ` +
      `(${sections} section${sections === 1 ? "" : "s"}).`,
  }),
  offeringNone: fn<[semester: string, scope: string]>({
    "zh-TW": (semester, scope) => `在已收錄的 ${semester} 開課資料中，暫未查到${scope}的班別。`,
    en: (semester, scope) => `No ${scope} sections were found in the ${semester} course data on file.`,
  }),
  offeringPartial: text({
    "zh-TW": "以下是部分課程。",
    en: "Here are some of them.",
  }),
  offeringRecommendationBasis: text({
    "zh-TW": "先列出可查的選項供你比較。開課清單沒有各班的難度評比，你可以再告訴我想看的主題或可上的時段。",
    en: "Here are options from the course listings. The listings do not rate difficulty. Tell me what topics or meeting times you prefer to narrow them down.",
  }),
  offeringSchedulePreview: fn<[visible: number]>({
    "zh-TW": (visible) => `先列出 ${visible} 個班別，可依星期縮小範圍。`,
    en: (visible) => `Showing ${visible} sections first — narrow it down by weekday if you like.`,
  }),
  offeringCreditsFilter: fn<[credits: string]>({
    "zh-TW": (credits) => `${credits} 學分`,
    en: (credits) => `${credits} credit${credits === "1" ? "" : "s"}`,
  }),
  offeringCreditsUnknown: fn<[count: number, sections: string]>({
    "zh-TW": (count, sections) => `另有 ${count} 個班別的學分公開清單未取得，未計入本次篩選（${sections}）。`,
    en: (count, sections) =>
      `${count} section(s) have no credit value in the public listing and are excluded from this filter (${sections}).`,
  }),
  offeringGradeUnsupported: text({
    "zh-TW": "年級我沒有當成條件：這份公開清單沒有開課年級，選課資格也要看該入學年度的科目表，我無法從這裡判斷。",
    en: "I did not filter by year: the public listing has no course year, and eligibility depends on the curriculum for your entry year.",
  }),
  offeringCodePrefix: fn<[prefix: string]>({
    "zh-TW": (prefix) => `課號 ${prefix} 開頭`,
    en: (prefix) => `course codes starting with ${prefix}`,
  }),
  offeringConfirmStatedTime: fn<[days: string]>({
    "zh-TW": (days) =>
      `你提到${days}有其他安排。要避開整個${days}，還是只避開哪幾節？例：「${days}第 6 到第 8 節沒空」。`,
    en: (days) =>
      `You mentioned other commitments on ${days}. Should I exclude all of ${days}, or only certain periods? ` +
      `For example: "no classes on ${days} periods 6 to 8".`,
  }),
  offeringConfirmTime: text({
    "zh-TW": "請確認能上或不能上的星期與節次。節次請填第 1 至第 14 節。例：「避開星期一，星期三第 6 到第 8 節沒空」。",
    en: 'Please confirm which weekdays and periods to include or exclude. Use periods 1 through 14.',
  }),
  offeringUnknownSchedule: fn<[count: number, sections: string]>({
    "zh-TW": (count, sections) => `另有 ${count} 個班別的時段待確認，未計入符合結果（${sections}）。`,
    en: (count, sections) => `${count} section(s) have unconfirmed meeting times and are excluded from the matching results (${sections}).`,
  }),
  offeringScheduleNote: fn<[filtered: boolean]>({
    "zh-TW": (filtered) =>
      `星期與節次依公開時間代碼解讀。${filtered ? "時間未定的班別未納入本次篩選。" : ""}`,
    en: (filtered) =>
      `Weekdays and periods are decoded from the published time codes.${filtered ? " Sections with no scheduled time are excluded from this filter." : ""}`,
  }),
  offeringPortalNote: text({
    "zh-TW": "實際選課資格與即時名額請查 Portal。",
    en: "Check Portal for your actual eligibility and live seat counts.",
  }),
  offeringOfferSchedule: fn<[subject: string, semester: string]>({
    "zh-TW": (subject, semester) =>
      `想把${subject}排進 ${semester} 的課表嗎？我可以先列出各班的上課時段，方便你核對衝堂。`,
    en: (subject, semester) =>
      `Want to fit ${subject} into your ${semester} timetable? I can list each section's meeting times so you can check for clashes.`,
  }),
  offeringPickCategory: fn<[categories: string[], semester: string]>({
    "zh-TW": (categories, semester) =>
      `你提到${categories.join("和")}。想先看 ${semester} 的哪一類？`,
    en: (categories, semester) =>
      `You mentioned ${categories.join(" and ")}. Which one should I look at first for ${semester}?`,
  }),
  offeringScopePrompt: fn<[semester: string, categories: string[]]>({
    "zh-TW": (semester, categories) =>
      `${semester} 已收錄${categories.join("、")}的開課資料。你想查哪一類？也可以直接輸入課名或課號。`,
    en: (semester, categories) =>
      `For ${semester} there is course data on file for ${categories.join(", ")}. Which one would you like? You can also just type a course name or code.`,
  }),
  offeringSemesterMissing: fn<[semester: string, hasOthers: boolean]>({
    "zh-TW": (semester, hasOthers) =>
      `目前尚未收錄 ${semester} 的開課清單。${hasOthers ? "要改查已收錄的學期嗎？" : ""}`,
    en: (semester, hasOthers) =>
      `There is no course list on file for ${semester} yet.${hasOthers ? " Would you like a semester that is on file?" : ""}`,
  }),
  offeringTitleMissing: fn<[semester: string, title: string, available: string[]]>({
    "zh-TW": (semester, title, available) =>
      `目前尚未收錄 ${semester} 的${title}。` +
      (available.length ? `目前可查詢 ${available.join("、")}。要改查已收錄的學期嗎？` : ""),
    en: (semester, title, available) =>
      `There is no ${title} on file for ${semester} yet.` +
      (available.length ? ` Available semesters: ${available.join(", ")}. Shall I switch to one of those?` : ""),
  }),
  offeringClassicsTitle: text({ "zh-TW": "經典選讀（FC003）開課資料", en: "A Guide to Classics (FC003) course list" }),
  queryFailedOutcome: text({ "zh-TW": "查詢服務暫時無法完成。", en: "The query service is temporarily unavailable." }),
  queryFailedAnswer: text({
    "zh-TW": "這次查詢沒有完成。你可以稍後重試，或先查看已收錄的開課資料。",
    en: "The query did not complete. Try again later or browse the course listings on file.",
  }),
  catalogFailedAnswer: text({
    "zh-TW": "開課資料暫時讀取失敗。請稍後重試，或到 Portal 查看。",
    en: "The course listings could not be loaded. Try again later or check Portal.",
  }),
  queryBrowseCourses: text({ "zh-TW": "查看已收錄的開課資料", en: "Browse course listings on file" }),
  offeringSuggestedSemester: fn<[semester: string]>({
    "zh-TW": (semester) => `你還沒指定學期，以下用已收錄的 ${semester} 開課資料回答。`,
    en: (semester) => `You did not specify a semester, so this uses the ${semester} listings on file.`,
  }),
  offeringClassicsRecommendation: text({
    "zh-TW": "可以從想讀的作品下手，這幾班的書目各有不同。",
    en: "Start with what you would like to read. These sections offer different readings.",
  }),
  offeringReadingList: fn<[books: string]>({ "zh-TW": (books) => `書目：${books}`, en: (books) => `Reading list: ${books}` }),
  offeringNoReadingList: text({ "zh-TW": "公開清單未列書目", en: "No reading list in the public listing" }),
  offeringSeniorPriority: text({ "zh-TW": "第一階段大四以上優先", en: "First round: priority for year 4 and above" }),
  offeringInternationalStudentsOnly: text({ "zh-TW": "限外國學生選課", en: "International students only" }),
  offeringClassicsCompare: text({
    "zh-TW": "要我列出全部班別的書目和時段，方便你一起比較嗎？也可以直接告訴我想看星期幾。",
    en: "Would you like all sections, reading lists, and meeting times to compare? You can also ask for a particular weekday.",
  }),

  // -- 開課查詢的按鈕 ------------------------------------------------------
  btnFullList: text({ "zh-TW": "查看完整清單", en: "See the full list" }),
  btnAllSchedules: text({ "zh-TW": "查看全部時段", en: "See all meeting times" }),
  btnAllClassicsSections: text({ "zh-TW": "比較全部班別和書目", en: "Compare all sections and reading lists" }),
  btnEnglishTaught: text({ "zh-TW": "查看英語授課", en: "English-taught only" }),
  btnClearFilters: text({ "zh-TW": "取消篩選", en: "Clear filters" }),
  btnScheduleFor: fn<[subject: string]>({
    "zh-TW": (subject) => `查看${subject}時段`,
    en: (subject) => `${subject} meeting times`,
  }),
  btnScheduleGeneric: text({ "zh-TW": "查看課程時段", en: "Course meeting times" }),
  btnWeekdayOnly: fn<[weekday: string]>({
    "zh-TW": (weekday) => `只看${weekday}`,
    en: (weekday) => `${weekday} only`,
  }),
  btnCategoryList: fn<[category: string]>({
    "zh-TW": (category) => `查${category}開課`,
    en: (category) => `${category} courses`,
  }),
  btnCategoryAction: fn<[category: string, action: string]>({
    "zh-TW": (category, action) => `查看${category}${action}`,
    en: (category, action) => `${category} — ${action}`,
  }),
  btnSemester: fn<[semester: string, subject: string]>({
    "zh-TW": (semester, subject) => `查 ${semester} ${subject}`,
    en: (semester, subject) => `${subject}, ${semester}`,
  }),

  // 三道檢索防護擋下問題時的說明。這幾句會進使用者看得到的工作卡片，
  // 不是只寫給開發者看的軌跡，所以要跟著語言走。
  guardRecordChange: text({
    "zh-TW": "要求修改正式學籍、成績或學分紀錄，超出本系統查詢範圍。",
    en: "This asks to alter official academic records, grades, or credits, which is outside what this system can do.",
  }),
  guardSemesterMissing: text({
    "zh-TW": "知識庫尚未收錄指定學期的開課資料。",
    en: "The knowledge base does not yet cover course offerings for that semester.",
  }),
  /** 引用的條文只適用特定學期時，附在回答末尾的提醒。 */
  citedSemesterScope: fn<[semesters: string]>({
    "zh-TW": (semesters) => `引用資料適用學期：${semesters}。其他學期的規定與開課資訊須另行確認。`,
    en: (semesters) => `The cited material applies to semester ${semesters}. Rules and offerings for other semesters need to be checked separately.`,
  }),
  guardEntryYearMissing: fn<[year: string]>({
    "zh-TW": (year) => `知識庫尚未收錄 ${year} 學年度入學適用的規定。`,
    en: (year) => `The knowledge base does not yet cover the rules that apply to students admitted in ${year}.`,
  }),
  guardDraftRejected: text({
    "zh-TW": "草稿未通過引用驗證，目前無法根據取回的資料確認這個回答。",
    en: "The draft did not pass citation validation. The retrieved sources could not confirm this answer.",
  }),
} as const;

/**
 * 取字串。語言未知或不支援時退回預設，不丟錯 —— 少一句翻譯不該讓整則回答失敗。
 */
export function t<Key extends keyof typeof STRINGS>(
  key: Key,
  language: Language = DEFAULT_LANGUAGE,
): (typeof STRINGS)[Key][Language] {
  const entry = STRINGS[key];
  return (entry[language] ?? entry[DEFAULT_LANGUAGE]) as (typeof STRINGS)[Key][Language];
}
