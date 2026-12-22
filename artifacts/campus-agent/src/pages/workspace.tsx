import { useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import {
  useListCatalogSemesters,
  type CandidateCourse,
  type PlannedCourse,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Icons } from "@/components/icons";
import { WorkspaceTimer } from "@/components/workspace-timer";
import { CandidateList, ExcludedCourseList } from "@/components/planner/candidate-list";
import { CourseDetailDialog } from "@/components/planner/course-detail-dialog";
import { GraduationProgress } from "@/components/planner/graduation-progress";
import { PlanCommandBox } from "@/components/planner/plan-command-box";
import { PreferencesForm } from "@/components/planner/preferences-form";
import {
  PlanMissingData,
  PlanSourceList,
  PlanWarningList,
  PlanWarningSummary,
  PreferenceConflictList,
} from "@/components/planner/plan-warnings";
import {
  RequirementTagBadges,
  formatMeetings,
} from "@/components/planner/requirement-tags";
import { WeeklyTimetable } from "@/components/planner/weekly-timetable";
import { useCoursePlanner } from "@/hooks/use-course-planner";

/**
 * 學生專屬 Agent Workspace 的選課規劃頁（11_18Agent.md §12）。
 *
 * 版面依 §12.1：畢業進度 ｜ 互動式週課表 ｜ 候選課程，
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
  const [commandPending, setCommandPending] = useState(false);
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

  const writing = isSaving || isGenerating || isModifying || isConfirming;
  const busy = writing || commandPending;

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
    if (!activePlan || busy) return;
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
            description: "詳細原因在方案選擇區下方，解決後才能確認方案。",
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
        <div className="cf-inner-card mx-auto max-w-lg p-6 text-center">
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
        <div className="cf-inner-card mx-auto max-w-3xl p-4 sm:p-6">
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

  const preferenceConflicts = planSet?.preferenceConflicts ?? [];
  const planWarnings = activePlan?.warnings ?? [];
  const warningCount = planWarnings.filter(({ severity }) => severity !== "info").length;
  const information = planWarnings.filter(({ severity }) => severity === "info");
  const excluded = planSet?.excluded ?? [];

  return (
    <Shell actions={activePlan && (
      <div className="cf-planner-action-content" aria-label="目前方案操作" role="group">
        <div className="min-w-0 text-sm" aria-live="polite">
          <p className="font-semibold">{activePlan.label}</p>
          <p className="text-xs text-muted-foreground">
            {activePlan.courses.length} 門課 · {activePlan.totalCredits} 學分 · {warningCount} 項警告
            {preferenceConflicts.length > 0 && ` · ${preferenceConflicts.length} 處偏好衝突`}
          </p>
          {!activePlan.validation.passed && <p className="mt-0.5 text-xs text-destructive">有必須解決的問題，所以還不能確認。</p>}
        </div>
        <Button
          className="min-h-10 shrink-0 rounded-lg"
          disabled={busy || !activePlan.validation.passed}
          onClick={() =>
            planner.confirmActivePlan(activePlan.planId, {
              onSuccess: () =>
                toast.success("已確認這份方案", {
                  description: "這只是你自己的規劃紀錄，系統不會替你送出選課。實際選課請到學校的選課系統。",
                }),
            })
          }
        >
          <Icons.checkCircle aria-hidden="true" className="h-4 w-4" />
          確認這份方案
        </Button>
      </div>
    )}>
      {error ? <ErrorBanner message={error} onDismiss={dismissError} /> : null}

      <div className="cf-inner-card cf-planner-surface mb-4 flex flex-wrap items-center justify-between gap-4 p-4">
        <div>
          <h1 className="cf-inner-heading flex flex-wrap items-center gap-2">
            <Icons.calendar aria-hidden="true" className="h-5 w-5 shrink-0 text-accent-foreground" />
            選課規劃
            <span className="text-sm font-normal text-muted-foreground">
              {preferences?.targetSemester}
            </span>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            這是規劃參考，不是正式選課。系統不會替你送出任何加退選。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="cf-inner-cta"
            onClick={() => setEditingPreferences(true)}
            disabled={busy}
          >
            <Icons.target className="mr-1.5 h-3.5 w-3.5" />
            調整條件
          </Button>
          <Button
            size="sm"
            className="cf-inner-cta"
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

      <WorkspaceTimer className="cf-inner-timer mb-4" />

      {plans.length === 0 ? (
        <>
          {preferenceConflicts.length > 0 && <div className="mb-3"><PreferenceConflictList conflicts={preferenceConflicts} /></div>}
          <div className="cf-inner-card cf-planner-surface p-6 text-center">
            <Icons.sparkles className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
            <p className="text-sm font-medium">還沒有方案</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
              按「產生方案」之後，系統會依你確認過的修課紀錄、畢業缺口與這個學期
              實際開課的課程排出 Plan A／B／C。整個過程由程式計算，不呼叫語言模型。
            </p>
            <Button className="mt-4 min-h-10 rounded-lg" onClick={() => planner.generatePlans(lockedOfferingIds)} disabled={busy}>
              <Icons.sparkles aria-hidden="true" className="h-4 w-4" />
              {isGenerating ? "規劃中…" : "產生選課方案"}
            </Button>
          </div>
        </>
      ) : null}

      {activePlan ? (
        <>
          {/* --- Plan 切換 --- */}
          <div className="cf-planner-options mb-3" role="group" aria-label="比較選課方案">
            {plans.map((entry) => {
              const active = entry.plan.planId === activePlan.planId;
              return (
                <button
                  key={entry.plan.planId}
                  type="button"
                  onClick={() => {
                    setSelectedCourse(null);
                    setActivePlanId(entry.plan.planId);
                  }}
                  disabled={busy}
                  aria-pressed={active}
                  className="cf-planner-plan cf-inner-card cf-planner-surface text-start text-sm transition-colors disabled:opacity-60"
                >
                  <span className="flex items-center justify-between gap-2 font-semibold">
                    {entry.plan.label}
                    {active && <span className="flex items-center gap-1 text-xs text-accent-foreground"><Icons.checkCircle aria-hidden="true" className="h-4 w-4 shrink-0" />目前方案</span>}
                  </span>
                  <span className="mt-1 block text-lg font-bold tabular-nums text-accent-foreground">{entry.plan.totalCredits} 學分</span>
                  <span className="text-xs text-muted-foreground">
                    {entry.plan.courses.length} 門
                    {entry.status === "CONFIRMED" ? " · 已確認" : ""}
                    {entry.plan.validation.passed ? " · 無阻擋項目" : " · 有待解決問題"}
                  </span>
                  {entry.plan.missingData.length > 0 && <span className="block text-xs text-muted-foreground">{entry.plan.missingData.length} 項無法判定</span>}
                </button>
              );
            })}
          </div>

          {(warningCount > 0 || preferenceConflicts.length > 0) && (
            <section className="mb-4 space-y-2" aria-label="方案警告與偏好衝突">
              <PlanWarningSummary key={activePlan.planId} warnings={planWarnings} />
              <PreferenceConflictList conflicts={preferenceConflicts} />
            </section>
          )}

          {activePlan.explanation?.length ? (
            <section className="cf-inner-card cf-planner-surface mb-4 p-4" aria-label="課表安排理由">
              <h2 className="cf-inner-section-title mb-2 flex items-center gap-2">
                <Icons.sparkles aria-hidden="true" className="h-4 w-4 text-accent-foreground" />
                Agent 為什麼這樣排課
              </h2>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
                {activePlan.explanation.map((reason, index) => (
                  <li key={index}>{reason}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <nav className="mb-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-accent-foreground md:hidden" aria-label="跳至規劃區塊">
            <a className="underline underline-offset-4" href="#planner-timetable">每週課表</a>
            <a className="underline underline-offset-4" href="#planner-candidates">候選課程</a>
            <a className="underline underline-offset-4" href="#planner-progress">畢業進度</a>
          </nav>

          <div className="cf-planner-grid">
            {/* --- 中：課表與課程清單 --- */}
            <div className="cf-planner-schedule flex flex-col gap-3">
              <section id="planner-timetable" className="cf-inner-card cf-planner-surface p-3" aria-labelledby="planner-timetable-title" tabIndex={-1}>
                <h2 id="planner-timetable-title" className="cf-inner-section-title mb-3">每週課表</h2>
                <WeeklyTimetable
                  courses={activePlan.courses}
                  unavailableWeekdays={preferences?.unavailableWeekdays ?? []}
                  selectedOfferingId={selectedCourse?.offeringId ?? null}
                  onSelectCourse={setSelectedCourse}
                />
              </section>

              {/*
                指令框緊貼在課表下面：那是學生看著課表想改東西的位置。
                套用走的是和手點完全相同的 applySelection。
              */}
              <PlanCommandBox
                key={activePlan.planId}
                workspaceId={workspaceId}
                plan={activePlan}
                busy={writing}
                className="cf-planner-surface"
                onPendingChange={setCommandPending}
                onApply={(selection) =>
                  new Promise<void>((resolve, reject) => {
                    planner.applySelection(activePlan.planId, selection, {
                      onSuccess: () => resolve(),
                      onError: () => reject(new Error("apply failed")),
                    });
                  })
                }
              />

              <div className="cf-inner-card cf-planner-surface p-3">
                <h2 className="cf-inner-section-title mb-3">
                  方案內容（{activePlan.courses.length} 門 ·{" "}
                  {activePlan.totalCredits} 學分）
                </h2>
                <ul className="divide-y border-t">
                  {activePlan.courses.map((course) => (
                    <li key={course.offeringId}>
                      <button
                        type="button"
                        onClick={() => setSelectedCourse(course)}
                        className="w-full rounded-md p-2 text-start text-sm transition-colors hover:bg-accent"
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
              </div>
            </div>

            <aside id="planner-candidates" className="cf-planner-candidates cf-inner-card cf-planner-surface p-3" aria-label="候選課程" tabIndex={-1}>
              {planSet ? (
                <CandidateList
                  candidates={planSet.candidates}
                  selectedOfferingIds={selectedOfferingIds}
                  disabled={busy}
                  onAdd={(candidate: CandidateCourse) =>
                    applyChange((courses) => [
                      ...courses,
                      { offeringId: candidate.offeringId, locked: false },
                    ])
                  }
                />
              ) : (
                <>
                  <h2 className="cf-inner-section-title mb-2">候選課程</h2>
                  <p className="text-xs text-muted-foreground">候選課程清單只在這次規劃的結果裡。按「重新規劃」會重新取一份。</p>
                </>
              )}
            </aside>

            <aside id="planner-progress" className="cf-planner-progress" aria-label="畢業進度與學分" tabIndex={-1}>
              <GraduationProgress
                gaps={planSet?.categoryGaps ?? []}
                creditLimit={planSet?.creditLimit ?? null}
                totalCredits={activePlan.totalCredits}
                creditTargetReason={activePlan.explanation?.length ? undefined : planSet?.creditTarget.reason}
              />
            </aside>
          </div>

          <section className="cf-inner-card cf-planner-surface mt-4 px-3 py-2" aria-labelledby="plan-references-title">
            <h2 id="plan-references-title" className="cf-inner-section-title mt-1">規劃說明與依據</h2>
            <Accordion type="multiple" key={activePlan.planId}>
              <AccordionItem value="information">
                <AccordionTrigger className="py-3">一般說明與規則版本{information.length > 0 && `（${information.length} 則說明）`}</AccordionTrigger>
                <AccordionContent className="space-y-2 text-xs">
                  <PlanWarningList warnings={information} />
                  <p>這是規劃參考，不是正式選課。系統不會替你送出任何加退選。</p>
                  <p className="text-muted-foreground">
                    規則版本 {activePlan.validation.rulesVersion}，驗證於{" "}
                    {new Date(activePlan.validation.checkedAt).toLocaleString("zh-TW")}。
                    目錄重新匯入或先修規則補齊之後，舊方案的結論可能已經不成立。
                  </p>
                </AccordionContent>
              </AccordionItem>
              {activePlan.missingData.length > 0 && (
                <AccordionItem value="missing">
                  <AccordionTrigger className="py-3">系統無法判定（{activePlan.missingData.length} 項）</AccordionTrigger>
                  <AccordionContent><PlanMissingData items={activePlan.missingData} /></AccordionContent>
                </AccordionItem>
              )}
              {excluded.length > 0 && (
                <AccordionItem value="excluded">
                  <AccordionTrigger className="py-3">未推薦課程原因（{excluded.length} 門）</AccordionTrigger>
                  <AccordionContent><ExcludedCourseList excluded={excluded} /></AccordionContent>
                </AccordionItem>
              )}
              {activePlan.sources.length > 0 && (
                <AccordionItem value="sources">
                  <AccordionTrigger className="py-3">依據來源（{activePlan.sources.length} 項）</AccordionTrigger>
                  <AccordionContent><PlanSourceList sources={activePlan.sources} /></AccordionContent>
                </AccordionItem>
              )}
            </Accordion>
          </section>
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

function Shell({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <main className="cf-inner cf-planner-workspace min-h-dvh">
      <div className="mx-auto max-w-[96rem] p-3 sm:p-4 lg:p-5">
        <div className="mb-3">
          <Button asChild variant="outline" size="sm" className="cf-inner-cta">
            <Link to="/">
              <Icons.chevronLeft className="mr-1 h-3.5 w-3.5" />
              對話列表
            </Link>
          </Button>
        </div>
        {children}
      </div>
      {actions && <div className="cf-planner-actions" role="region" aria-label="方案操作列">{actions}</div>}
    </main>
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
