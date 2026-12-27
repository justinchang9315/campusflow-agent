import { DEFAULT_LANGUAGE, type Language } from "../auth";
import { t } from "../i18n";

export type GroundedStatement = {
  text: string;
  citationIds: string[];
};

export type GroundedDraft = {
  directAnswer: GroundedStatement;
  keyPoints: GroundedStatement[];
  caveats: string[];
  followUpQuestion: string | null;
  nextSteps?: string[];
};

export const GROUNDING_FOOTER =
  "提醒：這是規章資料的初步整理，正式認定仍以教務處為準。";

function stripFences(text: string): string {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  return start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped;
}

function parseStatement(
  value: unknown,
  allowedIds: Set<string>,
): GroundedStatement | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.text !== "string" || !record.text.trim()) return null;
  if (!Array.isArray(record.citationIds) || record.citationIds.length === 0)
    return null;

  const citationIds = [
    ...new Set(
      record.citationIds.filter(
        (id): id is string => typeof id === "string" && allowedIds.has(id),
      ),
    ),
  ];
  if (citationIds.length !== record.citationIds.length) return null;

  return { text: record.text.trim(), citationIds };
}

export function parseGroundedDraft(
  raw: string,
  allowedCitationIds: string[],
): { draft: GroundedDraft | null; error: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return { draft: null, error: "事實草稿不是有效 JSON" };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { draft: null, error: "事實草稿不是物件" };
  }

  const record = parsed as Record<string, unknown>;
  const allowed = new Set(allowedCitationIds);
  const directAnswer = parseStatement(record.directAnswer, allowed);
  if (!directAnswer) return { draft: null, error: "直接回答缺少有效引用" };

  if (!Array.isArray(record.keyPoints) || !Array.isArray(record.caveats)) {
    return { draft: null, error: "事實草稿欄位不完整" };
  }

  const keyPoints = record.keyPoints.map((item) =>
    parseStatement(item, allowed),
  );
  if (keyPoints.some((item) => item === null)) {
    return { draft: null, error: "重點包含無效或未授權的引用" };
  }

  const caveats = record.caveats.filter(
    (item): item is string => typeof item === "string",
  );
  if (caveats.length !== record.caveats.length) {
    return { draft: null, error: "限制說明格式不正確" };
  }

  const followUpQuestion =
    record.followUpQuestion === null || record.followUpQuestion === undefined
      ? null
      : typeof record.followUpQuestion === "string"
        ? record.followUpQuestion.trim() || null
        : undefined;
  if (followUpQuestion === undefined) {
    return { draft: null, error: "追問欄位格式不正確" };
  }
  const nextSteps = Array.isArray(record.nextSteps)
    ? record.nextSteps.filter((item): item is string => typeof item === "string").slice(0, 3)
    : undefined;

  return {
    draft: {
      directAnswer,
      keyPoints: keyPoints as GroundedStatement[],
      caveats: caveats.map((item) => item.trim()).filter(Boolean),
      followUpQuestion,
      nextSteps,
    },
    error: null,
  };
}

function citations(ids: string[]): string {
  return ids.map((id) => `[${id}]`).join(" ");
}

/**
 * 不經模型的保底渲染。語氣編排失敗時走這裡，所以它也要認得語言 ——
 * 否則英文模式下一旦編排被擋，學生會突然收到一整段中文。
 */
export function renderGroundedDraft(draft: GroundedDraft, language: Language = DEFAULT_LANGUAGE): string {
  const paragraphs = [
    `${draft.directAnswer.text} ${citations(draft.directAnswer.citationIds)}`,
  ];

  if (draft.keyPoints.length > 0) {
    paragraphs.push(
      draft.keyPoints
        .map((point) => `- ${point.text} ${citations(point.citationIds)}`)
        .join("\n"),
    );
  }
  if (draft.caveats.length > 0) {
    paragraphs.push(draft.caveats.map((item) => `- ${item}`).join("\n"));
  }
  if (draft.followUpQuestion) paragraphs.push(draft.followUpQuestion);
  paragraphs.push(t("groundingFooter", language));

  return paragraphs.join("\n\n");
}

function numericTokens(value: string): string[] {
  const withoutCitations = value
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[A-Za-z][A-Za-z0-9_-]*#\d+/g, "")
    .replace(/^\s*\d+[.)、]\s*/gm, "");
  return withoutCitations.match(/\d+(?:[./-]\d+)*(?:\.\d+)?%?/g) ?? [];
}

/**
 * 數字驗證只需要草稿中的自然語言，不應把整個物件 JSON 化。
 * JSON.stringify 會把換行轉成字面上的 `\n`，使「1. 步驟一」這類
 * 清單序號不再位於行首，進而被誤判成來源沒有的新事實數字。
 */
function groundedDraftText(draft: GroundedDraft): string {
  return [
    draft.directAnswer.text,
    ...draft.keyPoints.map((point) => point.text),
    ...draft.caveats,
    draft.followUpQuestion ?? "",
  ].join("\n");
}

