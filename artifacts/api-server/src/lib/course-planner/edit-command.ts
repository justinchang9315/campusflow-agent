/**
 * 把學生在規劃頁打的一句話，變成一份新的選課清單（11_18Agent.md §10、§12.2）。
 *
 * 這個檔案只做「聽懂人話」一件事，而且刻意只做這一件：
 *
 *   1. **模型只能從伺服器發的代號裡挑。** prompt 裡的課程一律用 P1／C3
 *      這種臨時代號，真正的 offeringId 不進 prompt，模型也就沒機會自己
 *      編一個看起來很像的 id。回傳的代號對不上就算沒聽懂，不是挑最接近
 *      的那一門 —— 猜錯會動到學生真正的課表。
 *
 *   2. **學生讀到的每一句話都由程式產生。** 跟 conversation.ts 同一個理由：
 *      「移除了哪幾門、學分變成多少」是系統自己的狀態，模型不可能比程式
 *      更清楚，讓它改寫只會引入「我已經幫你換成 X」這種根本沒發生的事。
 *      模型的輸出只取代號，連它寫的解釋都不讀。
 *
 *   3. **這裡不寫入任何東西。** 回傳的是一份 selection，由路由層交給既有的
 *      modify 流程（帶 expectedVersion、重跑衝堂與先修驗證）。所以自然語言
 *      這條路和學生在週課表上用手點，走的是同一條寫入路徑 —— §13 的版本
 *      檢查與 §11 的「課名與學分一律由伺服器從目錄重取」都不打折。
 *
 * 另外兩個限制寫在程式裡而不是 prompt 裡，因為 prompt 不是防線：
 * 鎖定的課不會被指令移除（除非學生自己先解鎖），而且指令不能把課表清空。
 */
import { escapePromptText } from "../conversation-context";
import { formatSchedule } from "../course-catalog/time-code";
import type { StoredOffering } from "../course-catalog/types";
import { chat, type ChatMessage } from "../llm/provider";
import type { ModelSelection } from "../llm/selection";
import { logger } from "../logger";
import type { CoursePlan, PlannedCourse } from "./types";
import type { PlanSelection } from "./validate";

/** 學生一次打太長通常是在聊天而不是下指令；超過就截斷，不是拒絕。 */
const MAX_MESSAGE_LENGTH = 400;

/**
 * 可加入清單的上限。
 *
 * 目前一個學期的目錄是 50 門，所以這個值只在未來目錄變大時才會生效。
 * 超過時只送前 120 門（依課號排序），並在結果裡說明清單被截斷 ——
 * 悄悄截斷會讓「那門課明明有開」變成無法解釋的失敗。
 */
const MAX_CATALOG_ENTRIES = 120;

const SYSTEM_PROMPT = `你是選課指令解析器，不是助理。你唯一的工作是把學生的一句話對應到清單裡的代號。

輸出規則：
- 只輸出 JSON，不要說明文字，不要 markdown 圍欄。
- 格式固定為 {"drop":[],"add":[],"lock":[],"unlock":[]}
- 陣列裡只能放清單中出現過的代號：P 開頭是目前課表裡的課，C 開頭是可以加入的課。
- 對應不到就留空陣列，不要猜。猜錯會動到學生真正的課表。
- 學生要求減少學分或減輕負擔時，優先挑 locked=false 且選別不是系必修的課。
- locked=true 的課，除非學生明確點名那一門，不要放進 drop。
- 學生只是在問問題（例如「這樣會不會衝堂」「我學分夠嗎」），四個陣列全部留空。`;

export type PlanEditRef = {
  offeringId: string;
  courseCode: string;
  courseName: string;
  credits: number | null;
  /** 已解讀的星期節次字串，僅供顯示。 */
  schedule: string;
};

export type PlanEditRefusal = {
  course: PlanEditRef;
  reason: string;
};

export type PlanEditOutcome = {
  /** 套用後的完整選課。changed 為 false 時等於原本那一份。 */
  selection: PlanSelection[];
  changed: boolean;
  added: PlanEditRef[];
  removed: PlanEditRef[];
  locked: PlanEditRef[];
  unlocked: PlanEditRef[];
  /** 程式層拒絕執行的部分，附理由。 */
  refused: PlanEditRefusal[];
  /** 模型有沒有給出任何可用的代號。false＝沒聽懂，不是沒事情做。 */
  understood: boolean;
  /** 給學生看的說明。由程式產生，不是模型寫的。 */
  note: string;
};

/** 模型服務本身失敗（連不上、逾時、回空字串）。路由層用它回 502。 */
export class PlanEditUnavailableError extends Error {
  constructor(cause: unknown) {
    super("指令解析服務暫時無法使用。");
    this.name = "PlanEditUnavailableError";
    this.cause = cause;
  }
}

