/**
 * RAG 檢索品質評測。
 *
 *   pnpm --filter @workspace/api-server run eval-rag
 *
 * 使用正式混合檢索路徑，評估候選召回、證據判定與命中段落，不評估最終回答文字。
 * 注意：RERANK=true 時會沿用正式路徑的對話模型重排，所以不是純 embedding
 * 評測，也會產生額外延遲。只測混合排序可設 RERANK=false。
 *
 * 最有價值的輸出是最後的門檻分析：它用「應命中的最低分」與「應落空的最高分」
 * 算出一個安全區間，告訴你 RAG_MIN_SCORE 該設多少 —— 而不是憑感覺猜 0.45。
 */
import { readFile } from "node:fs/promises";
import { assertProviderConfig, config } from "../config";
import { fromRepoRoot } from "../paths";
import { resolveSelection } from "../llm/selection";
import { embedRetrievalQuestions, selectEvidence } from "./retrieval";
import { requireEmbeddingIndex } from "./store";
import { performance } from "node:perf_hooks";

type EvalCase = {
  question: string;
  expect: "hit" | "miss";
  group?: string;
  expectDocs?: string[];
  /**
   * 必須出現在 top-K 的段落 id。
   *
   * 只檢查 expectDocs 會漏掉「命中對的文件、錯的段落」—— 例如問畢業總學分時
   * 命中了 DEPT-GRAD 但抓到的是附註段，真正有 128 那張表的 #1 沒進 top-K，
   * 文件層級的檢查會判定成功，實際上答不出來。
   */
  expectChunks?: string[];
  note?: string;
};

type Result = EvalCase & {
  topScore: number;
  expandedTopScore: number;
  reason: string;
  latencyMs: number;
  candidateOk: boolean | null;
  decisionOk: boolean;
  retrieved: Array<{ id: string; title: string; score: number }>;
  /** 門檻判定是否符合預期 */
  thresholdOk: boolean;
  /** 期望的文件是否出現在 top-K（只對 expect:hit 有意義） */
  docOk: boolean | null;
  /** 期望的段落是否全部出現在 top-K */
  chunkOk: boolean | null;
  /** 沒進 top-K 的期望段落 */
  missingChunks: string[];
};

const BAR_WIDTH = 24;

function bar(score: number): string {
  const filled = Math.max(
    0,
    Math.min(BAR_WIDTH, Math.round(score * BAR_WIDTH)),
  );
  return "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
}

function preflight() {
  const provider = config.embeddingProvider;
  assertProviderConfig(provider);
  if (config.rag.rerank) assertProviderConfig(config.llmProvider);
  return requireEmbeddingIndex({ provider, model: config[provider].embeddingModel });
}

