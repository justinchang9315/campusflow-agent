/**
 * 修課資料的短期記憶體儲存。
 *
 * 原始 PDF 從不進入這裡；解析完成後只暫存去識別化的結構化結果。
 *
 * 兩段式保存，刻意用不同的鍵（11_18Agent.md §5、§7）：
 *
 *   待確認預覽  以登入 session token 為鍵，15 分鐘 —— 此時還沒有 Workspace。
 *   已確認摘要  以 workspaceId 為鍵，期限由 Workspace 的 expires_at 決定。
 *
 * Workspace 綁 (user_id, 登入 session)，所以換瀏覽器或登出都看不到這份摘要；
 * 摘要本身仍然只在記憶體，不寫入硬碟、RAG 或對話紀錄。
 */
import { randomUUID } from "node:crypto";
import {
  createWorkspace,
  expireDueWorkspaces,
  findActiveWorkspaceBySession,
  isWorkspaceLive,
  transitionWorkspace,
} from "../agent-workspace/repository";
import type { Workspace } from "../agent-workspace/types";
import {
  buildStudentContext,
  DEFAULT_STUDENT,
  defaultStudentContextBlock,
  type StudentContextBlock,
} from "../student-context";
import { clearWorkspacePlans } from "../course-planner/store";
import { deletePreferences } from "../course-planner/preferences";
import { summarizeCredits } from "./calculate";
import {
  buildPersonalChunks,
  renderPersonalChunks,
  retrievePersonalChunks,
} from "./personal-index";
import type {
  CreditSummary,
  ParseResult,
  StudentAcademicProfile,
} from "./types";

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * 上傳前學生逐項勾選的同意。
 *
 * 記在伺服器端，而不是只留在前端 state —— 否則「已取得同意」這句話沒有任何
 * 憑據，而且 API 可以被繞過。撤回同意就是把這筆紀錄連同資料一起刪掉。
 */
export type RecordConsent = {
  parse: boolean;
  summary: boolean;
  externalLlm: boolean;
};

export function consentComplete(consent: RecordConsent): boolean {
  return consent.parse && consent.summary && consent.externalLlm;
}

type PendingRecord = {
  previewId: string;
  result: ParseResult;
  consent: RecordConsent;
  expiresAt: number;
};

type ConfirmedRecord = {
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  consent: RecordConsent;
  consentAt: string;
};

const pendingBySession = new Map<string, PendingRecord>();
const confirmedByWorkspace = new Map<string, ConfirmedRecord>();

function prunePending(sessionKey: string, now = Date.now()): void {
  const pending = pendingBySession.get(sessionKey);
  if (pending && pending.expiresAt <= now) pendingBySession.delete(sessionKey);
}

/**
 * 全表清掃。
 *
 * 只在「被存取時」檢查期限是不夠的：關掉瀏覽器就不再有人碰那把 key，
 * 資料會一直留在 process 記憶體裡。對外宣稱「15 分鐘／2 小時後失效」，
 * 就必須真的有東西在時間到的時候把它刪掉。
 *
 * 回傳被刪掉的筆數（預覽 + 已確認摘要）。
 */
export function sweepExpiredStudentRecords(now = Date.now()): number {
  let removed = 0;

  for (const [key, entry] of pendingBySession) {
    if (entry.expiresAt <= now) {
      pendingBySession.delete(key);
      removed += 1;
    }
  }

  // Workspace 到期 → 連帶刪掉它持有的私人摘要、課表方案與規劃偏好。
  for (const workspaceId of expireDueWorkspaces(now)) {
    clearWorkspacePlans(workspaceId);
    deletePreferences(workspaceId);
    if (confirmedByWorkspace.delete(workspaceId)) removed += 1;
  }

  return removed;
}

// unref：這個計時器不該讓行程無法結束。
setInterval(() => sweepExpiredStudentRecords(), SWEEP_INTERVAL_MS).unref();

export function createStudentRecordPreview(
  sessionKey: string,
  result: ParseResult,
  consent: RecordConsent,
) {
  prunePending(sessionKey);
  const entry: PendingRecord = {
    previewId: randomUUID(),
    result,
    consent,
    expiresAt: Date.now() + PREVIEW_TTL_MS,
  };
  pendingBySession.set(sessionKey, entry);

  return {
    status: "preview" as const,
    previewId: entry.previewId,
    expiresAt: new Date(entry.expiresAt).toISOString(),
    program: result.profile.program,
    entryYear: result.profile.entryYear,
    confidence: result.confidence,
    officialEarnedCredits: result.profile.officialEarnedCredits,
    officialTotalRequired: result.profile.officialTotalRequired,
    warnings: result.warnings,
    rowWarningCount: result.rowWarnings.length,
    unparsedRowCount: result.unparsedRows.length,
    untakenRequirementCount: result.profile.untakenRequirements.length,
    auditFindingCount: result.profile.auditFindings.length,
    records: result.profile.records.map((record) => ({
      academicYear: record.academicYear,
      semester: record.semester,
      courseCode: record.courseCode,
      courseName: record.courseName,
      courseType: record.courseType,
      credits: record.credits,
      status: record.status,
    })),
  };
}