export function validateDraftNumbers(
  draft: GroundedDraft,
  sourcesById: ReadonlyMap<string, string>,
  /** 問句與個人摘要。提醒句常回述學生自己講的年度，那些數字也算有來源。 */
  reminderSourceText = "",
): { ok: boolean; reason: string | null } {
  const claims = [draft.directAnswer, ...draft.keyPoints];
  const tokensById = new Map<string, string[]>();
  for (const [index, claim] of claims.entries()) {
    const allowedNumbers = new Set<string>();
    for (const id of claim.citationIds) {
      const source = sourcesById.get(id);
      if (source === undefined) return { ok: false, reason: "草稿引用缺少來源內容" };
      const tokens = tokensById.get(id) ?? factNumbers(source);
      tokensById.set(id, tokens);
      for (const token of tokens) allowedNumbers.add(token);
    }
    if (factNumbers(claim.text).some((token) => !allowedNumbers.has(token))) {
      // 追蹤欄位而不記下原值，因為錯誤數字也可能來自私人修課資料。
      return { ok: false, reason: index === 0
        ? "直接回答包含其引用段落未支持的數字"
        : `第 ${index} 項重點包含其引用段落未支持的數字` };
    }
  }

  // caveats 與 followUpQuestion 依設計不帶引用，沒有可逐句核對的段落，只能
  // 退回較鬆的一層：數字至少要在全體證據、問句或個人摘要裡出現過。少了這層，
  // 提醒句裡捏造的數字不只自己沒被擋，還會進入 validateComposedAnswer 認可的
  // 數字集合，讓語氣編排把它搬進正文。
  const reminderNumbers = factNumbers(
    [...draft.caveats, draft.followUpQuestion ?? ""].join("\n"),
  );
  if (reminderNumbers.length > 0) {
    const allowed = new Set(factNumbers(reminderSourceText));
    for (const [id, source] of sourcesById) {
      const tokens = tokensById.get(id) ?? factNumbers(source);
      tokensById.set(id, tokens);
      for (const token of tokens) allowed.add(token);
    }
    if (reminderNumbers.some((token) => !allowed.has(token))) {
      return { ok: false, reason: "提醒或追問包含來源沒有的數字" };
    }
  }

  return { ok: true, reason: null };
}

function factNumbers(value: string): string[] {
  const normalized = value.normalize("NFKC")
    .replace(/\]\([^\r\n)]*\)/g, "]")
    .replace(/\[[A-Z][A-Z0-9_-]*#\d+\]|\b[A-Z][A-Z0-9_-]*#\d+/gi, "")
    .replace(/^[ \t]*\d+(?:[.)](?=[ \t])|、)[ \t]*/gm, "")
    .replace(/(?<![\d./-])(\d{2,4})\s*(?:年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日|[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{1,2}))(?![\d./-])/g,
      (_, year: string, month?: string, day?: string, slashMonth?: string, slashDay?: string) =>
        ` ${Number(year)}/${Number(month ?? slashMonth)}/${Number(day ?? slashDay)} `)
    .replace(/(?:([上下]午|中午|晚上)\s*)?(?<!\d)(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?(?![a-z]))?(?!\d)/gi,
      (raw, period: string | undefined, hour: string, minute: string, meridiem?: string) => {
        const hours = Number(hour);
        const marker = meridiem?.toLowerCase() ?? ({ 上午: "a", 中午: "p", 下午: "p", 晚上: "p" } as Record<string, string>)[period ?? ""];
        if (hours > 23 || Number(minute) > 59 || (meridiem && (hours < 1 || hours > 12))) return raw;
        const clock = marker && hours >= 1 && hours <= 12 ? hours % 12 + (marker === "p" ? 12 : 0) : hours;
        return ` ${clock}:${minute} `;
      });
  return normalized.match(/\d+(?::\d{2}|(?:[./-]\d+)*%?)/g) ?? [];
}

export function validateComposedAnswer(
  answer: string,
  draft: GroundedDraft,
  allowedCitationIds: string[],
): { ok: boolean; reason: string | null } {
  const trimmed = answer.trim();
  if (!trimmed) return { ok: false, reason: "語氣編排結果為空" };

  const cited = [...trimmed.matchAll(/\[([^\]]+)\]/g)].map(
    (match) => match[1]!,
  );
  if (cited.length === 0) return { ok: false, reason: "語氣編排遺漏引用" };

  const allowed = new Set(allowedCitationIds);
  const invalidCitation = cited.find((id) => !allowed.has(id));
  if (invalidCitation)
    return { ok: false, reason: `語氣編排加入未知引用：${invalidCitation}` };

  if (!draft.directAnswer.citationIds.some((id) => cited.includes(id))) {
    return { ok: false, reason: "直接結論的引用被移除" };
  }

  const draftNumbers = new Set(numericTokens(groundedDraftText(draft)));
  const unexpected = numericTokens(trimmed).filter(
    (token) => !draftNumbers.has(token),
  );
  if (unexpected.length > 0) {
    return {
      ok: false,
      reason: `語氣編排改寫或新增了數字：${[...new Set(unexpected)].join(", ")}`,
    };
  }

  return { ok: true, reason: null };
}
