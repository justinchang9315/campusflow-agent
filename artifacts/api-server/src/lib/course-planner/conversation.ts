/**
 * 把選課規劃接進對話（11_18Agent.md §12、§10）。
 *
 * 這個檔案是為了修掉一個很具體的失敗：學生問
 * 「根據我的修課紀錄幫我預排下學期的課表然後生成圖片給我」，
 * 系統回答「我無法生成課表或圖片」—— 而它其實**做得到**，
 * 只是那條路線不存在，問題被當成一般校務問題丟去 RAG，
 * 模型只看到學分數字，於是照它自己的認知說自己不會排課。
 *
 * 兩個設計決定：
 *
 *   1. **回答完全由程式產生，不呼叫模型。** 這一條路要講的是
 *      「你現在在哪一步、下一步按哪裡、我已經排出什麼」。那全部是
 *      系統自己的狀態，模型不可能比程式更清楚，讓它改寫只會引入
 *      「我無法生成課表」這類錯誤。也因此這條路不花 API 額度。
 *
 *   2. **下一步是一個按鈕，不是一份五步驟說明。** 使用者不會知道
 *      「上傳 → 預覽 → 確認 → 開始規劃選課 → 填條件 → 產生方案」
 *      這條路徑。所以回答帶 visual.actions，由伺服器決定連去哪裡。
 */
import {
  findActiveWorkspaceBySession,
  isWorkspaceLive,
} from "../agent-workspace/repository";
import type { AgentVisual } from "../agent-engine";
import { getCatalogStatus, listImportedSemesters } from "../course-catalog/repository";
import { getWorkspaceAcademicData } from "../student-records/session-store";
import { generateCoursePlans } from "./planner";
import { findPreferences } from "./preferences";
import { listPlans, savePlans } from "./store";
import { PLAN_STRATEGY_LABELS, type PlanStrategy } from "./types";

/**
 * 學生在規劃流程上的位置。
 *
 * 刻意用「卡在哪一步」而不是布林旗標的組合：回答要能直接說出
 * 下一步是什麼，而那是由最前面那個未完成的步驟決定的。
 */
export type PlanningStage =
  /** 還沒上傳修課紀錄，或摘要已過期被清除。 */
  | "NO_RECORD"
  /** 有摘要，但還沒設定規劃條件。 */
  | "NEEDS_PREFERENCES"
  /** 條件設好了，但目標學期沒有開課目錄，排不出課。 */
  | "NO_CATALOG"
  /** 已經有方案。 */
  | "READY";

export type PlanSummary = {
  planId: string;
  label: string;
  strategy: PlanStrategy;
  totalCredits: number;
  courseCount: number;
  passed: boolean;
  explanation?: string[];
  /** 最多列前幾門，給對話裡的摘要用。 */
  highlights: Array<{ courseCode: string; courseName: string; credits: number | null; reason?: string }>;
};

export type PlanningSnapshot = {
  stage: PlanningStage;
  workspaceId: string | null;
  targetSemester: string | null;
  availableSemesters: string[];
  plans: PlanSummary[];
  /** 這一次有沒有真的跑了規劃器（用來決定回答的語氣）。 */
  generatedNow: boolean;
  /** 需要學生自己決定的條件矛盾。 */
  conflicts: Array<{ courseCode: string; courseName: string; reason: string }>;
};

const MAX_HIGHLIGHTS = 6;

/**
 * 從登入 session 解析出目前的規劃狀態。
 *
 * **會有副作用：** 條件都齊了但還沒有任何方案時，這裡會真的跑一次規劃器
 * 並存下來。理由是學生問的是「幫我排課表」—— 只回一個連結等於要他再按
 * 一次才看到結果，那正是原本那個回答不好的地方。
 *
 * 不會動到已確認（CONFIRMED）的方案：`savePlans()` 只把草稿標成已被取代。
 */
