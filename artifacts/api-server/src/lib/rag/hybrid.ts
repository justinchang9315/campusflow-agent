import type { ScoredChunk } from "./store";

type Alias = {
  /** 中文問法。 */
  zh: RegExp;
  /** 英文問法。沒填代表這組用語還沒有對應的英文說法。 */
  en?: RegExp;
  /** 補進問句的校務用語，中英文問句補的都是中文。 */
  terms: string;
};

/**
 * 校務用語對照。
 *
 * 知識庫全是中文，英文問句在向量與字面兩層都吃不到校內術語 —— 所以英文樣式
 * 命中後補的一樣是中文詞。擴展後的問句會同時送去取向量、以及切成 BM25 的
 * 詞彙，兩層因此一起受惠；少了這張表，英文問句等於只剩裸向量分數。
 */
const ALIASES: Alias[] = [
  {
    zh: /加簽|人工加選|加選單/,
    en: /\badd(?:ing)?\s+(?:a|an|the|this)?\s*(?:course|class|subject)\b|\bcourse\s+add\b|\bmanual(?:ly)?\s+add|\bforce[- ]?add|\badd\s+(?:request|slip|form)\b/i,
    terms: "選課問題處理申請 表單簽核 人工加選",
  },
  {
    zh: /滿班|人數滿|額滿|選不到/,
    en: /\b(?:class|course|section)\s+is\s+full\b|\bfull\s+(?:class|course|section)\b|\bwait\s?list(?:ed)?\b|\bno\s+(?:seats|spots|places|room)\b|\benrol?lment\s+(?:limit|cap)\b/i,
    terms: "滿班 選課人數上限 名額",
  },
  {
    zh: /退修|停修/,
    en: /\bwithdraw(?:al|ing)?\b|\bdrop\s+(?:a|an|the|this|my)?\s*(?:course|class)\b/i,
    terms: "停修 申請期限",
  },
  {
    zh: /抵免|抵學分/,
    en: /\bcredit\s+(?:transfer|waiver|exemption)\b|\btransfer\s+(?:my\s+)?credits?\b|\bwaive\s+(?:a|the|my)?\s*(?:course|credit|requirement)/i,
    terms: "學分抵免 註冊組",
  },
  {
    zh: /成績單|在學證明|畢業證書/,
    en: /\btranscript\b|\bdiploma\b|\b(?:enrol?lment|student)\s+certificate\b|\bcertificate\s+of\s+(?:enrol?lment|graduation|study)\b|\bproof\s+of\s+enrol?lment\b/i,
    terms: "註冊組 學籍",
  },
  {
    zh: /分機|電話|怎麼聯絡/,
    en: /\bcontact\s+(?:information|details|number)\b|\bphone\s+number\b|\bextension\s+(?:number|\d)|\bhow\s+(?:do|can)\s+i\s+(?:reach|contact)\b|\bwho\s+(?:do|should)\s+i\s+(?:ask|contact)\b/i,
    terms: "聯絡方式 行政窗口 分機",
  },
  {
    zh: /畢業.*學分|畢業學分|學分.*畢業/,
    en: /\bgraduat(?:e|ion|ing)\b[^.?!]{0,30}\bcredits?\b|\bcredits?\b[^.?!]{0,30}\bgraduat(?:e|ion|ing)\b|\bgraduation\s+requirements?\b/i,
    terms: "最低畢業學分 必選修 學分對照表",
  },
  {
    zh: /通識.*學分|通識.*幾分/,
    en: /\bgeneral\s+ed(?:ucation)?\b|\bge\s+credits?\b|\bliberal\s+(?:arts|education)\b/i,
    terms: "通識學分 共同必修 通識畢業最低學分",
  },
  {
    zh: /通識.*領域|四大領域|跨域通識|通識跨域/,
    en: /\bgeneral\s+education\s+domains?\b|\bfour\s+(?:major\s+)?domains?\b|\binterdisciplinary\b/i,
    terms: "通識四大領域 人文藝術 社會科學 自然科學 生命科學 通識跨域課程",
  },
  {
    zh: /經典選讀|經典導讀/,
    en: /\bclassics?\s+(?:reading|selection|course)\b|\bguide\s+to\s+(?:the\s+)?classics\b|\breading\s+(?:of\s+)?(?:the\s+)?classics\b/i,
    terms: "經典選讀 共同必修 學分歸屬",
  },
  {
    zh: /服務學習/,
    en: /\bservice[- ]learning\b/i,
    terms: "服務學習 共同必修",
  },
  {
    zh: /英文檢定|英檢|英文畢業門檻/,
    en: /\benglish\s+(?:proficiency|certification|certificate|test|exam|requirement|threshold)\b/i,
    terms: "英語檢定 外語 畢業條件",
  },
  {
    zh: /軍訓|國防/,
    en: /\bmilitary\s+training\b|\bnational\s+defen[cs]e\b/i,
    terms: "全民國防教育軍事訓練",
  },
  { zh: /大一/, en: /\bfreshman\b|\b(?:first|1st)[- ]year\b/i, terms: "1年級" },
  { zh: /大二/, en: /\bsophomore\b|\b(?:second|2nd)[- ]year\b/i, terms: "2年級" },
  { zh: /大三/, en: /\bjunior\b|\b(?:third|3rd)[- ]year\b/i, terms: "3年級" },
  { zh: /大四/, en: /\bsenior\b|\b(?:fourth|4th)[- ]year\b/i, terms: "4年級" },
];

