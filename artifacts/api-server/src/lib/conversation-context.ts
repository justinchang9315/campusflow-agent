/**
 * 給分類器與回答器使用的短期對話記憶。
 *
 * 歷史內容永遠只是語意參考，不是規章來源，也不能授權工具動作。
 */
export type ConversationTurn = {
  user: string;
  assistant: string;
};

const FOLLOW_UP_PATTERN =
  /^(那|那麼|這|這個|剛才|上述|前面|它|所以|如果|還有|另外|第[一二三四五六七八九十\d]+點|可以再|能再)/;

export function escapePromptText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function compact(value: string, maxLength: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function formatConversationHistory(
  turns: ConversationTurn[],
  maxTurns = 4,
): string {
  if (maxTurns <= 0 || turns.length === 0) return "（無前文）";

  return turns
    .slice(-maxTurns)
    .map(
      (turn, index) =>
        `<turn index="${index + 1}">\n` +
        `<user>${escapePromptText(compact(turn.user, 500))}</user>\n` +
        `<assistant>${escapePromptText(compact(turn.assistant, 800))}</assistant>\n` +
        `</turn>`,
    )
    .join("\n");
}

/**
 * 「那大四呢？」這類追問本身不適合拿去做 embedding；只在明顯是追問時
 * 補上上一個使用者問題，避免一般新問題被舊主題污染。
 */
export function buildRetrievalQuestion(
  question: string,
  turns: ConversationTurn[],
): string {
  const current = question.trim();
  const previous = turns.at(-1)?.user.trim();
  if (!previous) return current;

  const looksLikeFollowUp =
    FOLLOW_UP_PATTERN.test(current) ||
    (current.length <= 12 && /(呢|剛剛|剛才|前面)/.test(current));
  if (!looksLikeFollowUp) return current;

  return `前一個問題：${previous.slice(0, 500)}\n目前追問：${current}`;
}
