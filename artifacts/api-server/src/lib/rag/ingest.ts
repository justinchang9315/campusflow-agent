/**
 * 建索引 CLI：讀 knowledge/*.md → 切段 → 產生 embedding → 寫進 SQLite。
 *
 *   在 artifacts/api-server 下：node ./build.mjs 之後
 *     node ./dist/ingest.mjs            用 EMBEDDING_PROVIDER 的設定
 *     node ./dist/ingest.mjs openai     指定這一家
 *     node ./dist/ingest.mjs --check    只檢查文件與切段
 *
 * 同學可以自己選模型，而每一家的向量維度不同、互不相容，所以三家要各建
 * 一份索引。這裡只替換指定那一家的，另外兩份不動。
 *
 * 全部段落產生向量後才一次替換索引：中途失敗時舊索引原封不動。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { assertProviderConfig, config, type ProviderName } from "../config";
import { fromRepoRoot } from "../paths";
import { embed } from "../llm/provider";
import { isProviderName, PROVIDERS } from "../llm/catalog";
import { parseDocument } from "./chunk";
import type { EmbeddedChunk } from "./store";

const KNOWLEDGE_DIR = fromRepoRoot("knowledge");
const BATCH_SIZE = 64;

function requestedProvider(): ProviderName {
  const argument = process.argv[2];
  if (argument === undefined) return config.embeddingProvider;
  if (!isProviderName(argument)) {
    throw new Error(
      `不認得的供應商「${argument}」。可用：${PROVIDERS.join("、")}`,
    );
  }
  return argument;
}

async function main(): Promise<void> {
  const files = (await readdir(KNOWLEDGE_DIR)).filter((name) => name.toLowerCase().endsWith(".md") && name.toLowerCase() !== "readme.md");
  if (files.length === 0) {
    throw new Error(`${KNOWLEDGE_DIR} 裡沒有任何 .md 檔`);
  }

  // 先驗證全部文件，避免後面的檔案有錯時，前面的段落已送去取向量。
  const documents = await Promise.all(files.map(async (file) => ({
    file,
    doc: parseDocument(file, await readFile(join(KNOWLEDGE_DIR, file), "utf8")),
  })));
  if (process.argv[2] === "--check") {
    const count = documents.reduce((total, { doc }) => total + doc.chunks.length, 0);
    console.log(`預檢通過，共 ${documents.length} 份文件、${count} 段。`);
    return;
  }

  const provider = requestedProvider();
  assertProviderConfig(provider);
  const { listEmbeddingIndexes, replaceIndex } = await import("./store");
  const model = config[provider].embeddingModel;
  console.log(`使用 ${provider}/${model} 建立索引，共 ${files.length} 份文件\n`);

  const embedded: EmbeddedChunk[] = [];
  let dimensions = 0;

  for (const { file, doc } of documents) {

    if (doc.chunks.length === 0) {
      console.warn(`  ${file} — 沒有可切出的段落，略過`);
      continue;
    }

    for (let offset = 0; offset < doc.chunks.length; offset += BATCH_SIZE) {
      const batch = doc.chunks.slice(offset, offset + BATCH_SIZE);
      const result = await embed(batch.map((chunk) => chunk.text), "document", provider);
      if (result.provider !== provider || result.model !== model ||
        !result.dimensions || (dimensions && result.dimensions !== dimensions) ||
        result.vectors.length !== batch.length ||
        result.vectors.some((vector) => vector.length !== result.dimensions ||
          !vector.every(Number.isFinite))) {
        throw new Error(`${file} 回傳的向量模型、筆數或維度不一致。`);
      }
      dimensions = result.dimensions;

      batch.forEach((chunk, index) => {
        embedded.push({
          id: chunk.id,
          docId: doc.id,
          title: chunk.title,
          source: doc.source,
          effectiveYear: doc.effectiveYear,
          text: chunk.text,
          embedding: result.vectors[index]!,
        });
      });
    }

    console.log(`  ${file} → ${doc.id}：${doc.chunks.length} 段（${model}）`);
  }

  replaceIndex(embedded, { provider, model });

  console.log(`\n完成。${provider}/${model} 共 ${embedded.length} 段、${dimensions} 維。`);
  console.log("資料庫裡目前的索引：");
  for (const index of listEmbeddingIndexes()) {
    const mark = index.provider === provider && index.model === model ? "→" : " ";
    console.log(`  ${mark} ${index.provider}/${index.model}　${index.chunks} 段　${index.dimensions} 維`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
