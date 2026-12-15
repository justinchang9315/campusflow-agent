/**
 * 把規劃器包成受控的 Agent 工具（11_18Agent.md §10）。
 *
 * 這一層存在的唯一理由是 §2.2 與 §10 的那條界線：
 * **模型可以理解需求與解釋推薦，但不能自己決定身分，也不能自己送出課表。**
 *
 * 三個設計決定：
 *
 *   1. **身分來自伺服器建立的 context，不來自參數。**
 *      workspaceId、userId、session token 都在 PlannerToolContext 裡，
 *      由路由從 cookie 解析後注入。模型送進來的參數如果出現這些鍵，
 *      工具直接拒絕執行（見 IDENTITY_ARGUMENT_KEYS）—— 不是忽略它，
 *      是拒絕。忽略的話，一個試圖換 workspaceId 的呼叫看起來會像成功。
 *
 *   2. **save_course_plan 不是模型工具。** §10 的清單裡有它，但這裡刻意
 *      不提供：把一份課表存成「學生的方案」是學生的動作，要帶
 *      expectedVersion 走 HTTP 層（§13）。模型可以產生、驗證並解釋方案，
 *      確認是人按的。
 *
 *   3. **propose_planning_preferences 只回建議，不寫入。** §8 明寫
 *      「轉換結果必須顯示給學生確認，不能由 LLM 靜默修改規劃條件」，
 *      所以自然語言轉條件這件事在工具層的輸出是一份待確認的草案。
 */
import {
  findOffering,
  getCatalogStatus,
  listOfferings,
} from "../course-catalog/repository";
import { detectScheduleConflicts } from "../course-catalog/time-code";
import { checkPrerequisites, toLlmSummary } from "../student-records/calculate";
import type {
  CreditSummary,
  StudentAcademicProfile,
} from "../student-records/types";
import { computeCategoryGaps, generateCandidates } from "./candidates";
import { generateCoursePlans, revalidateSelection } from "./planner";
import {
  hasPrerequisiteData,
  listPrerequisiteRules,
  RULES_UNAVAILABLE_MESSAGE,
  ruleScope,
  toPrerequisiteRules,
} from "./prerequisites";
import { findCreditLimit, PLANNER_SCOPE_CAVEATS, suggestGrade } from "./rules";
import { validatePreferences } from "./preferences";
import type { PlanningPreferences } from "./types";

const DEPARTMENT_CODE = "312";

/**
 * 伺服器建立的工作區脈絡。
 *
 * 由路由填入，模型永遠看不到也送不進來。
 */
export type PlannerToolContext = {
  workspaceId: string;
  profile: StudentAcademicProfile;
  summary: CreditSummary;
  preferences: PlanningPreferences | null;
};

export type ToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

export type PlannerTool = {
  name: string;
  description: string;
  /** 參數名 → 說明。身分欄位不在這裡，也不接受。 */
  parameters: Record<string, string>;
  execute: (args: Record<string, unknown>) => ToolResult;
};

/**
 * 模型不得提供的參數名。
 *
 * 出現任何一個就拒絕整個呼叫。這些是「我是誰」的答案，而那個答案
 * 只能由 cookie 決定 —— 讓模型送進來等於把授權交給一段生成的文字。
 */
export const IDENTITY_ARGUMENT_KEYS = [
  "workspaceid",
  "userid",
  "user_id",
  "sessiontoken",
  "session_token",
  "sessionid",
  "session_id",
  "authsessionid",
  "auth_session_id",
  "cookie",
  "token",
] as const;

export function findIdentityArguments(
  args: Record<string, unknown>,
): string[] {
  return Object.keys(args).filter((key) =>
    (IDENTITY_ARGUMENT_KEYS as readonly string[]).includes(
      key.toLowerCase().replace(/-/g, "_"),
    ),
  );
}

