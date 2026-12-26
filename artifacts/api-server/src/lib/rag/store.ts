/**
 * 向量庫：直接放在既有的 SQLite 檔案裡。
 *
 * 沒有用 pgvector / sqlite-vec，因為校規知識庫規模只有數百到數千段，
 * 在 JS 裡暴力算內積是 O(n·d)，幾千段也在 1ms 等級，卻省掉一整個外部服務。
 * 真的長到數十萬段再換 pgvector（lib/db 的 Drizzle 樣板已經準備好了）。
 */
import { database } from "../sqlite";

export type KbChunk = {
  id: string;
  docId: string;
  title: string;
  source: string;
  effectiveYear: string;
  text: string;
};

export type ScoredChunk = KbChunk & { score: number };

const COLUMNS = `
    id             TEXT NOT NULL,
    doc_id         TEXT NOT NULL,
    title          TEXT NOT NULL,
    source         TEXT NOT NULL,
    effective_year TEXT NOT NULL,
    text           TEXT NOT NULL,
    embedding      BLOB NOT NULL,
    provider       TEXT NOT NULL,
    model          TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    PRIMARY KEY (id, provider, model)
`;

database.exec(`CREATE TABLE IF NOT EXISTS kb_chunks (${COLUMNS})`);

/**
 * 舊版的主鍵只有 id，所以三家的索引不可能並存 —— 一個段落只能有一份向量，
 * 換 provider 就得整份重建，而重建到一半或忘了重建，RAG 就是壞的。
 *
 * 學生現在可以自己選模型，所以同一個段落必須能同時握有 ollama / openai /
 * gemini 三份向量。這支函式把舊表就地換成複合主鍵，資料逐列搬過去。
 */
function migrateToCompositeKey(): void {
  const columns = database.prepare("PRAGMA table_info(kb_chunks)").all() as Array<{
    name: string;
    pk: number;
  }>;
  const keyColumns = columns.filter((column) => column.pk > 0).map((column) => column.name);
  if (keyColumns.length === 3) return;
  if (keyColumns.length !== 1 || keyColumns[0] !== "id") {
    throw new Error(`kb_chunks 的主鍵不是預期的形狀：${keyColumns.join(", ") || "（無）"}`);
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`CREATE TABLE kb_chunks_migrated (${COLUMNS})`);
    database.exec(`
      INSERT INTO kb_chunks_migrated
        (id, doc_id, title, source, effective_year, text, embedding, provider, model, updated_at)
      SELECT id, doc_id, title, source, effective_year, text, embedding, provider, model, updated_at
      FROM kb_chunks
    `);
    database.exec("DROP TABLE kb_chunks");
    database.exec("ALTER TABLE kb_chunks_migrated RENAME TO kb_chunks");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

migrateToCompositeKey();

// 複合主鍵的前導欄位是 id，所以「只取某個模型的全部段落」用不到它
database.exec("CREATE INDEX IF NOT EXISTS kb_chunks_by_model ON kb_chunks (provider, model)");

/** 先正規化再存，查詢時內積就等於 cosine similarity。 */
function normalize(vector: number[]): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const magnitude = Math.sqrt(sum) || 1;

  const result = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) result[i] = vector[i]! / magnitude;
  return result;
}

function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