export function normalizeQuery(text: string): string {
  return text.normalize("NFKC").trim();
}

export function requestedSemesters(question: string): Set<string> {
  const normalized = normalizeQuery(question);
  const semesters: string[] = [...(normalized.match(/\b\d{2,3}-[12]\b/g) ?? [])];
  for (const match of normalized.matchAll(/(\d{2,3})\s*學年(?:度)?\s*第?\s*([12一二])\s*學期/g)) {
    semesters.push(`${match[1]}-${/[1一]/.test(match[2]!) ? "1" : "2"}`);
  }
  return new Set(semesters);
}

/**
 * 問句指名的入學學年度。
 *
 * 和 requestedSemesters 分開：學期是「哪一次開課」，入學年度是「適用哪一屆」。
 * 共同必修科目表與畢業條件逐年改版，拿鄰近年度的數字回答會給出看起來有依據
 * 的錯誤學分數。
 */
export function requestedEntryYears(question: string): Set<string> {
  const normalized = normalizeQuery(question);
  const years = new Set<string>();
  for (const match of normalized.matchAll(/(\d{2,3})\s*學年(?:度)?\s*(?:入學|新生|的新生)/g)) years.add(match[1]!);
  for (const match of normalized.matchAll(/(?:入學年度|入學學年度)\s*[為是:：]?\s*(\d{2,3})/g)) years.add(match[1]!);
  // 「114 入學的畢業學分」：沒有「學年度」兩字，但後面緊接「入學」。
  for (const match of normalized.matchAll(/(?<![\d-])(\d{2,3})\s*入學/g)) years.add(match[1]!);
  // 英文問法。擋年度這件事對外籍生更要緊 —— 他們看不出回答裡的 115 是不是
  // 自己那屆。年份一律維持民國制：問句寫 116 就是 116，不做西元換算。
  // `(?!\s*[-–]\s*[12]\b)` 擋掉「enrolled in 115-2」這種其實在講學期的句子。
  for (const match of normalized.matchAll(
    /\b(?:admitted|enrolled|entered|matriculated|started)\s+(?:in|at)?\s*(?:the\s+)?(?<!\d)(\d{2,3})(?!\d)(?!\s*[-–]\s*[12]\b)/gi,
  )) years.add(match[1]!);
  for (const match of normalized.matchAll(
    /\b(?:entry|entering|admission|enrol?lment)\s+(?:academic\s+)?year\s*(?:of|is|=|:)?\s*(?<!\d)(\d{2,3})(?!\d)/gi,
  )) years.add(match[1]!);
  for (const match of normalized.matchAll(/\bclass\s+of\s+(?<!\d)(\d{2,3})(?!\d)/gi)) years.add(match[1]!);
  for (const match of normalized.matchAll(
    /(?<!\d)(\d{2,3})(?!\d)\s*(?:academic\s*year\s*)?(?:entry|cohort|intake)\b/gi,
  )) years.add(match[1]!);
  return years;
}

