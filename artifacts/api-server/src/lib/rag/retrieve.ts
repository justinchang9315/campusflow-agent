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
import { buildStudentContext } from "../student-context";
import { generateGroundedAnswer } from "./grounded-answer";
import { rerank } from "./rerank";
import { indexFingerprint, search } from "./store";

export type Citation = {
  qaId: string;
  title: string;
  source: string;
  effectiveYear: string;
  score: number;
};

export type RetrievalResult =
  | { status: "QA_MISS"; topScore: number; citations: [] }
  | { status: "OK"; answer: string; citations: Citation[]; topScore: number };

export async function retrieveAndAnswer(
  question: string,
  history: ConversationTurn[] = [],
): Promise<RetrievalResult> {
  const fingerprint = indexFingerprint();
  if (!fingerprint) {
    throw new Error(
      "知識庫是空的。請先執行 pnpm --filter @workspace/api-server run ingest",
    );
  }
  if (fingerprint.provider !== config.embeddingProvider) {
    throw new Error(
      `索引是用 ${fingerprint.provider}/${fingerprint.model} 建的，但目前 EMBEDDING_PROVIDER=${config.embeddingProvider}。` +
        `請改回原本的 provider，或重新執行 ingest 重建索引。`,
    );
  }

  const retrievalQuestion = buildRetrievalQuestion(question, history);
  const { vectors } = await embed([retrievalQuestion], "query");

  // 開重排時先取較多候選；門檻仍用向量分數最大值判定（召回），
  // 重排只負責決定哪幾段進 evidence（精度）。
  const candidateCount = config.rag.rerank
    ? Math.max(config.rag.topK, config.rag.rerankCandidates)
    : config.rag.topK;

  const candidates = search(vectors[0]!, candidateCount);
  const topScore = candidates[0]?.score ?? 0;

  if (topScore < config.rag.minScore) {
    return { status: "QA_MISS", topScore, citations: [] };
  }

  const hits = config.rag.rerank
    ? (await rerank(retrievalQuestion, candidates, config.rag.topK)).chunks
    : candidates.slice(0, config.rag.topK);

  const answer = await generateGroundedAnswer({
    question,
    history,
    studentContext: buildStudentContext(),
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
    citations: hits.map((hit) => ({
      qaId: hit.id,
      title: hit.title,
      source: hit.source,
      effectiveYear: hit.effectiveYear,
      score: Number(hit.score.toFixed(4)),
    })),
  };
}