function fromBlob(blob: Uint8Array): Float32Array {
  // SQLite 回傳的 buffer 不保證 4-byte 對齊，複製一份最安全。
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

export type EmbeddingModel = { provider: string; model: string };
export type EmbeddedChunk = KbChunk & { embedding: number[] };

/** 一份索引：某個向量模型對整個 knowledge/ 算出來的全部向量。 */
export type EmbeddingIndex = EmbeddingModel & {
  dimensions: number;
  chunks: number;
  updatedAt: string;
};

const REBUILD_HINT = "請依 README.md「建立知識庫索引」建立。";

/**
 * 呼叫端完成全部向量後才提交，避免重建途中出現混合模型或半套索引。
 *
 * 只刪自己那一份：別的模型的索引不該被另一次重建清掉，否則選那個模型的
 * 學生會在毫無預警的情況下失去可用的檢索。
 */
export function replaceIndex(chunks: EmbeddedChunk[], meta: EmbeddingModel): void {
  if (chunks.length === 0) throw new Error("沒有可匯入的知識庫段落。");
  const now = new Date().toISOString();
  const insert = database.prepare(`
    INSERT INTO kb_chunks
      (id, doc_id, title, source, effective_year, text, embedding, provider, model, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  database.exec("BEGIN IMMEDIATE");
  try {
    database
      .prepare("DELETE FROM kb_chunks WHERE provider = ? AND model = ?")
      .run(meta.provider, meta.model);
    for (const chunk of chunks) {
      insert.run(
        chunk.id,
        chunk.docId,
        chunk.title,
        chunk.source,
        chunk.effectiveYear,
        chunk.text,
        toBlob(normalize(chunk.embedding)),
        meta.provider,
        meta.model,
        now,
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function countChunks(): number {
  const row = database.prepare("SELECT COUNT(*) AS n FROM kb_chunks").get() as { n: number } | undefined;
  return row?.n ?? 0;
}

/** 目前資料庫裡有哪幾份索引。供啟動日誌與「可以選哪些模型」的 API 使用。 */
export function listEmbeddingIndexes(): EmbeddingIndex[] {
  const rows = database.prepare(`
    SELECT provider, model, length(embedding) AS bytes,
           COUNT(*) AS chunks, MAX(updated_at) AS updatedAt
    FROM kb_chunks
    GROUP BY provider, model, bytes
    ORDER BY provider, model
  `).all() as Array<EmbeddingModel & { bytes: number; chunks: number; updatedAt: string }>;

  return rows.map((row) => ({
    provider: row.provider,
    model: row.model,
    dimensions: row.bytes / Float32Array.BYTES_PER_ELEMENT,
    chunks: row.chunks,
    updatedAt: row.updatedAt,
  }));
}

/**
 * 擋掉「用 A 模型建索引、用 B 模型查詢」—— 那會回傳看起來正常但毫無意義的
 * 相似度。錯誤訊息一併列出有哪些索引可用，因為「選的那個模型還沒建索引」
 * 跟「整個知識庫是空的」要採取的動作完全不同。
 */
export function requireEmbeddingIndex(expected: EmbeddingModel): EmbeddingIndex {
  const matching = listEmbeddingIndexes().filter(
    (index) => index.provider === expected.provider && index.model === expected.model,
  );

  if (matching.length > 1) {
    throw new Error(
      `${expected.provider}/${expected.model} 的索引含有不同的向量維度` +
      `（${matching.map((index) => index.dimensions).join("、")}）。${REBUILD_HINT}`,
    );
  }

  const [index] = matching;
  if (index) return index;

  const others = listEmbeddingIndexes();
  const available = others.length === 0
    ? "目前沒有任何索引。"
    : `目前可用：${others.map((item) => `${item.provider}/${item.model}（${item.chunks} 段）`).join("、")}。`;
  throw new Error(
    `尚未建立 ${expected.provider}/${expected.model} 的向量索引。${available}${REBUILD_HINT}`,
  );
}

/**
 * 同一「段落家族」只留最高分的一段。
 *
 * 知識庫有四個各年度版本的「共同必修與通識」，每個 870+ 字且內容高度重複。
 * 實測它們會把 top-4 全部佔滿（0.5109~0.5245），把摘要性的第四條（0.4917，
 * 第 5 名）與含畢業學分對照表的第二條（0.4908，第 14 名）擠出去 ——
 * 結果是問「畢業要修滿幾學分」時，真正有答案的那段根本不在 context 裡。
 *
 * 所以把標題正規化後分組，每組只取最高分的代表。這不是通用的 MMR，
 * 但針對「同一規定的各年度版本」這種結構化重複很有效，而且可解釋。
 */
function familyKey(chunk: ScoredChunk): string {
  const normalized = chunk.title
    // 112入學：共同必修與通識 → 共同必修與通識
    .replace(/^\d{2,3}\s*入學[：:]\s*/, "")
    // 去掉續片編號，讓同一段落的各片視為一家
    .replace(/（續\s*\d*）/g, "")
    .trim();

  return `${chunk.docId}|${normalized}`;
}

function diversify(scored: ScoredChunk[]): ScoredChunk[] {
  const best = new Map<string, ScoredChunk>();

  for (const chunk of scored) {
    const key = familyKey(chunk);
    const current = best.get(key);
    if (!current || chunk.score > current.score) best.set(key, chunk);
  }

  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** 完整相似度排序，供混合檢索在去重與截取候選前進行字面比對。 */
export function scoreChunks(queryVector: number[], model: EmbeddingModel): ScoredChunk[] {
  const index = requireEmbeddingIndex(model);
  if (queryVector.length !== index.dimensions) {
    throw new Error(
      `查詢向量與索引的維度不符：查詢是 ${queryVector.length} 維，` +
      `${model.provider}/${model.model} 的索引是 ${index.dimensions} 維。${REBUILD_HINT}`,
    );
  }
  const query = normalize(queryVector);

  const rows = database
    .prepare(`
      SELECT id, doc_id, title, source, effective_year, text, embedding
      FROM kb_chunks WHERE provider = ? AND model = ?
    `)
    .all(model.provider, model.model) as Array<{
      id: string;
      doc_id: string;
      title: string;
      source: string;
      effective_year: string;
      text: string;
      embedding: Uint8Array;
    }>;
  if (rows.length === 0) throw new Error("知識庫索引已更新，請重試查詢。");

  const scored: ScoredChunk[] = [];

  for (const row of rows) {
    const vector = fromBlob(row.embedding);
    if (vector.length !== query.length) {
      throw new Error("查詢向量維度與知識庫索引不符，請重建索引。");
    }

    let dot = 0;
    for (let i = 0; i < vector.length; i++) dot += vector[i]! * query[i]!;

    scored.push({
      id: row.id,
      docId: row.doc_id,
      title: row.title,
      source: row.source,
      effectiveYear: row.effective_year,
      text: row.text,
      score: dot,
    });
  }

  return scored.sort((a, b) => b.score - a.score);
}

export function search(queryVector: number[], topK: number, model: EmbeddingModel): ScoredChunk[] {
  return diversify(scoreChunks(queryVector, model)).slice(0, topK);
}