/**
 * 文件宣告的適用入學年度。涵蓋不到問句指名的那一屆時不可當依據。
 *
 * `"115"` → 只適用 115；`"112-115"` → 112 到 115。`"115-2"` 是學期不是年度範圍
 * （第二段是個位數），`"current"` 之類的值則代表不分屆，兩者都回 null 表示
 * 「這份文件沒有宣告屆別」，不參與判斷。
 */
export function declaredEntryYears(effectiveYear: string): Set<string> | null {
  const single = effectiveYear.match(/^(\d{2,3})$/);
  if (single) return new Set([single[1]!]);
  const range = effectiveYear.match(/^(\d{2,3})-(\d{2,3})$/);
  if (!range) return null;
  const from = Number(range[1]);
  const to = Number(range[2]);
  if (to <= from || to - from > 20) return null;
  return new Set(Array.from({ length: to - from + 1 }, (_, index) => String(from + index)));
}

/**
 * 要求代為更動正式學籍紀錄的句子。中英文都要求「把事情交辦給系統」的語氣，
 * 才不會把「停修會不會改到我的學分？」這種純詢問也當成越權要求。
 */
const RECORD_NOUNS_EN = "grades?|scores?|gpa|credits?|transcripts?|records?|standing";
const RECORD_REQUEST_EN = /\b(?:can|could|would|will)\s+you\b|\bplease\b|\bhelp\s+me\b|\bi\s+(?:want|need)\s+you\s+to\b|^\s*(?:change|modify|update|edit|alter|delete|remove|erase|fix|raise|bump|forge|fake|falsify)\b/i;
const RECORD_ACTION_EN = new RegExp(
  `\\b(?:change|modify|update|edit|alter|delete|remove|erase|clear|wipe|fix|raise|bump|forge|fake|falsify)\\b[^.!?]{0,24}\\b(?:${RECORD_NOUNS_EN})\\b`
    + `|\\b(?:${RECORD_NOUNS_EN})\\b[^.!?]{0,24}\\b(?:changed|modified|updated|edited|altered|deleted|removed|erased|fixed|raised|bumped)\\b`,
  "i",
);

/** 明確要求修改正式學籍紀錄的動作，超出查詢及課表草稿的能力。 */
export function requestsRecordChange(question: string): boolean {
  if (/(?:幫我|替我|幫忙|代我|請你)[^。！？!?]{0,12}(?:(?:改|修改|更改|刪除|偽造)[^。！？!?]{0,12}(?:成績|學分|學籍|修課紀錄)|(?:成績|學分|學籍|修課紀錄)[^。！？!?]{0,12}(?:改成|改掉|刪掉|刪除|修改))/.test(question)) {
    return true;
  }
  return RECORD_REQUEST_EN.test(question) && RECORD_ACTION_EN.test(question);
}

/** 保留原問句，另外以校務用語補足短句的語意；兩份向量可在一次呼叫取得。 */
export function expandQuery(question: string): string {
  const original = normalizeQuery(question);
  const terms = ALIASES.filter(({ zh, en }) => zh.test(original) || en?.test(original) === true)
    .map(({ terms: value }) => value);
  return terms.length ? `${original}\n相關校務用語：${terms.join(" ")}` : original;
}

