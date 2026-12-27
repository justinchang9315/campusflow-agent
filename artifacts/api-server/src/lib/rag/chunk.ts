/**
 * 把 knowledge/*.md 切成可檢索的段落。
 *
 * 切法刻意「照標題切」而不是固定字數切：校規本來就是條文結構，
 * 一條規定完整落在一個 chunk 裡，引用時才能指到「哪一條」而不是「某 500 字」。
 *
 * 表格要特別處理。原本只按空行分段，而 Markdown 表格的列與列之間沒有空行，
 * 所以整張表會變成「一個段落」切不開 —— 實測有 9 段超過 900 字，最大 2408 字。
 * 一段塞 40 個課號的 embedding 會被嚴重稀釋：它「關於所有課」等於「不特別關於
 * 哪一課」。後果是門檻的可分離區間只剩 ±0.0096，一個完全合理的問題會因為
 * 相似度差千分之一而被判定查無依據。
 *
 * 所以表格改成按列切，每片都重複帶上表頭 —— 否則切出來的片段只有一堆數字，
 * 不知道那些欄位是什麼意思。
 */
export type ParsedDoc = {
  id: string;
  title: string;
  source: string;
  effectiveYear: string;
  chunks: Array<{ id: string; title: string; text: string }>;
};

const MAX_CHARS = 900;

/** 低於這個長度的片段沒有獨立檢索價值，會被併進相鄰片段。 */
const MIN_PART_CHARS = 280;

function parseFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { meta: {}, body: raw };

  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
    if (key) meta[key] = value;
  }

  return { meta, body: raw.slice(match[0].length) };
}

const isTableLine = (line: string) => /^\s*\|/.test(line);

/** Markdown 表格的分隔列，例如 | --- | --- | */
const isSeparatorLine = (line: string) => /^\s*\|[\s|:-]+\|?\s*$/.test(line);

type Block =
  | { kind: "text"; text: string }
  | { kind: "table"; header: string[]; rows: string[] };

/**
 * 把 section 的內文拆成「文字段落」與「表格」兩種區塊。
 * 表格的表頭（含分隔列）單獨留著，切列時要重複貼上。
 */
function toBlocks(text: string): Block[] {
    const blocks: Block[] = [];
  const lines = text.split(/\r?\n/);

  let textBuffer: string[] = [];

  const flushText = () => {
    const joined = textBuffer.join("\n").trim();
    if (joined) blocks.push({ kind: "text", text: joined });
    textBuffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    if (!isTableLine(line)) {
      textBuffer.push(line);
      continue;
    }

    // 收集連續的表格列
    const tableLines: string[] = [];
    while (i < lines.length && isTableLine(lines[i]!)) {
      tableLines.push(lines[i]!);
      i++;
    }
    i--; // 外層迴圈會再 ++

    flushText();

    // 表頭 = 第一列，加上緊接著的分隔列（若有）
    const header: string[] = [];
    if (tableLines.length > 0) header.push(tableLines[0]!);
    if (tableLines.length > 1 && isSeparatorLine(tableLines[1]!)) header.push(tableLines[1]!);

    blocks.push({ kind: "table", header, rows: tableLines.slice(header.length) });
  }

  flushText();
  return blocks;
}

/** 把文字段落按句子切，用於單一段落本身就超長的情況。 */
function splitText(text: string, budget: number): string[] {
  if (text.length <= budget) return [text];

  const pieces: string[] = [];
  let buffer = "";

  // 中文句讀優先，其次換行
  for (const sentence of text.split(/(?<=[。；！？\n])/)) {
    if (buffer && buffer.length + sentence.length > budget) {
      pieces.push(buffer.trim());
      buffer = "";
    }
    buffer += sentence;
  }

  if (buffer.trim()) pieces.push(buffer.trim());
  return pieces;
}

/** 表格按列切，每片重複帶上表頭。 */
function splitTable(block: Extract<Block, { kind: "table" }>, budget: number): string[] {
  const headerText = block.header.join("\n");
  const headerCost = headerText.length + 1;

  const pieces: string[] = [];
  let rows: string[] = [];
  let size = headerCost;

  const flush = () => {
    if (rows.length === 0) return;
    pieces.push([headerText, ...rows].join("\n"));
    rows = [];
    size = headerCost;
  };

  for (const row of block.rows) {
    // 至少放一列，否則超長的單列會造成空片段
    if (rows.length > 0 && size + row.length + 1 > budget) flush();
    rows.push(row);
    size += row.length + 1;
  }
  flush();

  return pieces.length > 0 ? pieces : [headerText];
}

/**
 * 一個 section 太長時切成多片，每片都帶標題前綴以保留上下文。
 * 標題與前綴會佔掉預算，所以實際內容預算要扣掉。
 */