function publicConfirmed(entry: ConfirmedRecord, workspace: Workspace) {
  return {
    status: "confirmed" as const,
    workspaceId: workspace.id,
    workspaceStatus: workspace.status,
    program: entry.profile.program,
    entryYear: entry.profile.entryYear,
    recordCount: entry.profile.records.length,
    confirmedAt: entry.profile.confirmedAt,
    consentAt: entry.consentAt,
    expiresAt: workspace.expiresAt,
    summary: {
      earnedCredits: entry.summary.earnedCredits,
      inProgressCredits: entry.summary.inProgressCredits,
      missingRequirements: entry.summary.missingRequirements,
      reconciliation: entry.summary.reconciliation,
      manualConfirmationCount: entry.summary.requiresManualConfirmation.length,
    },
  };
}

/**
 * 學生按下「確認無誤」。
 *
 * 這是 Workspace 的誕生點：
 *   - 這個 session 還沒有 Workspace            → 新建一個，直接進 COLLECTING_PREFERENCES。
 *   - 已有但還沒放進摘要（等待上傳中）        → 沿用它並轉換狀態。
 *   - 已有且已經放了摘要（學生重新上傳）      → 取消舊的、刪掉舊摘要，再開一個新的。
 *
 * 第三種情況刻意不沿用舊 Workspace：重新上傳是一份新的資料，
 * 應該重新計算 2 小時與 8 小時上限，而不是繼承一個快到期的殼。
 */
export function confirmStudentRecordPreview(
  sessionKey: string,
  previewId: string,
  userId: string,
) {
  prunePending(sessionKey);
  const pending = pendingBySession.get(sessionKey);
  if (!pending || pending.previewId !== previewId) return null;

  const existing = findActiveWorkspaceBySession(sessionKey);
  let workspace: Workspace;

  if (!existing) {
    workspace = createWorkspace({
      userId,
      sessionToken: sessionKey,
      status: "COLLECTING_PREFERENCES",
    });
  } else if (!confirmedByWorkspace.has(existing.id)) {
    const moved = transitionWorkspace(existing.id, "COLLECTING_PREFERENCES");
    // 轉換失敗（狀態已往前走）時不要硬塞，另開一個乾淨的 Workspace。
    if (moved.ok) {
      workspace = moved.workspace;
    } else {
      transitionWorkspace(existing.id, "CANCELLED");
      workspace = createWorkspace({
        userId,
        sessionToken: sessionKey,
        status: "COLLECTING_PREFERENCES",
      });
    }
  } else {
    confirmedByWorkspace.delete(existing.id);
    transitionWorkspace(existing.id, "CANCELLED");
    workspace = createWorkspace({
      userId,
      sessionToken: sessionKey,
      status: "COLLECTING_PREFERENCES",
    });
  }

  const profile: StudentAcademicProfile = {
    ...pending.result.profile,
    confirmedAt: new Date().toISOString(),
  };
  const entry: ConfirmedRecord = {
    profile,
    summary: summarizeCredits(profile),
    consent: pending.consent,
    consentAt: new Date().toISOString(),
  };

  pendingBySession.delete(sessionKey);
  confirmedByWorkspace.set(workspace.id, entry);
  return publicConfirmed(entry, workspace);
}

export function getStudentRecordStatus(sessionKey: string) {
  prunePending(sessionKey);
  const workspace = findActiveWorkspaceBySession(sessionKey);
  if (!workspace) return { status: "empty" as const };

  const entry = confirmedByWorkspace.get(workspace.id);
  if (!entry) {
    // Workspace 還活著但記憶體裡沒有摘要：行程重啟過，或摘要已被清除。
    return { status: "empty" as const };
  }
  return publicConfirmed(entry, workspace);
}

/** 清掉這個登入 session 的私人資料，並取消它的 Workspace（登出、手動刪除）。 */
export function clearStudentRecords(sessionKey: string): void {
  pendingBySession.delete(sessionKey);

  const workspace = findActiveWorkspaceBySession(sessionKey);
  if (!workspace) return;

  confirmedByWorkspace.delete(workspace.id);
  clearWorkspacePlans(workspace.id);
  deletePreferences(workspace.id);
  transitionWorkspace(workspace.id, "CANCELLED");
}

/**
 * 只刪掉某個 Workspace 持有的私人摘要，不動它的狀態。
 *
 * 給 Workspace 自己的完成／取消／過期路徑用：那些路徑負責寫狀態，
 * 這裡只負責確保記憶體裡的摘要在同一個動作中一起消失。
 */