const IDENTITY_REFUSAL =
  "工具不接受身分參數。工作區、使用者與登入狀態由伺服器從 cookie 決定，" +
  "不能由呼叫端指定。請移除這些參數後重試。";

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(String).map((item) => item.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------

export function createPlannerTools(
  context: PlannerToolContext,
): PlannerTool[] {
  const { profile, summary } = context;

  /** 包一層身分檢查，每個工具都走同一個閘門。 */
  const tool = (
    definition: Omit<PlannerTool, "execute"> & {
      run: (args: Record<string, unknown>) => ToolResult;
    },
  ): PlannerTool => ({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    execute: (args) => {
      const identity = findIdentityArguments(args ?? {});
      if (identity.length > 0) {
        return {
          ok: false,
          error: `${IDENTITY_REFUSAL}（收到：${identity.join("、")}）`,
        };
      }
      return definition.run(args ?? {});
    },
  });

  /** 需要規劃條件的工具共用這一段。 */
  const requirePreferences = ():
    | { ok: true; preferences: PlanningPreferences }
    | { ok: false; error: string } =>
    context.preferences
      ? { ok: true, preferences: context.preferences }
      : {
          ok: false,
          error:
            "還沒有規劃條件（目標學期、年級、學分或負荷）。請先請學生確認條件，" +
            "再呼叫這個工具 —— 不要自己假設一組條件。",
        };

  return [
    tool({
      name: "get_student_summary",
      description:
        "取得這個工作區已確認的修課摘要。不含姓名、學號與數值成績；" +
        "只有通過／未通過、各類別學分與報表的審查結論。",
      parameters: {},
      run: () => ({ ok: true, data: toLlmSummary(summary, profile) }),
    }),

    tool({
      name: "get_degree_gaps",
      description:
        "取得畢業缺口：可排課類別的學分差額、程式算出的缺口敘述，" +
        "以及系統無法判定、必須人工確認的項目。",
      parameters: {},
      run: () => ({
        ok: true,
        data: {
          categoryGaps: computeCategoryGaps(summary),
          missingRequirements: summary.missingRequirements,
          requiresManualConfirmation: summary.requiresManualConfirmation,
          reconciliation: summary.reconciliation,
          scopeCaveats: PLANNER_SCOPE_CAVEATS,
        },
      }),
    }),

    tool({
      name: "get_planning_preferences",
      description:
        "取得學生已確認的規劃條件。回 null 表示還沒設定 —— " +
        "此時不得自行假設條件，要先問學生。",
      parameters: {},
      run: () => ({
        ok: true,
        data: {
          preferences: context.preferences,
          suggestedGrade: suggestGrade(
            profile.entryYear,
            context.preferences?.targetSemester ?? "",
          ),
        },
      }),
    }),

    tool({
      name: "propose_planning_preferences",
      description:
        "把自然語言的條件整理成結構化草案並檢查合法性。" +
        "**這個工具不會儲存任何東西**：回傳的是待學生確認的草案，" +
        "必須顯示給學生、由他按下確認才會生效。",
      parameters: {
        targetSemester: "目標學期，例如 115-2",
        currentGrade: "學生自己說的年級（1–8）。學生沒說就不要填。",
        desiredCredits: "希望的總學分；沒有就給 null",
        workloadPreference: "light｜balanced｜heavy",
        careerGoals:
          "發展方向代碼的陣列，只能用 telecom（電信工程學程）、" +
          "smart-info（智慧資訊學程）、high-frequency（高頻技術學程）、" +
          "graduate-school、undecided",
        unavailableWeekdays: "整天不排課的星期，1–7",
        unavailableSlots: "不可上課的三碼時間代碼陣列",
        preferredCourseCodes: "一定要修的課號陣列",
        avoidedCourseCodes: "不想選的課號陣列",
        notes: "學生的補充說明原文",
      },
      run: (args) => {
        const validated = validatePreferences(args);
        if (!validated.ok) {
          return {
            ok: true,
            data: {
              accepted: false,
              requiresStudentConfirmation: true,
              errors: validated.errors,
              note: "這份草案還不合法。請把每一項錯誤用學生看得懂的話問清楚，不要自己補值。",
            },
          };
        }
        return {
          ok: true,
          data: {
            accepted: true,
            requiresStudentConfirmation: true,
            draft: validated.value,
            note:
              "這只是草案，系統沒有儲存。請把每一項條件讀給學生確認；" +
              "他按下確認之後才會套用。",
          },
        };
      },
    }),

    tool({
      name: "list_course_offerings",
      description:
        "查某個學期實際開設的課程。這是公開資料的鏡像：時間保留原始代碼、" +
        "沒有名額、學分抓不到就是 null。",
      parameters: {
        semester: "學期，例如 115-2",
        grade: "只看某個開課年級（選填）",
        courseCodes: "只看這些課號（選填）",
      },
      run: (args) => {
        const semester = String(args["semester"] ?? "").trim();
        if (!semester) {
          return { ok: false, error: "請指定 semester。" };
        }
        const status = getCatalogStatus(semester);
        if (!status) {
          return {
            ok: false,
            error: `沒有 ${semester} 的開課資料，這個學期的目錄還沒匯入。不要用別的學期代替。`,
          };
        }

        const gradeValue = Number(args["grade"]);
        const courseCodes = stringArray(args["courseCodes"]);

        return {
          ok: true,
          data: {
            semester,
            status,
            offerings: listOfferings(semester, {
              ...(Number.isInteger(gradeValue) && gradeValue > 0
                ? { grade: gradeValue }
                : {}),
              ...(courseCodes.length > 0 ? { courseCodes } : {}),
            }),
          },
        };
      },
    }),

    tool({
      name: "check_prerequisites",
      description:
        "檢查先修條件。沒有經核對的規則資料時會明說無法檢查 —— " +
        "那不表示這些課沒有先修條件。",
      parameters: {
        semester: "學期，用來決定規則適用範圍",
        courseCodes: "要檢查的課號陣列",
      },
      run: (args) => {
        const semester = String(args["semester"] ?? "").trim();
        const courseCodes = stringArray(args["courseCodes"]);
        if (!semester || courseCodes.length === 0) {
          return { ok: false, error: "請同時指定 semester 與 courseCodes。" };
        }

        const scope = ruleScope(DEPARTMENT_CODE, semester);
        if (!hasPrerequisiteData(scope)) {
          return {
            ok: true,
            data: {
              rulesAvailable: false,
              checks: [],
              note: RULES_UNAVAILABLE_MESSAGE,
            },
          };
        }

        return {
          ok: true,
          data: {
            rulesAvailable: true,
            checks: checkPrerequisites(
              summary,
              toPrerequisiteRules(listPrerequisiteRules(scope, courseCodes)),
            ),
          },
        };
      },
    }),

    tool({
      name: "detect_schedule_conflicts",
      description:
        "判斷一組班別之間有沒有衝堂。比對的是原始時間代碼，" +
        "沒有時間代碼的課不參與判斷（會另外列出來）。",
      parameters: { offeringIds: "班別 id 陣列" },
      run: (args) => {
        const offeringIds = stringArray(args["offeringIds"]);
        if (offeringIds.length === 0) {
          return { ok: false, error: "請給 offeringIds。" };
        }

        const unknownIds: string[] = [];
        const noSchedule: string[] = [];
        const courses: Array<{ key: string; scheduleCodes: string[] }> = [];

        for (const id of offeringIds) {
          const offering = findOffering(id);
          if (!offering) {
            unknownIds.push(id);
            continue;
          }
          const codes = offering.scheduleCodes
            .map((code) => code.trim())
            .filter(Boolean);
          if (codes.length === 0) {
            noSchedule.push(offering.courseCode);
            continue;
          }
          courses.push({ key: offering.courseCode, scheduleCodes: codes });
        }

        return {
          ok: true,
          data: {
            conflicts: detectScheduleConflicts(courses),
            unknownOfferingIds: unknownIds,
            scheduleUnknownCourseCodes: noSchedule,
            note:
              unknownIds.length > 0
                ? "有班別不在開課目錄裡，它們不可能被排進方案。"
                : undefined,
          },
        };
      },
    }),

    tool({
      name: "calculate_planned_credits",
      description:
        "算一組班別的總學分，並對照學則上下限。任何一門課學分不明時" +
        "總學分不可信，回傳會明說。",
      parameters: { offeringIds: "班別 id 陣列" },
      run: (args) => {
        const offeringIds = stringArray(args["offeringIds"]);
        const prefs = context.preferences;
        let total = 0;
        const unknownCredits: string[] = [];
        const unknownIds: string[] = [];

        for (const id of offeringIds) {
          const offering = findOffering(id);
          if (!offering) {
            unknownIds.push(id);
            continue;
          }
          if (offering.credits === null) unknownCredits.push(offering.courseCode);
          else total += offering.credits;
        }

        const limit = prefs ? findCreditLimit(prefs.currentGrade) : null;

        return {
          ok: true,
          data: {
            totalCredits: total,
            creditsVerifiable: unknownCredits.length === 0,
            unknownCreditCourseCodes: unknownCredits,
            unknownOfferingIds: unknownIds,
            creditLimit: limit,
            withinLimit: limit
              ? total <= limit.maxCredits && total >= limit.minCredits
              : null,
          },
        };
      },
    }),

    tool({
      name: "list_plan_candidates",
      description:
        "取得候選課程與「為什麼沒有推薦某門課」的理由，含每一門的推薦標籤。" +
        "推薦理由是程式算出來的，請照著解釋，不要自己補一套理由。",
      parameters: {},
      run: () => {
        const prefs = requirePreferences();
        if (!prefs.ok) return { ok: false, error: prefs.error };

        const semester = prefs.preferences.targetSemester;
        const scope = ruleScope(DEPARTMENT_CODE, semester);
        const rulesAvailable = hasPrerequisiteData(scope);
        const offerings = listOfferings(semester);

        const result = generateCandidates({
          offerings,
          profile,
          summary,
          preferences: prefs.preferences,
          prerequisites: {
            rulesAvailable,
            checks: rulesAvailable
              ? checkPrerequisites(
                  summary,
                  toPrerequisiteRules(
                    listPrerequisiteRules(
                      scope,
                      offerings.map((offering) => offering.courseCode),
                    ),
                  ),
                )
              : [],
          },
        });

        return { ok: true, data: result };
      },
    }),

    tool({
      name: "generate_course_plans",
      description:
        "跑確定性規劃器，產生通過驗證的 Plan A／B／C。" +
        "方案不會被儲存成學生的選擇 —— 確認是學生的動作。",
      parameters: {
        lockedOfferingIds: "學生鎖定、不得被換掉的班別 id（選填）",
      },
      run: (args) => {
        const prefs = requirePreferences();
        if (!prefs.ok) return { ok: false, error: prefs.error };

        const result = generateCoursePlans({
          workspaceId: context.workspaceId,
          profile,
          summary,
          preferences: prefs.preferences,
          lockedOfferingIds: stringArray(args["lockedOfferingIds"]),
          version: 0,
        });

        return {
          ok: true,
          data: {
            ...result,
            note:
              "這些方案只是建議，尚未成為學生的選擇。要存成他的方案必須由他" +
              "在介面上確認（帶 expectedVersion 的寫入），模型不能代替他確認。",
          },
        };
      },
    }),

    tool({
      name: "validate_course_plan",
      description:
        "驗證一組班別組成的課表：是否開在目標學期、是否重複修課、" +
        "有無衝堂、總學分是否在上下限內、先修是否可檢查。" +
        "課名、學分與時間一律由伺服器從目錄覆寫，所以無法用這個工具" +
        "把一門不存在的課變成存在。",
      parameters: {
        offeringIds: "班別 id 陣列",
        lockedOfferingIds: "其中要標為鎖定的班別 id（選填）",
      },
      run: (args) => {
        const prefs = requirePreferences();
        if (!prefs.ok) return { ok: false, error: prefs.error };

        const offeringIds = stringArray(args["offeringIds"]);
        if (offeringIds.length === 0) {
          return { ok: false, error: "請給 offeringIds。" };
        }
        const locked = new Set(stringArray(args["lockedOfferingIds"]));

        const plan = revalidateSelection({
          workspaceId: context.workspaceId,
          planId: "tool-validation",
          version: 0,
          label: "工具驗證",
          strategy: "graduation-first",
          selection: offeringIds.map((offeringId) => ({
            offeringId,
            locked: locked.has(offeringId),
          })),
          profile,
          summary,
          preferences: prefs.preferences,
        });

        return { ok: true, data: plan };
      },
    }),
  ];
}

/** 給提示詞用的工具清單描述。 */
export function describePlannerTools(tools: PlannerTool[]): string {
  return tools
    .map((item) => {
      const params = Object.entries(item.parameters);
      const args =
        params.length === 0
          ? "（無參數）"
          : params.map(([key, hint]) => `${key}：${hint}`).join("；");
      return `- ${item.name}：${item.description}\n  參數：${args}`;
    })
    .join("\n");
}