function splitSection(heading: string, text: string, prefixCost: number): string[] {
  const budget = Math.max(200, MAX_CHARS - prefixCost);

  if (text.length <= budget) return [text];

  // 先展開成「不超過預算」的最小單位
  const units: string[] = [];
  for (const block of toBlocks(text)) {
    if (block.kind === "table") {
      units.push(...splitTable(block, budget));
    } else {
      units.push(...splitText(block.text, budget));
    }
  }

  // 再貪婪合併回接近預算的片段
  const parts: string[] = [];
  let buffer = "";

  for (const unit of units) {
    if (buffer && buffer.length + unit.length + 2 > budget) {
      parts.push(buffer.trim());
      buffer = "";
    }
    buffer += (buffer ? "\n\n" : "") + unit;
  }
  if (buffer.trim()) parts.push(buffer.trim());

  // 把過短的片段併進相鄰片段。
  //
  // 貪婪合併會留下語意空殼：實測三年級開課那一節被切成「開課 13 門」142 字的
  // 開頭，加上課程表會超預算所以表格自己一段。結果問「大三下選什麼課」時檢索到
  // 那個開頭（標題匹配度高）而不是表格，回答變成「共 13 門，但課程名稱未提供」。
  //
  // 寧願讓一段略微超過預算，也不要產生一段只有數字沒有內容的碎片。
  const merged: string[] = [];
  for (const part of parts) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && (previous.length < MIN_PART_CHARS || part.length < MIN_PART_CHARS)) {
      merged[merged.length - 1] = `${previous}\n\n${part}`;
      continue;
    }
    merged.push(part);
  }

  // 續片在開頭補上標題，單獨被檢索出來時才知道在講什麼
  return merged.map((part, index) => (index === 0 ? part : `${heading}（續）\n${part}`));
}

/**
 * 替表格補上一行文字描述。
 *
 * embedding 是整段文字的平均，而表格的內容是 `| 114 | 128 | 69 |` 這種符號與
 * 數字，語意上近乎空白。實測 DEPT-GRAD#1（745 字，其中僅約 100 字是敘述、
 * 其餘是對照表）在問「畢業要修滿幾學分」時完全檢索不到 —— 輸給了同一份文件裡
 * 870 字全是學分敘述的附註段。
 *
 * 所以把表頭欄名展開成一句話插在表格前面，讓 embedding 有實際的詞可以匹配。
 */
function describeTables(text: string, heading: string): string {
  const lines = text.split("\n");
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];

    // 表頭的判準：本列是表格列，且下一列是分隔列
    if (isTableLine(line) && next !== undefined && isSeparatorLine(next)) {
      const columns = line
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean);

      if (columns.length > 0) {
        out.push(`（下表為${heading}，欄位：${columns.join("、")}）`);
      }
    }

    out.push(line);
  }

  return out.join("\n");
}

export function parseDocument(filename: string, raw: string): ParsedDoc {
  const legacyCitation = raw.split(/\r?\n/).findIndex((line) =>
    /^\s*(?:>\s*)?(?:[-*+]\s+)?(?:\*\*)?引用\s*ID(?:\*\*)?\s*[:：]/i.test(line));
  if (legacyCitation >= 0) {
    throw new Error(`${filename}:${legacyCitation + 1} 含舊版「引用 ID」標記。請移除該行後重新建索引。`);
  }
  const { meta, body } = parseFrontMatter(raw);

  const docId = meta.id ?? filename.replace(/\.md$/i, "");
  const docTitle = meta.title ?? docId;
  const titlePrefix = `【${docTitle}】\n`;

  const sections: Array<{ heading: string; text: string }> = [];
  let heading = docTitle;
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) sections.push({ heading, text });
    buffer = [];
  };

  for (const line of body.split(/\r?\n/)) {
    const headingMatch = line.match(/^#{2,3}\s+(.*)$/);
    if (headingMatch) {
      flush();
      heading = headingMatch[1]!.trim();
      buffer.push(line);
      continue;
    }
    buffer.push(line);
  }
  flush();

  const chunks: ParsedDoc["chunks"] = [];
  for (const section of sections) {
    const parts = splitSection(section.heading, section.text, titlePrefix.length);
    for (const [index, text] of parts.entries()) {
      chunks.push({
        id: `${docId}#${chunks.length}`,
        title: index === 0 ? section.heading : `${section.heading}（續 ${index}）`,
        // 前綴文件標題，讓單獨一段被檢索出來時仍知道自己屬於哪份規章
        text: `${titlePrefix}${describeTables(text, section.heading)}`,
      });
    }
  }

  return {
    id: docId,
    title: docTitle,
    source: meta.source ?? "",
    effectiveYear: meta.effectiveYear ?? "",
    chunks,
  };
}