export function buildPlanningSnapshot(
  sessionToken: string,
  now = Date.now(),
): PlanningSnapshot {
  const empty: PlanningSnapshot = {
    stage: "NO_RECORD",
    workspaceId: null,
    targetSemester: null,
    availableSemesters: listImportedSemesters(),
    plans: [],
    generatedNow: false,
    conflicts: [],
  };

  const workspace = findActiveWorkspaceBySession(sessionToken, now);
  if (!workspace || !isWorkspaceLive(workspace, now)) return empty;

  const academic = getWorkspaceAcademicData(workspace.id);
  if (!academic) return empty;

  const preferences = findPreferences(workspace.id);
  if (!preferences) {
    return {
      ...empty,
      stage: "NEEDS_PREFERENCES",
      workspaceId: workspace.id,
    };
  }

  if (!getCatalogStatus(preferences.targetSemester, now)) {
    return {
      ...empty,
      stage: "NO_CATALOG",
      workspaceId: workspace.id,
      targetSemester: preferences.targetSemester,
    };
  }

  const existing = listPlans(workspace.id);
  let generatedNow = false;
  let conflicts: PlanningSnapshot["conflicts"] = [];
  let plans = existing;

  if (existing.length === 0) {
    const generated = generateCoursePlans({
      workspaceId: workspace.id,
      profile: academic.profile,
      summary: academic.summary,
      preferences,
      version: workspace.planVersion + 1,
      now,
    });
    savePlans(workspace.id, generated.plans, now);
    conflicts = generated.preferenceConflicts;
    plans = listPlans(workspace.id);
    generatedNow = true;
  }

  return {
    stage: "READY",
    workspaceId: workspace.id,
    targetSemester: preferences.targetSemester,
    availableSemesters: empty.availableSemesters,
    generatedNow,
    conflicts,
    plans: plans
      .filter((entry) => entry.status !== "SUPERSEDED")
      .map((entry) => ({
        planId: entry.plan.planId,
        label: entry.plan.label,
        strategy: entry.plan.strategy,
        totalCredits: entry.plan.totalCredits,
        courseCount: entry.plan.courses.length,
        passed: entry.plan.validation.passed,
        explanation: entry.plan.explanation,
        highlights: entry.plan.courses
          .slice(0, MAX_HIGHLIGHTS)
          .map((course) => ({
            courseCode: course.courseCode,
            courseName: course.courseName,
            credits: course.credits,
            reason: course.reason,
          })),
      })),
  };
}

// ---------------------------------------------------------------------------
// 回答
// ---------------------------------------------------------------------------

/**
 * 「不產生圖片」要講清楚，但不能只說「我做不到」。
 *
 * 學生要的是一張看得懂的課表，圖片只是他想到的載體。系統給的是可點選、
 * 可改、改完會重新驗證的課表 —— 那比一張圖片更接近他要的東西，
 * 所以回答要說明這個差別，而不是停在拒絕。
 */
const IMAGE_NOTE =
  "課表不是用圖片給你的，是一張可以點、可以改的週課表 —— " +
  "點一門課會看到為什麼推薦它、依據哪份文件、有什麼要注意；" +
  "移掉或換一門之後系統會立刻重新檢查衝堂與學分上下限。" +
  "圖片做不到這些，所以沒有做成圖片。";

const DISCLAIMER =
  "課表只是規劃參考，不會替你送出選課，也不取代系辦的正式認定。";

export type PlanningReply = {
  state: string;
  outcome: string;
  answer: string;
  visual: AgentVisual;
};

