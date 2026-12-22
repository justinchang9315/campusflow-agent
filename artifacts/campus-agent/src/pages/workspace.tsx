import { useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import {
  useListCatalogSemesters,
  type CandidateCourse,
  type PlannedCourse,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/icons";
import { WorkspaceTimer } from "@/components/workspace-timer";
import { CandidateList } from "@/components/planner/candidate-list";
import { CourseDetailDialog } from "@/components/planner/course-detail-dialog";
import { GraduationProgress } from "@/components/planner/graduation-progress";
import { PlanCommandBox } from "@/components/planner/plan-command-box";
import { PreferencesForm } from "@/components/planner/preferences-form";
import {
  PlanMissingData,
  PlanSourceList,
  PlanWarningList,
  PreferenceConflictList,
} from "@/components/planner/plan-warnings";
import {
  RequirementTagBadges,
  formatMeetings,
} from "@/components/planner/requirement-tags";
import { WeeklyTimetable } from "@/components/planner/weekly-timetable";
import { useCoursePlanner } from "@/hooks/use-course-planner";
import { cn } from "@/lib/utils";

/**
 * 學生專屬 Agent Workspace 的選課規劃頁（11_18Agent.md §12）。
 *
 * 版面依 §12.1：畢業進度 ｜ 互動式週課表 ｜ 候選課程與警告，
 * 上方是剩餘時間、延長與完成。
 *
 * §12.3 的 UI 狀態在這裡收斂成四種畫面，因為剩下那幾個其實是同一件事
 * 的不同成因：
 *
 *   needs-preferences  還沒填規劃條件（含第一次進來）。
 *   no-plan            條件填好了，但還沒產生方案。
 *   reviewing          有方案可看、可改。
 *   gone               工作區已過期、完成或取消 —— 私人摘要已經不在了。
 *
 * 「過期」不另外做一個畫面：到期之後能做的事和完成之後一樣
 * （重新上傳），分成兩個畫面只會多兩條要維護的分支。
 */

export default function Workspace({ workspaceId }: { workspaceId: string }) {
  const planner = useCoursePlanner(workspaceId);
  const { data: catalog } = useListCatalogSemesters();

  const [editingPreferences, setEditingPreferences] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<
    Array<{ field: string; message: string }>
  >([]);
  const [selectedCourse, setSelectedCourse] = useState<PlannedCourse | null>(
    null,
  );

  const {
    workspace,
    preferences,
    needsPreferences,
    planSet,
    plans,
    activePlan,
    setActivePlanId,
    error,
    dismissError,
    isLoadingWorkspace,
    isSaving,
    isGenerating,
    isModifying,
    isConfirming,
  } = planner;

  const busy = isSaving || isGenerating || isModifying || isConfirming;

  const lockedOfferingIds = useMemo(
    () =>
      (activePlan?.courses ?? [])
        .filter((course) => course.locked)
        .map((course) => course.offeringId),
    [activePlan],
  );

  const selectedOfferingIds = useMemo(
    () => (activePlan?.courses ?? []).map((course) => course.offeringId),
    [activePlan],
  );

  const terminal =
    workspace !== null &&
    ["COMPLETED", "EXPIRED", "CANCELLED"].includes(workspace.status);

  /** 把目前方案的課轉成 selection，套用一個改動後重新驗證。 */
  const applyChange = (
    mutate: (
      courses: Array<{ offeringId: string; locked: boolean }>,
    ) => Array<{ offeringId: string; locked: boolean }>,
  ) => {
    if (!activePlan) return;
    const next = mutate(
      activePlan.courses.map((course) => ({
        offeringId: course.offeringId,
        locked: course.locked,
      })),
    );

    if (next.length === 0) {
      toast.error("方案不能是空的。要全部重排請按「重新規劃」。");
      return;
    }

    planner.applySelection(activePlan.planId, next, {
      onSuccess: (plan) => {
        setSelectedCourse(null);
        if (!plan.validation.passed) {
          toast.warning("這個改動帶出了必須解決的問題", {
            description: "詳細原因在右側的警告區，解決後才能確認方案。",
          });
        }
      },
    });
  };

  // --- 載入與終結狀態 ---------------------------------------------------

  if (isLoadingWorkspace) {
    return (
      <Shell>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icons.activity className="h-4 w-4 animate-pulse" />
          正在讀取工作區…
        </div>
      </Shell>
    );
  }

  if (!workspace || terminal) {
    return (
      <Shell>
        <div className="mx-auto max-w-lg rounded-lg border bg-card p-6 text-center">
          <Icons.lock className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
          <h1 className="text-base font-semibold">
            {workspace?.status === "COMPLETED"
              ? "這次規劃已經完成，私人資料已清除"
              : workspace?.status === "CANCELLED"
                ? "這個工作區已取消，私人資料已清除"
                : "這個工作區已經到期，私人修課摘要已清除"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            一般校務問答不受影響。需要再規劃一次的話，回到對話頁重新上傳
            畢業資格審查報表就會開一個新的工作區。
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            已經產生的回答仍然留在對話紀錄裡 ——
            清除摘要不等於刪除對話，需要移除請刪除該對話。
          </p>
          <Button asChild variant="outline" size="sm" className="mt-4">
            <Link to="/">回到對話列表</Link>
          </Button>
        </div>
      </Shell>
    );
  }

  // --- 規劃條件 ---------------------------------------------------------

  const showForm = needsPreferences || editingPreferences;

  if (showForm) {
    return (
      <Shell>
        <div className="mx-auto max-w-2xl rounded-lg border bg-card p-5">
          <PreferencesForm
            current={preferences}
            semesters={catalog?.semesters ?? []}
            fieldErrors={fieldErrors}
            isSaving={isSaving}
            onSubmit={(input) => {
              setFieldErrors([]);
              planner.submitPreferences(input, {
                onSuccess: () => {
                  setEditingPreferences(false);
                  toast.success("規劃條件已儲存");
                },
                onFieldErrors: (errors) => {
                  setFieldErrors(errors);
                  toast.error("有幾個欄位需要修正");
                },
              });
            }}
            {...(needsPreferences
              ? {}
              : { onCancel: () => setEditingPreferences(false) })}
          />
        </div>
        {error ? <ErrorBanner message={error} onDismiss={dismissError} /> : null}
      </Shell>
    );
  }

  // --- 主畫面 -----------------------------------------------------------

  return (
    <Shell>
      {error ? <ErrorBanner message={error} onDismiss={dismissError} /> : null}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-1.5 text-base font-semibold">
            <Icons.calendar className="h-4 w-4" />
            選課規劃
            <span className="text-sm font-normal text-muted-foreground">
              {preferences?.targetSemester}
            </span>
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            這是規劃參考，不是正式選課。系統不會替你送出任何加退選。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setEditingPreferences(true)}
            disabled={busy}
          >
            <Icons.target className="mr-1.5 h-3.5 w-3.5" />
            調整條件
          </Button>
          <Button
            size="sm"
            onClick={() => planner.generatePlans(lockedOfferingIds)}
            disabled={busy}
          >
            {isGenerating ? (
              <Icons.activity className="mr-1.5 h-3.5 w-3.5 animate-pulse" />
            ) : (
              <Icons.refresh className="mr-1.5 h-3.5 w-3.5" />
            )}
            {plans.length > 0 ? "重新規劃" : "產生方案"}
          </Button>
        </div>
      </div>

      <WorkspaceTimer className="mb-4" />

      {planSet && planSet.preferenceConflicts.length > 0 ? (
        <div className="mb-4">
          <PreferenceConflictList conflicts={planSet.preferenceConflicts} />
        </div>
      ) : null}

      {plans.length === 0 ? (
        <div className="rounded-lg border bg-card p-6 text-center">
          <Icons.sparkles className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
          <p className="text-sm font-medium">還沒有方案</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
            按「產生方案」之後，系統會依你確認過的修課紀錄、畢業缺口與這個學期
            實際開課的課程排出 Plan A／B／C。整個過程由程式計算，不呼叫語言模型。
          </p>
        </div>
      ) : null}

      {activePlan ? (
        <>
          {/* --- Plan 切換 --- */}
          <div className="mb-3 flex flex-wrap gap-1.5">
            {plans.map((entry) => {
              const active = entry.plan.planId === activePlan.planId;
              return (
                <button
                  key={entry.plan.planId}
                  type="button"
                  onClick={() => setActivePlanId(entry.plan.planId)}
                  className={cn(
                    "rounded-lg border px-3 py-1.5 text-left text-xs transition",
                    active ? "border-primary bg-accent" : "bg-card hover:bg-accent",
                  )}
                >
                  <span className="block font-medium">{entry.plan.label}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {entry.plan.totalCredits} 學分 · {entry.plan.courses.length} 門
                    {entry.status === "CONFIRMED" ? " · 已確認" : ""}
                    {entry.plan.validation.passed ? "" : " · 有待解決問題"}
                  </span>
                </button>
              );
            })}
          </div>

          {activePlan.explanation?.length ? (
            <section className="mb-4 rounded-lg border bg-card p-4" aria-label="課表安排理由">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <Icons.sparkles className="h-4 w-4 text-primary" />
                Agent 為什麼這樣排課
              </h2>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
                {activePlan.explanation.map((reason, index) => (
                  <li key={index}>{reason}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)_18rem]">
            {/* --- 左：畢業進度 --- */}
            <div className="flex flex-col gap-3">
              <GraduationProgress
                gaps={planSet?.categoryGaps ?? []}
                creditLimit={planSet?.creditLimit ?? null}
                totalCredits={activePlan.totalCredits}
                creditTargetReason={activePlan.explanation?.length ? undefined : planSet?.creditTarget.reason}
              />
            </div>

            {/* --- 中：課表與課程清單 --- */}
            <div className="flex flex-col gap-4">
              <div className="rounded-lg border bg-card p-3">
                <WeeklyTimetable
                  courses={activePlan.courses}
                  unavailableWeekdays={preferences?.unavailableWeekdays ?? []}
                  selectedCourseCode={selectedCourse?.courseCode ?? null}
                  onSelectCourse={setSelectedCourse}
                />
              </div>

              {/*
                指令框緊貼在課表下面：那是學生看著課表想改東西的位置。
                套用走的是和手點完全相同的 applySelection。
              */}
              <PlanCommandBox
                workspaceId={workspaceId}
                plan={activePlan}
                busy={busy}
                onApply={(selection) =>
                  new Promise<void>((resolve, reject) => {
                    planner.applySelection(activePlan.planId, selection, {
                      onSuccess: () => resolve(),
                      onError: () => reject(new Error("apply failed")),
                    });
                  })
                }
              />

              <div className="rounded-lg border bg-card p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  方案內容（{activePlan.courses.length} 門 ·{" "}
                  {activePlan.totalCredits} 學分）
                </p>
                <ul className="flex flex-col gap-1.5">
                  {activePlan.courses.map((course) => (
                    <li key={course.offeringId}>
                      <button
                        type="button"
                        onClick={() => setSelectedCourse(course)}
                        className="w-full rounded-md border p-2 text-left text-xs transition hover:bg-accent"
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0">
                            <span className="font-medium">
                              {course.locked ? (
                                <Icons.lock className="mr-1 inline h-3 w-3" />
                              ) : null}
                              {course.courseName}
                            </span>
                            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                              {course.courseCode}-{course.classCode}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {course.credits ?? "?"} 學分
                          </span>
                        </span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">
                          {course.scheduleUnknown
                            ? "時間未定"
                            : formatMeetings(course.meetings)}
                        </span>
                        <RequirementTagBadges
                          tags={course.requirementTags}
                          className="mt-1"
                        />
                        <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">
                          {course.reason}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button
                    size="sm"
                    disabled={busy || !activePlan.validation.passed}
                    onClick={() =>
                      planner.confirmActivePlan(activePlan.planId, {
                        onSuccess: () =>
                          toast.success("已確認這份方案", {
                            description:
                              "這只是你自己的規劃紀錄，系統不會替你送出選課。實際選課請到學校的選課系統。",
                          }),
                      })
                    }
                  >
                    <Icons.checkCircle className="mr-1.5 h-3.5 w-3.5" />
                    確認這份方案
                  </Button>
                  {activePlan.validation.passed ? null : (
                    <span className="text-[11px] text-destructive">
                      有必須解決的問題，所以還不能確認。
                    </span>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-muted-foreground">
                規則版本 {activePlan.validation.rulesVersion}
                ，驗證於{" "}
                {new Date(activePlan.validation.checkedAt).toLocaleString("zh-TW")}
                。目錄重新匯入或先修規則補齊之後，舊方案的結論可能已經不成立。
              </p>
            </div>

            {/* --- 右：候選、警告、來源 --- */}
            <div className="flex flex-col gap-4">
              <PlanWarningList warnings={activePlan.warnings} />

              {planSet ? (
                <div className="rounded-lg border bg-card p-3">
                  <CandidateList
                    candidates={planSet.candidates}
                    excluded={planSet.excluded}
                    selectedOfferingIds={selectedOfferingIds}
                    disabled={busy}
                    onAdd={(candidate: CandidateCourse) =>
                      applyChange((courses) => [
                        ...courses,
                        { offeringId: candidate.offeringId, locked: false },
                      ])
                    }
                  />
                </div>
              ) : (
                <div className="rounded-lg border bg-card p-3 text-xs text-muted-foreground">
                  候選課程清單只在這次規劃的結果裡。按「重新規劃」會重新取一份。
                </div>
              )}

              <PlanMissingData items={activePlan.missingData} />
              <PlanSourceList sources={activePlan.sources} />
            </div>
          </div>
        </>
      ) : null}

      <CourseDetailDialog
        course={selectedCourse}
        planWarnings={activePlan?.warnings ?? []}
        disabled={busy}
        onClose={() => setSelectedCourse(null)}
        onToggleLock={(course) =>
          applyChange((courses) =>
            courses.map((entry) =>
              entry.offeringId === course.offeringId
                ? { ...entry, locked: !entry.locked }
                : entry,
            ),
          )
        }
        onRemove={(course) =>
          applyChange((courses) =>
            courses.filter((entry) => entry.offeringId !== course.offeringId),
          )
        }
      />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <div className="mx-auto max-w-7xl p-4">
        <div className="mb-3">
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
            <Link to="/">
              <Icons.chevronLeft className="mr-1 h-3.5 w-3.5" />
              對話列表
            </Link>
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
      <Icons.alert className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="flex-1">{message}</p>
      <button type="button" onClick={onDismiss} aria-label="關閉">
        <Icons.x className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
