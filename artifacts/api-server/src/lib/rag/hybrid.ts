import type { ScoredChunk } from "./store";

const ALIASES: Array<[RegExp, string]> = [
  [/加簽|人工加選|加選單/, "選課問題處理申請 表單簽核 人工加選"],
  [/滿班|人數滿|額滿|選不到/, "滿班 選課人數上限 名額"],
  [/退修|停修/, "停修 申請期限"],
  [/抵免|抵學分/, "學分抵免 註冊組"],
  [/成績單|在學證明|畢業證書/, "註冊組 學籍"],
  [/分機|電話|怎麼聯絡/, "聯絡方式 行政窗口 分機"],
  [/畢業.*學分|畢業學分|學分.*畢業/, "最低畢業學分 必選修 學分對照表"],
  [/通識.*學分|通識.*幾分/, "通識學分 共同必修 通識畢業最低學分"],
  [/英文檢定|英檢|英文畢業門檻/, "英語檢定 外語 畢業條件"],
  [/軍訓|國防/, "全民國防教育軍事訓練"],
  [/大一/, "1年級"], [/大二/, "2年級"], [/大三/, "3年級"], [/大四/, "4年級"],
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

/** 明確要求修改正式學籍紀錄的動作，超出查詢及課表草稿的能力。 */
export function requestsRecordChange(question: string): boolean {
  return /(?:幫我|替我|幫忙|代我|請你)[^。！？!?]{0,12}(?:(?:改|修改|更改|刪除|偽造)[^。！？!?]{0,12}(?:成績|學分|學籍|修課紀錄)|(?:成績|學分|學籍|修課紀錄)[^。！？!?]{0,12}(?:改成|改掉|刪掉|刪除|修改))/.test(question);
}

/** 保留原問句，另外以校務用語補足短句的語意；兩份向量可在一次呼叫取得。 */
export function expandQuery(question: string): string {
  const original = normalizeQuery(question);
  const terms = ALIASES.filter(([pattern]) => pattern.test(original)).map(([, value]) => value);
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
