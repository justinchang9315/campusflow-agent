/**
 * 檢索 + 有依據的回答。
 *
 * 混合檢索與重排確認證據；命中後再把「事實草稿」與「自然語氣」分層，
 * 避免為了語氣好讀而改動學分、日期或引用。
 */
import type { ConversationTurn } from "../conversation-context";
import { buildRetrievalQuestion } from "../conversation-context";
import {
  resolveSelection,
  type ModelSelection,
} from "../llm/selection";
import {
  defaultStudentContextBlock,
  type StudentContextBlock,
} from "../student-context";
import { generateGroundedAnswer, GroundedDraftValidationError } from "./grounded-answer";
import { retrieveEvidence } from "./retrieval";
import { DEFAULT_LANGUAGE, type Language } from "../auth";
import { t } from "../i18n";
import { logger } from "../logger";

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
  | { status: "QA_MISS"; topScore: number; expandedTopScore: number; reason: string; citations: []; draftRejected?: true }
  | {
      status: "OK";
      answer: string;
      citations: Citation[];
      topScore: number;
      expandedTopScore: number;
      reason: string;
      personalSources: PersonalSource[];
      nextSteps: string[];
    };

export async function retrieveAndAnswer(
  question: string,
  history: ConversationTurn[] = [],
  studentContext: StudentContextBlock = defaultStudentContextBlock(),
  selection: ModelSelection = resolveSelection(),
  language: Language = DEFAULT_LANGUAGE,
): Promise<RetrievalResult> {
  const retrievalQuestion = buildRetrievalQuestion(question, history);
  const { hits, topScore, expandedTopScore, reason } = await retrieveEvidence(retrievalQuestion, selection, language);
  if (hits.length === 0) {
    return { status: "QA_MISS", topScore, expandedTopScore, reason, citations: [] };
  }

  // 即時名額查詢有明確的公開資料限制時，直接引用限制條文說明查不到的原因。
  const limitation = /(?:目前|剩餘|剩下|還有|剩).{0,12}名額/.test(question)
    ? hits.find((hit) => hit.docId.startsWith("DEPT-OFFERING-") &&
        hit.text.includes("訪客查詢不提供選課人數與人數上限"))
    : undefined;
  const result = limitation
    ? {
      answer: `${t("capacityUnavailable", language)} [${limitation.id}]\n\n${t("groundingFooter", language)}`,
      nextSteps: ["course_catalog"],
    }
    : await generateGroundedAnswer({
      question,
      history,
      studentContext,
      selection,
      language,
      evidence: hits.map((hit) => ({
        id: hit.id,
        effectiveYear: hit.effectiveYear,
        text: hit.text,
      })),
    }).catch((error: unknown) => {
      if (!(error instanceof GroundedDraftValidationError)) throw error;
      return error;
    });
  if (result instanceof GroundedDraftValidationError) {
    logger.warn({ reason: result.message, language, provider: selection.chat }, "Grounded draft rejected");
    return {
      status: "QA_MISS", topScore, expandedTopScore, citations: [], draftRejected: true,
      reason: t("guardDraftRejected", language),
    };
  }
  if (result === null) {
    return { status: "QA_MISS", topScore, expandedTopScore, reason: "事實整理確認目前證據不足以回答。", citations: [] };
  }
  const { answer, nextSteps } = result;

  const citedHits = hits.filter((hit) => answer.includes(`[${hit.id}]`));
  const citations = citedHits.map((hit) => ({
    qaId: hit.id,
    title: hit.title,
    source: hit.source,
    effectiveYear: hit.effectiveYear,
    score: Number(hit.score.toFixed(4)),
  }));
  const semesters = [...new Set(citedHits.flatMap((hit) => [
    ...(/^\d{2,3}-[12]$/.test(hit.effectiveYear) ? [hit.effectiveYear] : []),
    ...Array.from(hit.text.matchAll(/^適用學期[：:]\s*(\d{2,3}-[12])(?=[。．\s]|$)/gm), (match) => match[1]!),
  ]))];
  const scopeNote = semesters.length
    ? `\n\n${t("citedSemesterScope", language)(semesters.join(language === "en" ? ", " : "、"))}`
    : "";

  return {
    status: "OK",
    answer: answer + scopeNote,
    topScore,
    expandedTopScore,
    reason,
    nextSteps,
    personalSources: studentContext.personalCitations.filter((citation) => answer.includes(`[${citation.id}]`)).map((citation) => ({
      qaId: citation.id,
      title: citation.title,
    })),
    citations,
  };
}
