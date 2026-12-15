/**
 * 檢索 + 有依據的回答。
 *
 * 相似度門檻先決定是否允許回答；命中後再把「事實草稿」與「自然語氣」分層，
 * 避免為了語氣好讀而改動學分、日期或引用。
 */
import { config } from "../config";
import type { ConversationTurn } from "../conversation-context";
import { buildRetrievalQuestion } from "../conversation-context";
import { embed } from "../llm/provider";
import {
  embeddingIndexOf,
  resolveSelection,
  type ModelSelection,
} from "../llm/selection";
import {
  defaultStudentContextBlock,
  type StudentContextBlock,
} from "../student-context";
import { generateGroundedAnswer } from "./grounded-answer";
import { rerank } from "./rerank";
import { requireEmbeddingIndex, search } from "./store";

export type Citation = {
  qaId: string;
  title: string;
  source: string;
  effectiveYear: string;
  score: number;
};

/**
 * 私人摘要的來源。
 *
 * 不混進 citations：它不是向量檢索命中的條目，沒有相似度可言。私人檢索用的是
 * 課號與類別的精確比對（personal-index.ts），兩種來源的可信度理由不一樣，
 * 混在一起會讓「相似度 0.71」這個數字看起來也適用於學生自己的紀錄。
 */
export type PersonalSource = { qaId: string; title: string };

export type RetrievalResult =
  | { status: "QA_MISS"; topScore: number; citations: [] }
  | {
      status: "OK";
      answer: string;
      citations: Citation[];
      topScore: number;
      personalSources: PersonalSource[];
    };

export async function retrieveAndAnswer(
  question: string,
  history: ConversationTurn[] = [],
  studentContext: StudentContextBlock = defaultStudentContextBlock(),
  selection: ModelSelection = resolveSelection(),
): Promise<RetrievalResult> {
  // 先擋掉「選的模型還沒建索引」：這比查出一堆無意義的相似度好得多
  requireEmbeddingIndex(embeddingIndexOf(selection));

  const retrievalQuestion = buildRetrievalQuestion(question, history);
  const query = await embed([retrievalQuestion], "query", selection.embedding);

  // 開重排時先取較多候選；門檻仍用向量分數最大值判定（召回），
  // 重排只負責決定哪幾段進 evidence（精度）。
  const candidateCount = config.rag.rerank
    ? Math.max(config.rag.topK, config.rag.rerankCandidates)
    : config.rag.topK;

  const candidates = search(query.vectors[0]!, candidateCount, query);
  const topScore = candidates[0]?.score ?? 0;

  if (topScore < config.rag.minScore) {
    return { status: "QA_MISS", topScore, citations: [] };
  }

  const hits = config.rag.rerank
    ? (await rerank(retrievalQuestion, candidates, config.rag.topK, selection)).chunks
    : candidates.slice(0, config.rag.topK);

  const answer = await generateGroundedAnswer({
    question,
    history,
    studentContext,
    selection,
    evidence: hits.map((hit) => ({
      id: hit.id,
      effectiveYear: hit.effectiveYear,
      text: hit.text,
    })),
  });

  return {
    status: "OK",
    answer,
    topScore,
    personalSources: studentContext.personalCitations.map((citation) => ({
      qaId: citation.id,
      title: citation.title,
    })),
    citations: hits.map((hit) => ({
      qaId: hit.id,
      title: hit.title,
      source: hit.source,
      effectiveYear: hit.effectiveYear,
      score: Number(hit.score.toFixed(4)),
    })),
  };
}