/** 步驟列，依目前階段標狀態。整合「怎麼開始」那五步到一個圖裡。 */
function steps(stage: PlanningStage): AgentVisual["steps"] {
  const order: PlanningStage[] = [
    "NO_RECORD",
    "NEEDS_PREFERENCES",
    "READY",
  ];
  const current = stage === "NO_CATALOG" ? "NEEDS_PREFERENCES" : stage;
  const index = order.indexOf(current);

  const mark = (position: number) =>
    position < index ? ("done" as const) : position === index ? ("active" as const) : ("pending" as const);

  return [
    {
      id: "s1",
      label: "上傳並確認修課紀錄",
      detail:
        "校務系統匯出的「畢業資格審查個人詳細報表」PDF。只在記憶體解析，姓名與學號不會進入摘要。",
      status: mark(0),
    },
    {
      id: "s2",
      label: "確認規劃條件",
      detail:
        "目標學期、目前年級、希望的學分或負荷。年級要你自己確認 —— 休學、延畢與轉系都會讓推算錯。",
      status: mark(1),
    },
    {
      id: "s3",
      label: "產生並調整方案",
      detail:
        "程式依畢業缺口與實際開課排出 Plan A／B／C，你可以鎖定、移除或換課，每次變更都重新驗證。",
      status: mark(2),
    },
  ];
}