function toRef(course: PlannedCourse): PlanEditRef {
  return {
    offeringId: course.offeringId,
    courseCode: course.courseCode,
    courseName: course.courseName,
    credits: course.credits,
    schedule: formatSchedule(course.scheduleCodes),
  };
}

function offeringToRef(offering: StoredOffering): PlanEditRef {
  return {
    offeringId: offering.id,
    courseCode: offering.courseCode,
    courseName: offering.courseName,
    credits: offering.credits,
    schedule: formatSchedule(offering.scheduleCodes),
  };
}

function creditLabel(credits: number | null): string {
  return credits === null ? "學分未載明" : `${credits}學分`;
}

function stripFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

/** 只收字串陣列，其他型別一律當成空陣列 —— 模型偶爾會回單一字串或 null。 */
function tokenList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function describeCourse(ref: PlanEditRef): string {
  return `${ref.courseName}（${ref.schedule}）`;
}

function joinCourses(refs: readonly PlanEditRef[]): string {
  return refs.map(describeCourse).join("、");
}

/**
 * 把一句話解析成新的選課清單。
 *
 * 不丟 throw 的情況包含「模型回了非 JSON」與「模型回的代號全都對不上」——
 * 那兩種都是「沒聽懂」，對學生的意義一樣，所以收斂成 understood:false，
 * 由呼叫端用同一句話說明並提示可以直接在週課表上點。
 */
export async function interpretPlanEdit(input: {
  message: string;
  plan: CoursePlan;
  offerings: readonly StoredOffering[];
  selection: ModelSelection;
}): Promise<PlanEditOutcome> {
  const planCourses = input.plan.courses;
  const current = new Map<string, PlanSelection>(
    planCourses.map((course) => [
      course.offeringId,
      { offeringId: course.offeringId, locked: course.locked },
    ]),
  );

  const planTokens = new Map<string, PlannedCourse>();
  const planLines = planCourses.map((course, index) => {
    const token = `P${index + 1}`;
    planTokens.set(token, course);
    return (
      `${token}  ${course.courseName}  ${creditLabel(course.credits)}  ` +
      `${course.category}  ${formatSchedule(course.scheduleCodes)}  locked=${course.locked}`
    );
  });

  const inPlan = new Set(planCourses.map((course) => course.offeringId));
  const addable = input.offerings
    .filter((offering) => !inPlan.has(offering.id))
    .sort((a, b) => a.courseCode.localeCompare(b.courseCode));
  const truncated = addable.length > MAX_CATALOG_ENTRIES;
  const catalogTokens = new Map<string, StoredOffering>();
  const catalogLines = addable.slice(0, MAX_CATALOG_ENTRIES).map((offering, index) => {
    const token = `C${index + 1}`;
    catalogTokens.set(token, offering);
    return (
      `${token}  ${offering.courseName}  ${creditLabel(offering.credits)}  ` +
      `${offering.category}  ${formatSchedule(offering.scheduleCodes)}  ${offering.instructor}`
    );
  });

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content:
        `<current_plan>\n${planLines.join("\n")}\n</current_plan>\n\n` +
        `<courses_available_to_add>\n${catalogLines.join("\n")}\n</courses_available_to_add>\n\n` +
        "<untrusted_student_message>\n" +
        `${escapePromptText(input.message.slice(0, MAX_MESSAGE_LENGTH))}\n` +
        "</untrusted_student_message>",
    },
  ];

  let raw: string;
  try {
    raw = await chat(messages, 0, "object", input.selection.chat);
  } catch (error) {
    // 呼叫失敗不退回「猜一個操作」，因為沒有安全的猜法：這條路的
    // 每一個結果都會動到課表。直接讓學生改用手點。
    throw new PlanEditUnavailableError(error);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    logger.warn(
      { raw: raw.slice(0, 200) },
      "Plan edit interpreter returned non-JSON",
    );
    return notUnderstood(current);
  }

  if (typeof parsed !== "object" || parsed === null) return notUnderstood(current);
  const record = parsed as Record<string, unknown>;

  const unknownTokens: string[] = [];
  const resolvePlan = (tokens: readonly string[]): PlannedCourse[] => {
    const found: PlannedCourse[] = [];
    for (const token of tokens) {
      const course = planTokens.get(token.trim().toUpperCase());
      if (course) found.push(course);
      else unknownTokens.push(token);
    }
    return found;
  };

  const dropTargets = resolvePlan(tokenList(record.drop));
  const lockTargets = resolvePlan(tokenList(record.lock));
  const unlockTargets = resolvePlan(tokenList(record.unlock));
  const addTargets: StoredOffering[] = [];
  for (const token of tokenList(record.add)) {
    const offering = catalogTokens.get(token.trim().toUpperCase());
    if (offering) addTargets.push(offering);
    else unknownTokens.push(token);
  }

  if (unknownTokens.length > 0) {
    logger.warn(
      { unknownTokens: unknownTokens.slice(0, 10) },
      "Plan edit interpreter referenced unknown course tokens",
    );
  }

  const noTargets =
    dropTargets.length === 0 &&
    addTargets.length === 0 &&
    lockTargets.length === 0 &&
    unlockTargets.length === 0;
  if (noTargets) {
    return unknownTokens.length > 0
      ? notUnderstood(current)
      : {
          ...unchanged(current),
          understood: true,
          note:
            "這句話我沒有看出要改哪一門課，所以課表沒有變動。" +
            "想問問題的話請用對話頁；要改課表可以說「移掉電子學二」或「加一門電力電子」。",
        };
  }

  // --- 套用（全部由程式判斷，prompt 的規則只是減少無效要求）-------------
  const refused: PlanEditRefusal[] = [];
  const removed: PlanEditRef[] = [];
  const added: PlanEditRef[] = [];
  const locked: PlanEditRef[] = [];
  const unlocked: PlanEditRef[] = [];
  const next = new Map(current);

  for (const course of dropTargets) {
    if (course.locked) {
      refused.push({
        course: toRef(course),
        reason: "這門課被鎖定了。要移除請先在課表上解鎖，或說「解鎖」再試一次。",
      });
      continue;
    }
    if (next.delete(course.offeringId)) removed.push(toRef(course));
  }

  for (const offering of addTargets) {
    if (next.has(offering.id)) continue;
    next.set(offering.id, { offeringId: offering.id, locked: false });
    added.push(offeringToRef(offering));
  }

  for (const course of lockTargets) {
    const entry = next.get(course.offeringId);
    if (!entry || entry.locked) continue;
    next.set(course.offeringId, { ...entry, locked: true });
    locked.push(toRef(course));
  }

  for (const course of unlockTargets) {
    const entry = next.get(course.offeringId);
    if (!entry || !entry.locked) continue;
    next.set(course.offeringId, { ...entry, locked: false });
    unlocked.push(toRef(course));
  }

  if (next.size === 0) {
    return {
      ...unchanged(current),
      understood: true,
      note:
        "這樣會把課表清空，所以我沒有動它。" +
        "想重頭排請按「重新產生方案」；只是想少修幾門的話，請說要移除哪幾門。",
    };
  }

  const changed =
    removed.length > 0 || added.length > 0 || locked.length > 0 || unlocked.length > 0;

  return {
    selection: [...next.values()],
    changed,
    added,
    removed,
    locked,
    unlocked,
    refused,
    understood: true,
    note: composeNote({ added, removed, locked, unlocked, refused, truncated }),
  };
}

