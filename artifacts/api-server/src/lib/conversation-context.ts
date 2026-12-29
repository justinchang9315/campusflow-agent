import type { CourseTimeFilter } from "./course-catalog/time-filter";

/**
 * 給分類器與回答器使用的短期對話記憶。
 *
 * 歷史內容永遠只是語意參考，不是規章來源，也不能授權工具動作。
 */
export type ConversationTurn = {
  user: string;
  assistant: string;
  courseBrowse?: CourseBrowseContext;
  followUpRequests?: string[];
};

export type CourseBrowseContext = {
  semester: string;
  topic?: string;
  showSchedule?: boolean;
  weekday?: number;
  englishOnly?: boolean;
  periodRange?: [number, number];
  timeFilter?: CourseTimeFilter;
  /** 課號前綴條件，例如 ID。追問時沿用，明講取消篩選才清掉。 */
  codePrefix?: string;
  /** 指定學分數的條件，字串以對齊快照欄位（例如 "2"）。 */
  credits?: string;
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

  const looksLikeFollowUp =
    FOLLOW_UP_PATTERN.test(current) ||
    (current.length <= 12 && /(呢|剛剛|剛才|前面)/.test(current));

  if (!looksLikeFollowUp || turns.length === 0) return current;
  const recent = turns.slice(-3);
  const context: string[] = [];
  for (const turn of recent.reverse()) {
    context.unshift(compact(turn.user, 200));
    if (!FOLLOW_UP_PATTERN.test(turn.user.trim())) break;
  }
  return `前文問題：${context.join("／")}\n目前追問：${current}`;
}