export function renderPlanningReply(snapshot: PlanningSnapshot): PlanningReply {
  const base = { state: "ANSWERED", visualSteps: steps(snapshot.stage) };

  if (snapshot.stage === "NO_RECORD") {
    return {
      state: base.state,
      outcome: "已說明排課表需要的資料；未假設任何修課紀錄。",
      answer: [
        "可以，排課表是這個系統做得到的事。",
        "",
        "不過我現在看不到你的修課紀錄，所以還不能排 —— 我不會猜你的年級、" +
          "入學年度或已經修過哪些課，那些猜錯會讓整張課表失去意義。",
        "",
        "請點下面的「上傳修課資料」，上傳校務系統匯出的「畢業資格審查個人詳細報表」PDF。" +
          "解析只在記憶體進行，姓名與學號不會被收進摘要，你會先看到預覽再決定要不要確認。",
        "",
        IMAGE_NOTE,
        "",
        DISCLAIMER,
      ].join("\n"),
      visual: {
        kind: "flow",
        title: "排課表的三個步驟",
        summary: "目前卡在第一步：系統還沒有你的修課紀錄。",
        steps: base.visualSteps,
        actions: [
          {
            label: "上傳修課資料",
            href: "#student-records",
            hint: "會開啟上傳對話框，先閱讀資料使用說明再決定",
          },
        ],
      },
    };
  }

  if (snapshot.stage === "NEEDS_PREFERENCES") {
    return {
      state: base.state,
      outcome: "修課摘要已就緒；等待學生確認規劃條件。",
      answer: [
        "可以。你的修課紀錄已經確認過了，所以我現在只差幾個條件就能排。",
        "",
        "需要你確認的是：目標學期、你這學期的實際年級、希望的總學分或負荷程度。" +
          "年級要你自己選 —— 系統會依入學年度給一個建議值，但休學、延畢與轉系都會讓" +
          "推算錯，而這個數字決定學則的學分上下限。",
        "",
        "另外可以選填發展方向（乙組的三個特色學程：電信工程、智慧資訊、高頻技術，" +
          "或研究所準備）、" +
          "整天不想排課的星期，以及一定要修或不想選的課號。",
        "",
        IMAGE_NOTE,
        "",
        DISCLAIMER,
      ].join("\n"),
      visual: {
        kind: "flow",
        title: "排課表的三個步驟",
        summary: "目前卡在第二步：還需要你確認幾個規劃條件。",
        steps: base.visualSteps,
        actions: [
          {
            label: "設定規劃條件",
            href: `/workspace/${snapshot.workspaceId}`,
            hint: "填完會直接排出 Plan A／B／C",
          },
        ],
      },
    };
  }

  if (snapshot.stage === "NO_CATALOG") {
    const available =
      snapshot.availableSemesters.length > 0
        ? `目前有開課資料的學期是：${snapshot.availableSemesters.join("、")}。`
        : "目前系統裡沒有任何學期的開課資料。";
    return {
      state: base.state,
      outcome: "目標學期沒有開課目錄；未以其他學期的課程替代。",
      answer: [
        `你設定的目標學期是 ${snapshot.targetSemester}，但系統沒有那個學期的開課資料，所以排不出課表。`,
        "",
        `${available}我不會拿別的學期的課來替代 —— 課程每學期都會異動，` +
          "用舊學期的清單排出來的課表看起來正常，但你實際上選不到那些課。",
        "",
        "請到規劃頁改成有資料的學期，或等那個學期的開課清單匯入之後再排。",
        "",
        DISCLAIMER,
      ].join("\n"),
      visual: {
        kind: "flow",
        title: "排課表的三個步驟",
        summary: `目標學期 ${snapshot.targetSemester} 沒有開課資料。`,
        steps: base.visualSteps,
        actions: [
          {
            label: "調整規劃條件",
            href: `/workspace/${snapshot.workspaceId}`,
            hint: "改成有開課資料的學期",
          },
        ],
      },
    };
  }

  // --- READY ---
  const lines: string[] = [];
  lines.push(
    snapshot.generatedNow
      ? `排好了。依你確認過的修課紀錄與 ${snapshot.targetSemester} 實際開課的課程，排出 ${snapshot.plans.length} 個方案：`
      : `你的 ${snapshot.targetSemester} 課表已經排過了，目前有 ${snapshot.plans.length} 個方案：`,
  );
  lines.push("");

  for (const plan of snapshot.plans) {
    lines.push(
      `**${plan.label}** — ${plan.totalCredits} 學分、${plan.courseCount} 門` +
        (plan.passed ? "" : "（有必須先解決的問題，還不能確認）"),
    );
    lines.push("");
    if (plan.explanation?.length) {
      lines.push(...plan.explanation.map((reason) => `- ${reason}`), "");
    }
    for (const course of plan.highlights) {
      lines.push(
        `- ${course.courseName}（${course.courseCode}，${course.credits ?? "學分未知"}${
          course.credits === null ? "" : " 學分"
        }）${course.reason ? `。${course.reason}` : ""}`,
      );
    }
    if (plan.courseCount > plan.highlights.length) {
      lines.push(`- 另外 ${plan.courseCount - plan.highlights.length} 門可在週課表查看完整理由。`);
    }
    lines.push("");
  }

  if (snapshot.conflicts.length > 0) {
    lines.push(
      "有一件事要你自己決定：" +
        snapshot.conflicts
          .map((item) => `${item.courseCode} ${item.courseName} —— ${item.reason}`)
          .join("；") +
        " 我沒有替你二選一。",
    );
    lines.push("");
  }

  lines.push(
    "完整的週課表、每一門課的推薦理由、依據來源與警告都在規劃頁。" +
      "整張課表是程式算的 —— 畢業缺口、是否修過、衝堂、學分上下限都由程式判定，不是我心算的。",
  );
  lines.push("");
  lines.push(
    "兩件要先知道：開課目錄只含電機系的開課班別，所以通識、共同必修、院必修與外語" +
      "排不進來；正式的先修、擋修與限修規則系統查不到，所以每一門課的先修都標成" +
      "「尚待人工確認」—— 那不表示沒有先修條件。",
  );
  lines.push("");
  lines.push(IMAGE_NOTE);
  lines.push("");
  lines.push(DISCLAIMER);

  return {
    state: base.state,
    outcome: snapshot.generatedNow
      ? `已產生 ${snapshot.plans.length} 個通過驗證的課表方案。`
      : `已列出 ${snapshot.plans.length} 個既有的課表方案。`,
    answer: lines.join("\n"),
    visual: {
      kind: "metrics",
      title: `${snapshot.targetSemester} 課表方案`,
      summary:
        "學分與門數由程式計算；方案內容與警告以規劃頁為準。",
      metrics: snapshot.plans.map((plan) => ({
        label: PLAN_STRATEGY_LABELS[plan.strategy],
        value: plan.totalCredits,
        unit: "學分",
        hint: `${plan.courseCount} 門${plan.passed ? "" : "，有待解決問題"}`,
      })),
      actions: [
        {
          label: "打開週課表",
          href: `/workspace/${snapshot.workspaceId}`,
          hint: "可以鎖定、移除、換課，每次變更都會重新驗證",
        },
      ],
    },
  };
}