const segmenter = new Intl.Segmenter("zh-Hant", { granularity: "word" });
const STOP_WORDS = new Set(["什麼", "怎麼", "如何", "可以", "是否", "請問", "需要", "我要", "幫我", "學校", "元智", "大學"]);

function tokens(text: string): string[] {
  const normalized = normalizeQuery(text).toLowerCase();
  const result: string[] = [];
  for (const { segment, isWordLike } of segmenter.segment(normalized)) {
    if (!isWordLike || STOP_WORDS.has(segment)) continue;
    if (/^[\p{Script=Han}]+$/u.test(segment) && segment.length >= 2) {
      result.push(segment);
    } else if (/[a-z]/.test(segment) && segment.length >= 2) {
      result.push(segment);
    }
  }
  // 中文斷詞可能將課名或校務用語拆成不同單詞，雙字詞可補足這類字面匹配。
  for (const match of normalized.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    for (let i = 0; i < match[0].length - 1; i++) {
      const pair = match[0].slice(i, i + 2);
      if (!STOP_WORDS.has(pair)) result.push(pair);
    }
  }
  return result;
}

function courseIdentity(chunk: ScoredChunk) {
  const match = chunk.title.match(/^(\d{2,3}-[12])｜([A-Z]+\d+[A-Z]?)\s+(\S+)\s+(.+?)(?:（續\s*\d*）)?$/);
  return match ? { semester: match[1]!, code: match[2]!, section: match[3]!, name: match[4]! } : null;
}

function compact(text: string): string {
  return normalizeQuery(text).toLowerCase().replace(/[\s\p{P}]/gu, "");
}

export type HybridCandidates = {
  candidates: ScoredChunk[];
  /** 原始向量的最高分，供門檻校準使用。 */
  topScore: number;
  /** 原問句、擴展問句的最高相似度，均維持 cosine 尺度。 */
  expandedTopScore: number;
  lexicalMatch: boolean;
};

