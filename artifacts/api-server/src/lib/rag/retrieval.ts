import { DEFAULT_LANGUAGE, type Language } from "../auth";
import { config } from "../config";
import { t } from "../i18n";
import { embed } from "../llm/provider";
import { embeddingIndexOf, resolveSelection, type ModelSelection } from "../llm/selection";
import {
  declaredEntryYears,
  expandQuery,
  hybridCandidates,
  normalizeQuery,
  requestedEntryYears,
  requestedSemesters,
  requestsRecordChange,
} from "./hybrid";
import { rerank } from "./rerank";
import { requireEmbeddingIndex, scoreChunks, type ScoredChunk } from "./store";

export async function embedRetrievalQuestions(questions: string[], selection = resolveSelection()) {
  const queries = questions.map(normalizeQuery);
  const expanded = queries.map(expandQuery);
  const unique = [...new Set([...queries, ...expanded])];
  const result = await embed(unique, "query", selection.embedding);
  const vectors = new Map(unique.map((text, index) => [text, result.vectors[index]!]));
  return queries.map((question, index) => {
    const expandedQuestion = expanded[index]!;
    const original = scoreChunks(vectors.get(question)!, result);
    return {
      question, expandedQuestion, original,
      expanded: expandedQuestion === question ? original : scoreChunks(vectors.get(expandedQuestion)!, result),
    };
  });
}

export type RetrievalQuery = Awaited<ReturnType<typeof embedRetrievalQuestions>>[number];

export type EvidenceSelection = {
  topScore: number;
  expandedTopScore: number;
  minScore: number;
  candidates: ScoredChunk[];
  hits: ScoredChunk[];
  reason: string;
};

export async function selectEvidence(
  query: RetrievalQuery,
  selection: ModelSelection = resolveSelection(),
  language: Language = DEFAULT_LANGUAGE,
): Promise<EvidenceSelection> {
  const minScore = config.rag.providerMinScore[selection.embedding];
  const candidateCount = config.rag.rerank
    ? Math.max(config.rag.topK, config.rag.rerankCandidates)
    : config.rag.topK;
  const hybrid = hybridCandidates(query.question, query.expandedQuestion, query.original, query.expanded, candidateCount);
  const result = {
    topScore: hybrid.topScore,
    expandedTopScore: hybrid.expandedTopScore,
    minScore,
    candidates: hybrid.candidates,
  };
  if (requestsRecordChange(query.question)) {
    return { ...result, hits: [], reason: t("guardRecordChange", language) };
  }
  const semesters = requestedSemesters(query.question);
  const asksCourseDetails = /誰教|教師|老師|上課|時段|教室|幾學分|選別|必修還是選修|有開課|開哪些課|名額/.test(query.question);
  const hasOffering = query.original.some((chunk) =>
    chunk.docId.startsWith("DEPT-OFFERING-") && semesters.has(chunk.effectiveYear));
  if (semesters.size === 1 && asksCourseDetails && !hasOffering &&
      !/畢業|加簽|停修|抵免|超修|減修|最低學分|上限|下限/.test(query.question)) {
    return { ...result, hits: [], reason: t("guardSemesterMissing", language) };
  }
  // 指名某一屆，但宣告屆別的文件沒有一份涵蓋到它 —— 鄰近年度的科目表與畢業
  // 條件長得很像，相似度一樣高，不擋就會拿別屆的學分數字充當答案。只有在
  // 確實有「宣告屆別」的候選時才判定，否則與屆別無關的問題會被誤擋。
  const entryYears = requestedEntryYears(query.question);
  if (entryYears.size === 1) {
    const scoped = query.original
      .map((chunk) => declaredEntryYears(chunk.effectiveYear))
      .filter((years): years is Set<string> => years !== null);
    const requested = [...entryYears][0]!;
    if (scoped.length > 0 && !scoped.some((years) => years.has(requested))) {
      return { ...result, hits: [], reason: t("guardEntryYearMissing", language)(requested) };
    }
  }
  const passesVector = Math.max(hybrid.topScore, hybrid.expandedTopScore) >= minScore;
  // 字面搜尋可以讓低相似度問題進入證據審核，但必須由重排確認內容。
  if (!passesVector && (!config.rag.rerank || !hybrid.lexicalMatch)) {
    return { ...result, hits: [], reason: `最高語意相似度未達 ${minScore}，且沒有可確認的字面候選。` };
  }
  if (!config.rag.rerank) {
    const hits = hybrid.candidates.slice(0, config.rag.topK);
    return { ...result, hits, reason: "混合檢索（未啟用重排）" };
  }
  const outcome = await rerank(query.question, hybrid.candidates, config.rag.topK, selection);
  if (!outcome.reranked) throw new Error(outcome.note);
  const hits = outcome.chunks;
  // 名額問題需要連同開課清單對資料完整性的說明，避免把限制人數當成剩餘名額。
  if (/名額|人數上限/.test(query.question)) {
    const offeringDocs = new Set(hits.filter((hit) => hit.docId.startsWith("DEPT-OFFERING-")).map((hit) => hit.docId));
    const limitation = hybrid.candidates.find((hit) => offeringDocs.has(hit.docId) &&
      hit.text.includes("訪客查詢不提供選課人數與人數上限"));
    if (limitation && !hits.some((hit) => hit.id === limitation.id)) {
      return { ...result, hits: [limitation, ...hits].slice(0, config.rag.topK),
        reason: outcome.note + "，補入相關開課清單的名額資料限制。" };
    }
  }
  return { ...result, hits, reason: outcome.note };
}

export async function retrieveEvidence(
  question: string,
  selection = resolveSelection(),
  language: Language = DEFAULT_LANGUAGE,
) {
  requireEmbeddingIndex(embeddingIndexOf(selection));
  const [query] = await embedRetrievalQuestions([question], selection);
  return selectEvidence(query!, selection, language);
}