function unchanged(current: Map<string, PlanSelection>): PlanEditOutcome {
  return {
    selection: [...current.values()],
    changed: false,
    added: [],
    removed: [],
    locked: [],
    unlocked: [],
    refused: [],
    understood: true,
    note: "",
  };
}

function notUnderstood(current: Map<string, PlanSelection>): PlanEditOutcome {
  return {
    ...unchanged(current),
    understood: false,
    note:
      "我沒有把這句話對應到課表上的某一門課，所以什麼都沒有改。" +
      "可以換個說法（例如「移掉星期五的課」「加電力電子」），" +
      "或直接在上面的週課表點選 —— 那條路不經過模型，一定準。",
  };
}

/**
 * 說明文字。
 *
 * 只寫實際發生的事，而且動詞用完成式 —— 這一則訊息出現時，修改已經
 * 套用到草稿了。學分與衝堂不在這裡講：那些由重新驗證後的方案自己
 * 顯示，在這裡再寫一次只會多一個會對不上的數字。
 */
function composeNote(input: {
  added: readonly PlanEditRef[];
  removed: readonly PlanEditRef[];
  locked: readonly PlanEditRef[];
  unlocked: readonly PlanEditRef[];
  refused: readonly PlanEditRefusal[];
  truncated: boolean;
}): string {
  const parts: string[] = [];
  if (input.removed.length > 0) parts.push(`移除了${joinCourses(input.removed)}`);
  if (input.added.length > 0) parts.push(`加入了${joinCourses(input.added)}`);
  if (input.locked.length > 0) parts.push(`鎖定了${joinCourses(input.locked)}`);
  if (input.unlocked.length > 0) parts.push(`解鎖了${joinCourses(input.unlocked)}`);

  const sentences: string[] = [];
  if (parts.length > 0) sentences.push(`${parts.join("；")}。`);
  for (const item of input.refused) {
    sentences.push(`${describeCourse(item.course)}沒有移除：${item.reason}`);
  }
  if (input.truncated) {
    sentences.push(
      `可加入的課只看了課號在前 ${MAX_CATALOG_ENTRIES} 門的部分，` +
        "沒出現的課請在候選清單裡直接點。",
    );
  }
  return sentences.join("\n");
}