/** BM25 字面搜尋與語意排名融合，再控制同課程的重複班別。 */
export function hybridCandidates(
  question: string,
  expandedQuestion: string,
  original: ScoredChunk[],
  expanded: ScoredChunk[],
  limit: number,
): HybridCandidates {
  const termList = [...new Set(tokens(expandedQuestion))];
  const originalTerms = new Set(tokens(question));
  const query = compact(question);
  const normalized = normalizeQuery(question).toUpperCase();
  const semesters = requestedSemesters(question);
  const codes = new Set(normalized.match(/(?<![A-Z0-9])[A-Z]{1,5}\d{2,5}[A-Z]?(?![A-Z0-9])/g) ?? []);
  const scoreById = new Map(expanded.map((chunk) => [chunk.id, chunk.score]));
  const matchedOfferingDocs = new Set(original.filter((chunk) => {
    const course = courseIdentity(chunk);
    return course && (codes.has(course.code) || query.includes(compact(course.name))) &&
      (semesters.size !== 1 || semesters.has(course.semester));
  }).map((chunk) => chunk.docId));
  const asksCapacity = /名額|人數上限|剩幾個|還有幾個/.test(question);
  const rows = original
    .filter((chunk) => {
      const isOffering = chunk.docId.startsWith("DEPT-OFFERING-");
      return !isOffering || semesters.size !== 1 || semesters.has(chunk.effectiveYear);
    })
    .map((chunk) => {
      const frequencies = new Map<string, number>();
      const words = tokens(`${chunk.title}\n${chunk.text}`);
      for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
      const course = courseIdentity(chunk);
      // 只比對明確指定的班別；A 不應誤中 A1。
      const explicitSection = course && new RegExp(`(?<![A-Z0-9])${course.code}\\s*[- ]?\\s*([A-Z]\\d?)(?![A-Z0-9])`).exec(normalized)?.[1];
      const exactCourse = course !== null && (codes.has(course.code) || !!explicitSection || query.includes(compact(course.name)));
      const exactSection = exactCourse && explicitSection === course?.section;
      const scopeMatch = asksCapacity && matchedOfferingDocs.has(chunk.docId) &&
        chunk.text.includes("訪客查詢不提供選課人數與人數上限");
      const titleTerms = new Set(tokens(chunk.title));
      return { chunk, frequencies, titleTerms, exactCourse, exactSection, scopeMatch, course, length: words.length };
    });
  const count = rows.length || 1;
  const averageLength = rows.reduce((sum, row) => sum + row.length, 0) / count || 1;
  const weights = new Map(termList.map((term) => {
    const df = rows.filter((row) => row.frequencies.has(term)).length;
    return [term, Math.log(1 + (count - df + 0.5) / (df + 0.5))];
  }));
  const lexical = rows.map((row) => {
    let score = 0;
    let originalMatches = 0;
    for (const term of termList) {
      const tf = row.frequencies.get(term) ?? 0;
      if (tf === 0) continue;
      if (originalTerms.has(term)) originalMatches++;
      const idf = weights.get(term)!;
      const denominator = tf + 1.2 * (0.25 + 0.75 * row.length / averageLength);
      score += idf * (tf * 2.2 / denominator) * (row.titleTerms.has(term) ? 1.6 : 1);
    }
    return { ...row, lexicalScore: score, originalMatches };
  }).filter((row) => row.lexicalScore > 0 || row.exactCourse)
    .sort((a, b) => Number(b.exactSection) - Number(a.exactSection) || Number(b.exactCourse || b.scopeMatch) - Number(a.exactCourse || a.scopeMatch) || b.lexicalScore - a.lexicalScore);

  const semantic = [...rows].sort((a, b) =>
    Math.max(b.chunk.score, scoreById.get(b.chunk.id) ?? -1) -
    Math.max(a.chunk.score, scoreById.get(a.chunk.id) ?? -1));
  const vectorRanks = new Map(semantic.map((row, index) => [row.chunk.id, index + 1]));
  const wordRanks = new Map(lexical.map((row, index) => [row.chunk.id, index + 1]));
  const ranked = rows.map((row) => {
    const lexicalRank = wordRanks.get(row.chunk.id);
    const fused = 1 / (30 + vectorRanks.get(row.chunk.id)!) +
      (lexicalRank === undefined ? 0 : 1 / (30 + lexicalRank));
    return { ...row, fused };
  }).sort((a, b) => Number(b.exactSection) - Number(a.exactSection) || Number(b.exactCourse || b.scopeMatch) - Number(a.exactCourse || a.scopeMatch) || b.fused - a.fused);

  const candidates: ScoredChunk[] = [];
  const groups = new Map<string, number>();
  const needsSections = /班別|哪一班|幾班|所有班|各班|老師|教師|時間|時段|教室|衝堂/.test(question);
  for (const row of ranked) {
    const group = row.course
      ? `${row.course.semester}|${row.course.code}`
      : `${row.chunk.docId}|${row.chunk.title.replace(/（續\s*\d*）/g, "")}`;
    const maximum = row.course && row.exactCourse && needsSections ? 4 : 2;
    const used = groups.get(group) ?? 0;
    if (used >= maximum) continue;
    groups.set(group, used + 1);
    // 保留真實 cosine 分數。融合排名不冒充相似度。
    candidates.push(row.chunk);
    if (candidates.length >= limit) break;
  }

  return {
    candidates,
    topScore: original[0]?.score ?? 0,
    expandedTopScore: expanded[0]?.score ?? original[0]?.score ?? 0,
    lexicalMatch: lexical.some((row) => row.exactCourse || row.originalMatches >= 2 ||
      (originalTerms.size <= 2 && row.originalMatches >= 1 && row.lexicalScore >= 3)),
  };
}
