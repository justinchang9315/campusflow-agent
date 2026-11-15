/**
 * 建索引 CLI：讀 knowledge/*.md → 切段 → 產生 embedding → 寫進 SQLite。
 *
 *   pnpm --filter @workspace/api-server run ingest
 *
 * 可重複執行；同一個 doc id 會整份覆蓋，不會留下孤兒段落。
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config";
import { fromRepoRoot } from "../paths";
import { embed } from "../llm/provider";
import { parseDocument } from "./chunk";
import { countChunks, pruneDocumentsExcept, replaceDocument } from "./store";

const KNOWLEDGE_DIR = fromRepoRoot("knowledge");
const BATCH_SIZE = 64;

async function main(): Promise<void> {
  const key = config.embeddingProvider === "gemini" ? config.gemini.apiKey : config.openai.apiKey;
  if (!key) {
    throw new Error(
      `EMBEDDING_PROVIDER=${config.embeddingProvider} 但對應的 API key 是空的。請先在 .env 設定。`,
    );
  }

  const files = (await readdir(KNOWLEDGE_DIR)).filter((name) => name.toLowerCase().endsWith(".md") && name.toLowerCase() !== "readme.md");
  if (files.length === 0) {
    throw new Error(`${KNOWLEDGE_DIR} 裡沒有任何 .md 檔`);
  }

  console.log(`使用 ${config.embeddingProvider} 建立索引，共 ${files.length} 份文件\n`);

  const seenDocIds: string[] = [];

  for (const file of files) {
    const raw = await readFile(join(KNOWLEDGE_DIR, file), "utf8");
    const doc = parseDocument(file, raw);

    if (doc.chunks.length === 0) {
      console.warn(`  ${file} — 沒有可切出的段落，略過`);
      continue;
    }

    const embedded: Array<Parameters<typeof replaceDocument>[1][number]> = [];
    let meta = { provider: config.embeddingProvider as string, model: "" };

    for (let offset = 0; offset < doc.chunks.length; offset += BATCH_SIZE) {
      const batch = doc.chunks.slice(offset, offset + BATCH_SIZE);
      const result = await embed(batch.map((chunk) => chunk.text), "document");
      meta = { provider: result.provider, model: result.model };

      batch.forEach((chunk, index) => {
        embedded.push({
          id: chunk.id,
          title: chunk.title,
          source: doc.source,
          effectiveYear: doc.effectiveYear,
          text: chunk.text,
          embedding: result.vectors[index]!,
        });
      });
    }

    replaceDocument(doc.id, embedded, meta);
    seenDocIds.push(doc.id);
    console.log(`  ${file} → ${doc.id}：${embedded.length} 段（${meta.model}）`);
  }

  // 收尾：清掉 knowledge/ 裡已不存在的文件，
  // 避免改名 id 後舊條文永遠留在索引裡而且仍可被檢索
  const pruned = pruneDocumentsExcept(seenDocIds);
  if (pruned.length > 0) {
    console.log("");
    console.log("清除已不存在於 knowledge/ 的文件：");
    for (const item of pruned) {
      console.log(`  ${item.docId} — 移除 ${item.removed} 段`);
    }
  }

  console.log(`\n完成。索引目前共 ${countChunks()} 段。`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
