/**
 * RAG 檢索品質評測。
 *
 *   pnpm --filter @workspace/api-server run eval-rag
 *
 * 驗證「檢索抓不抓得到」與「門檻切不切得開」，不評估最終回答文字。
 * 注意：RERANK=true 時會沿用正式路徑的對話模型重排，所以不是純 embedding
 * 評測，也會產生額外延遲與費用；要做完全決定性的向量基線請設 RERANK=false。
 *
 * 最有價值的輸出是最後的門檻分析：它用「應命中的最低分」與「應落空的最高分」
 * 算出一個安全區間，告訴你 RAG_MIN_SCORE 該設多少 —— 而不是憑感覺猜 0.45。
 */
import { readFile } from "node:fs/promises";
import { config } from "../config";
import { embed } from "../llm/provider";
import { fromRepoRoot } from "../paths";
import { rerank } from "./rerank";
import { countChunks, indexFingerprint, search } from "./store";

type EvalCase = {
  question: string;
  expect: "hit" | "miss";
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

function preflight(): void {
  const provider = config.embeddingProvider;
  const key =
    provider === "gemini" ? config.gemini.apiKey : config.openai.apiKey;

  if (!key) {
    throw new Error(
      [
        `EMBEDDING_PROVIDER=${provider} 但沒有對應的 API key。`,
        "",
        "請在 repo 根目錄建立 .env：",
        "  cp .env.example .env",
        provider === "gemini"
          ? "  然後填入 GEMINI_API_KEY=..."
          : "  然後填入 OPENAI_API_KEY=...",
      ].join("\n"),
    );
  }

  const chunks = countChunks();
  if (chunks === 0) {
    throw new Error(
      [
        "向量索引是空的，沒有東西可以檢索。",
        "",
        "請先建立索引：",
        "  pnpm --filter @workspace/api-server run ingest",
      ].join("\n"),
    );
  }

  const fingerprint = indexFingerprint();
  if (fingerprint && fingerprint.provider !== provider) {
    throw new Error(
      `索引是用 ${fingerprint.provider}/${fingerprint.model} 建的，` +
        `但目前 EMBEDDING_PROVIDER=${provider}。請改回原 provider，或重跑 ingest 重建索引。`,
    );
  }
}

async function main(): Promise<void> {
  preflight();

  const cases = JSON.parse(
    await readFile(fromRepoRoot("rag-eval.json"), "utf8"),
  ) as EvalCase[];
  const fingerprint = indexFingerprint()!;

  console.log("RAG 檢索品質評測");
  console.log(
    `  索引      ${countChunks()} 段（${fingerprint.provider}/${fingerprint.model}）`,
  );
  console.log(`  題庫      ${cases.length} 題（rag-eval.json）`);
  console.log(`  top-K     ${config.rag.topK}`);
  console.log(
    `  重排      ${config.rag.rerank ? `開（候選 ${config.rag.rerankCandidates} 段）` : "關"}`,
  );
  console.log(`  目前門檻  RAG_MIN_SCORE=${config.rag.minScore}`);
  console.log();

  const results: Result[] = [];

  for (const testCase of cases) {
    const { vectors } = await embed([testCase.question], "query");

    // 跟 retrieveAndAnswer 走同一條路，否則段落層級的檢查量到的是重排前的順序
    const candidateCount = config.rag.rerank
      ? Math.max(config.rag.topK, config.rag.rerankCandidates)
      : config.rag.topK;

    const candidates = search(vectors[0]!, candidateCount);
    const topScore = candidates[0]?.score ?? 0;

    const hits = config.rag.rerank
      ? (await rerank(testCase.question, candidates, config.rag.topK)).chunks
      : candidates.slice(0, config.rag.topK);

    const passedThreshold = topScore >= config.rag.minScore;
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
        (item.thresholdOk ? "✅" : "❌") +
        (item.docOk === false
          ? " 文件錯"
          : item.chunkOk === false
            ? " 段落錯"
            : "   ");
      console.log(
        `${marks} ${item.topScore.toFixed(3)} ${bar(item.topScore)}  ${item.question}`,
      );
      if (!item.thresholdOk || item.docOk === false || item.chunkOk === false) {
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
    console.log(`  建議門檻         RAG_MIN_SCORE=${suggestion}  ← 區間中點`);
    console.log(`  安全邊際         ±${((minHit - maxMiss) / 2).toFixed(4)}`);
    if (config.rag.minScore <= maxMiss || config.rag.minScore >= minHit) {
      console.log(
        `  ⚠️  目前的 ${config.rag.minScore} 落在區間外，會誤判。請改成上面的建議值。`,
      );
    } else {
      console.log(`  ✅ 目前的 ${config.rag.minScore} 落在安全區間內。`);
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
  const docFails = results.filter((r) => r.docOk === false);
  const chunkFails = results.filter((r) => r.chunkOk === false);

  console.log("\n── 總結 ──────────────────────────────────────────────");
  console.log(
    `  門檻判定正確   ${results.length - thresholdFails.length}/${results.length}`,
  );
  console.log(
    `  命中正確文件   ${results.filter((r) => r.docOk === true).length}/${
      results.filter((r) => r.docOk !== null).length
    }`,
  );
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
    console.log("\n  門檻判定錯誤的題目：");
    for (const item of thresholdFails) {
      console.log(
        `    ${item.expect === "hit" ? "該命中卻落空" : "該落空卻命中"}  ${item.topScore.toFixed(3)}  ${item.question}`,
      );
    }
  }
  if (docFails.length > 0) {
    console.log("\n  檢索到錯誤文件的題目：");
    for (const item of docFails) {
      console.log(`    期望 ${item.expectDocs?.join("/")} ：${item.question}`);
    }
  }

  console.log();
  process.exitCode =
    thresholdFails.length > 0 || docFails.length > 0 || chunkFails.length > 0
      ? 1
      : 0;
}

main().catch((error) => {
  console.error(
    "\n" + (error instanceof Error ? error.message : String(error)) + "\n",
  );
  process.exit(1);
});