async function main(): Promise<void> {
  const fingerprint = preflight();
  const selection = resolveSelection();
  const minScore = config.rag.providerMinScore[selection.embedding];

  const cases = JSON.parse(
    await readFile(fromRepoRoot("rag-eval.json"), "utf8"),
  ) as EvalCase[];

  console.log("RAG 檢索品質評測");
  console.log(
    `  索引      ${fingerprint.chunks} 段（${fingerprint.provider}/${fingerprint.model}）`,
  );
  console.log(`  題庫      ${cases.length} 題（rag-eval.json）`);
  console.log(`  top-K     ${config.rag.topK}`);
  console.log(
    `  重排      ${config.rag.rerank ? `開（候選 ${config.rag.rerankCandidates} 段）` : "關"}`,
  );
  console.log(`  目前門檻  ${minScore}`);
  console.log();

  const results: Result[] = [];
  const usage = { requests: 0, promptTokens: 0, completionTokens: 0, reported: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await originalFetch(...args);
    usage.requests++;
    const payload = await response.clone().json().catch(() => null) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      prompt_eval_count?: number;
      eval_count?: number;
    } | null;
    const prompt = payload?.usage?.prompt_tokens ?? payload?.usageMetadata?.promptTokenCount ?? payload?.prompt_eval_count;
    const completion = payload?.usage?.completion_tokens ?? payload?.usageMetadata?.candidatesTokenCount ?? payload?.eval_count;
    if (typeof prompt === "number") {
      usage.promptTokens += prompt;
      usage.reported++;
    }
    if (typeof completion === "number") usage.completionTokens += completion;
    return response;
  };

  for (const testCase of cases) {
    const started = performance.now();
    const [query] = await embedRetrievalQuestions([testCase.question], selection);
    const { hits, candidates, topScore, expandedTopScore, reason } = await selectEvidence(query!, selection);
    const passedThreshold = topScore >= minScore;
    const thresholdOk =
      testCase.expect === "hit" ? passedThreshold : !passedThreshold;

    const docOk =
      testCase.expect === "hit" && testCase.expectDocs?.length
        ? hits.some((hit) =>
            testCase.expectDocs!.some((doc) => hit.docId === doc),
          )
        : null;

    const missingChunks =
      testCase.expect === "hit" && testCase.expectChunks?.length
        ? testCase.expectChunks.filter(
            (id) => !hits.some((hit) => hit.id === id),
          )
        : [];

    const chunkOk =
      testCase.expect === "hit" && testCase.expectChunks?.length
        ? missingChunks.length === 0
        : null;

    results.push({
      ...testCase,
      topScore,
      expandedTopScore,
      reason,
      latencyMs: performance.now() - started,
      candidateOk: testCase.expect === "hit" && testCase.expectDocs?.length
        ? candidates.some((candidate) => testCase.expectDocs!.includes(candidate.docId)) &&
          (testCase.expectChunks ?? []).every((id) => candidates.some((candidate) => candidate.id === id))
        : null,
      decisionOk: (hits.length > 0) === (testCase.expect === "hit"),
      thresholdOk,
      docOk,
      chunkOk,
      missingChunks,
      retrieved: hits.map((hit) => ({
        id: hit.id,
        title: hit.title,
        score: Number(hit.score.toFixed(4)),
      })),
    });
  }

  globalThis.fetch = originalFetch;
  // --- 逐題結果 ---------------------------------------------------------
  for (const group of ["hit", "miss"] as const) {
    const groupResults = results.filter((item) => item.expect === group);
    console.log(
      group === "hit"
        ? `── 應該命中（${groupResults.length} 題）────────────────────────────`
        : `\n── 應該落空（${groupResults.length} 題）────────────────────────────`,
    );

    for (const item of groupResults) {
      const marks =
        (item.decisionOk ? "✅" : "❌") +
        (item.docOk === false
          ? " 文件錯"
          : item.chunkOk === false
            ? " 段落錯"
            : "   ");
      console.log(
        `${marks} ${item.topScore.toFixed(3)} → ${item.expandedTopScore.toFixed(3)} ${bar(item.topScore)}  ${item.question}`,
      );
      if (!item.decisionOk || item.docOk === false || item.chunkOk === false) {
        console.log(`        ${item.reason}`);
        console.log(
          `        檢索到：${item.retrieved.map((r) => `${r.id}(${r.score})`).join(", ") || "（無）"}`,
        );
        if (item.missingChunks.length > 0) {
          console.log(`        缺少段落：${item.missingChunks.join(", ")}`);
        }
        if (item.note) console.log(`        預期：${item.note}`);
      }
    }
  }

  // --- 門檻分析（本工具的重點）------------------------------------------
  const hitScores = results
    .filter((r) => r.expect === "hit")
    .map((r) => r.topScore);
  const missScores = results
    .filter((r) => r.expect === "miss")
    .map((r) => r.topScore);

  const minHit = Math.min(...hitScores);
  const maxMiss = Math.max(...missScores);

  console.log("\n── 門檻分析 ──────────────────────────────────────────");
  console.log(`  應命中的最低分   ${minHit.toFixed(4)}`);
  console.log(`  應落空的最高分   ${maxMiss.toFixed(4)}`);

  if (minHit > maxMiss) {
    const safe = (minHit + maxMiss) / 2;

    // 四捨五入可能把中點推出區間外（實測 0.4528 被 toFixed(2) 變成 0.45，
    // 低於下界 0.4517）。改成逐步增加小數位，直到落在區間內為止。
    let suggestion = safe.toFixed(2);
    for (const digits of [2, 3, 4]) {
      suggestion = safe.toFixed(digits);
      const value = Number(suggestion);
      if (value > maxMiss && value < minHit) break;
    }

    console.log(
      `  可分離區間       (${maxMiss.toFixed(4)}, ${minHit.toFixed(4)})`,
    );
    console.log(`  原始向量參考門檻 RAG_MIN_SCORE_${selection.embedding.toUpperCase()}=${suggestion}  ← 區間中點`);
    console.log(`  安全邊際         ±${((minHit - maxMiss) / 2).toFixed(4)}`);
    if (minScore <= maxMiss || minScore >= minHit) {
      console.log(
        `  ⚠️  ${minScore} 在原始向量區間外，仍需檢查混合檢索與證據判定結果。`,
      );
    } else {
      console.log(`  ✅ 目前的 ${minScore} 落在原始向量安全區間內。`);
    }
  } else {
    console.log("  ⚠️  無法分離：有「應落空」的題目分數高於「應命中」的題目。");
    console.log("      任何單一門檻都會誤判。可能的原因與處理：");
    console.log("      1. 知識庫缺少「應命中」題目的依據 → 補條文");
    console.log("      2. 條文切得太大，語意被稀釋 → 把長條文拆成更細的 ##");
    console.log(
      "      3. 「應落空」的題目其實知識庫有寫 → 檢查題庫的 expect 標註是否正確",
    );
  }

  // --- 總結 -------------------------------------------------------------
  const thresholdFails = results.filter((r) => !r.thresholdOk);
  const decisionFails = results.filter((r) => !r.decisionOk);
  const docFails = results.filter((r) => r.docOk === false);
  const chunkFails = results.filter((r) => r.chunkOk === false);

  console.log("\n── 總結 ──────────────────────────────────────────────");
  console.log(
    `  原始向量門檻   ${results.length - thresholdFails.length}/${results.length}`,
  );
  console.log(`  最終依據判定   ${results.length - decisionFails.length}/${results.length}`);
  console.log(`  API 請求       ${usage.requests}，有用量回報 ${usage.reported} 次`);
  console.log(`  已回報 tokens  輸入 ${usage.promptTokens}，輸出 ${usage.completionTokens}`);
  console.log(`  候選召回       ${results.filter((r) => r.candidateOk === true).length}/${results.filter((r) => r.candidateOk !== null).length}`);
  console.log(
    `  命中正確文件   ${results.filter((r) => r.docOk === true).length}/${
      results.filter((r) => r.docOk !== null).length
    }`,
  );
  for (const group of new Set(results.map((r) => r.group ?? "baseline"))) {
    const items = results.filter((r) => (r.group ?? "baseline") === group);
    const correct = items.filter((r) => r.decisionOk && r.docOk !== false && r.chunkOk !== false).length;
    console.log(`  ${group}：${correct}/${items.length}，平均 ${Math.round(items.reduce((sum, r) => sum + r.latencyMs, 0) / items.length)} ms`);
  }
  console.log(
    `  命中正確段落   ${results.filter((r) => r.chunkOk === true).length}/${
      results.filter((r) => r.chunkOk !== null).length
    }`,
  );

  if (chunkFails.length > 0) {
    console.log("\n期望段落沒進 top-K 的題目：");
    for (const item of chunkFails) {
      console.log(`    缺 ${item.missingChunks.join(", ")}  ${item.question}`);
    }
  }

  if (thresholdFails.length > 0) {
    console.log("\n  原始向量門檻判定錯誤的題目：");
    for (const item of thresholdFails) {
      console.log(
        `    ${item.expect === "hit" ? "該命中卻落空" : "該落空卻命中"}  ${item.topScore.toFixed(3)}  ${item.question}`,
      );
    }
  }
  if (decisionFails.length > 0) {
    console.log("\n  最終依據判定錯誤的題目：");
    for (const item of decisionFails) console.log(`    ${item.question}：${item.reason}`);
  }
  if (docFails.length > 0) {
    console.log("\n  檢索到錯誤文件的題目：");
    for (const item of docFails) {
      console.log(`    期望 ${item.expectDocs?.join("/")} ：${item.question}`);
    }
  }

  console.log();
  process.exitCode =
    decisionFails.length > 0 || docFails.length > 0 || chunkFails.length > 0
      ? 1
      : 0;
}

main().catch((error) => {
  console.error(
    "\n" + (error instanceof Error ? error.message : String(error)) + "\n",
  );
  process.exit(1);
});
