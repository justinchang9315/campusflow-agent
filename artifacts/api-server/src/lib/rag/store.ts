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

database.exec(`
  CREATE TABLE IF NOT EXISTS kb_chunks (
    id             TEXT PRIMARY KEY,
    doc_id         TEXT NOT NULL,
    title          TEXT NOT NULL,
    source         TEXT NOT NULL,
    effective_year TEXT NOT NULL,
    text           TEXT NOT NULL,
    embedding      BLOB NOT NULL,
    provider       TEXT NOT NULL,
    model          TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  )
`);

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

export function replaceDocument(
  docId: string,
  chunks: Array<Omit<KbChunk, "docId"> & { embedding: number[] }>,
  meta: { provider: string; model: string },
): void {
  const now = new Date().toISOString();

  database.prepare("DELETE FROM kb_chunks WHERE doc_id = ?").run(docId);

  const insert = database.prepare(`
    INSERT INTO kb_chunks
      (id, doc_id, title, source, effective_year, text, embedding, provider, model, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const chunk of chunks) {
    insert.run(
      chunk.id,
      docId,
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
}

/**
 * 刪掉不在 knowledge/ 裡的文件。
 *
 * replaceDocument 只覆蓋它看到的 doc_id，所以一旦某份文件改了 front matter 的
 * id（或整份被刪掉），舊段落會永遠留在索引裡而且仍可被檢索 —— Agent 會把
 * 已經不存在的條文當成現行規章引用。ingest 每次都呼叫這個函式收尾。
 */
export function pruneDocumentsExcept(keepDocIds: string[]): Array<{ docId: string; removed: number }> {
  const existing = database
    .prepare("SELECT doc_id, COUNT(*) AS n FROM kb_chunks GROUP BY doc_id")
    .all() as Array<{ doc_id: string; n: number }>;

  const keep = new Set(keepDocIds);
  const removed: Array<{ docId: string; removed: number }> = [];

  for (const row of existing) {
    if (keep.has(row.doc_id)) continue;
    database.prepare("DELETE FROM kb_chunks WHERE doc_id = ?").run(row.doc_id);
    removed.push({ docId: row.doc_id, removed: Number(row.n) });
  }

  return removed;
}

export function countChunks(): number {
  const row = database.prepare("SELECT COUNT(*) AS n FROM kb_chunks").get() as { n: number } | undefined;
  return row?.n ?? 0;
}

/** 索引是用哪個模型建的 — 用來擋「用 A 建索引、用 B 查詢」這種無聲錯誤。 */
export function indexFingerprint(): { provider: string; model: string } | null {
  const row = database
    .prepare("SELECT provider, model FROM kb_chunks LIMIT 1")
    .get() as { provider: string; model: string } | undefined;
  return row ?? null;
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

export function search(queryVector: number[], topK: number): ScoredChunk[] {
  const query = normalize(queryVector);

  const rows = database
    .prepare("SELECT id, doc_id, title, source, effective_year, text, embedding FROM kb_chunks")
    .all() as Array<{
      id: string;
      doc_id: string;
      title: string;
      source: string;
      effective_year: string;
      text: string;
      embedding: Uint8Array;
    }>;

  const scored: ScoredChunk[] = [];

  for (const row of rows) {
    const vector = fromBlob(row.embedding);
    if (vector.length !== query.length) continue;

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

  return diversify(scored.sort((a, b) => b.score - a.score)).slice(0, topK);
}