export function clearWorkspaceRecord(workspaceId: string): boolean {
  // 方案與偏好都是這份摘要的衍生物（方案會明確列出還缺哪些必修），
  // 所以必須在同一個動作裡一起消失 —— 留下任何一個，
  // 「清除私人資料」就只是部分成立。
  clearWorkspacePlans(workspaceId);
  deletePreferences(workspaceId);
  return confirmedByWorkspace.delete(workspaceId);
}

export function hasWorkspaceRecord(workspaceId: string): boolean {
  return confirmedByWorkspace.has(workspaceId);
}

/**
 * 規劃器要用的已確認資料。
 *
 * 與 getStudentContextForWorkspace() 分開的理由：那一支的輸出是**給 LLM 的
 * 文字**，依問題檢索後只給幾段；這一支的輸出是**給確定性程式的結構**，
 * 需要完整的 profile 與 summary 才能算衝堂與學分。
 *
 * 兩支都檢查同一件事：Workspace 還活著、摘要還在、而且學生同意過。
 * 回 null 時規劃器必須停下來並要求重新上傳，不得用預設值硬算。
 */
export function getWorkspaceAcademicData(
  workspaceId: string,
): { profile: StudentAcademicProfile; summary: CreditSummary } | null {
  const entry = confirmedByWorkspace.get(workspaceId);
  if (!entry) return null;
  if (!entry.consent.summary) return null;
  return { profile: entry.profile, summary: entry.summary };
}

/**
 * 只把確定性計算後的必要摘要交給 LLM；不含姓名、學號、原始 PDF 或數值成績。
 *
 * 從「整份摘要」改成「依問題檢索片段」（個人 RAG，見 personal-index.ts）：
 * 問通識學分的人，他四年的修課紀錄不會離開這個行程。§7 的「不得揭露與問題
 * 無關的私人資料」因此從一條提示詞變成資料流上的事實。
 *
 * question 留空時（例如工作區自己要看進度）給預設的畢業進度視角。
 *
 * 沒有已確認資料時回傳預設背景，personalCitations 為空 —— 模型就沒有個人
 * 來源可引用，只能分年度說明或主動詢問。
 */
export function getStudentContextForWorkspace(
  workspace: Workspace | null,
  options: { question?: string; now?: number } = {},
): StudentContextBlock {
  const now = options.now ?? Date.now();
  if (!workspace || !isWorkspaceLive(workspace, now)) {
    return defaultStudentContextBlock();
  }

  const entry = confirmedByWorkspace.get(workspace.id);
  if (!entry) return defaultStudentContextBlock();

  // 同意是可撤回的：如果外部 LLM 那一項沒給，就不把私人摘要送進生成階段。
  if (!entry.consent.externalLlm) return defaultStudentContextBlock();

  const base = buildStudentContext({
    ...DEFAULT_STUDENT,
    program: entry.profile.program ?? DEFAULT_STUDENT.program,
    entryYear: entry.profile.entryYear,
  });

  const all = buildPersonalChunks(entry.profile, entry.summary);
  const retrieval = retrievePersonalChunks(options.question ?? "", all);

  return {
    personalCitations: retrieval.chunks.map((chunk) => ({
      id: chunk.id,
      title: chunk.title,
      text: chunk.text,
    })),
    text: [
      base,
      "資料狀態：學生已預覽並確認；以下為程式計算的私人必要摘要。",
      `私人資料檢索：共 ${all.length} 段，依這次的問題取出 ${retrieval.chunks.length} 段` +
        `${retrieval.usedFallback ? "（問題沒有明確對應的段落，改用畢業進度視角）" : ""}。` +
        "沒有列出的紀錄不在這次的可用範圍內，不得推測其內容。",
      retrieval.historyComplete
        ? "修課紀錄完整性：以下已包含這位學生全部學期的修課紀錄。" +
          "某門課不在裡面，就是他確實沒有修過，可以直接這樣回答。"
        : "修課紀錄完整性：以下不含逐學期修課紀錄。" +
          "因此不得判斷某門課修過或沒修過 —— 要說明這次沒有取出修課紀錄，並請他直接問那門課。",
      "用途限制：只回答目前學生的修課問題；每段都有自己的引用編號，敘述要引用對應的那一段。",
      "",
      renderPersonalChunks(retrieval.chunks),
    ].join("\n"),
  };
}

/**
 * 聊天頁用的入口：由登入 session 解析出 Workspace，再取摘要。
 *
 * 個人化問答在聊天頁與 Workspace 兩邊都要能用，但私人摘要只有一份、
 * 期限也只有一套 —— 兩個入口都收斂到 getStudentContextForWorkspace()。
 */
export function getStudentContextForSession(
  sessionKey: string,
  question?: string,
): StudentContextBlock {
  return getStudentContextForWorkspace(findActiveWorkspaceBySession(sessionKey), {
    question,
  });
}
