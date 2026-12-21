import type { PlannedCourse, PlanWarning } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icons } from "@/components/icons";
import {
  RequirementTagBadges,
  formatMeetings,
} from "@/components/planner/requirement-tags";
import { PlanWarningList } from "@/components/planner/plan-warnings";

/**
 * 點一門課看它的推薦原因、警告與來源（11_18Agent.md §12.2）。
 *
 * 推薦原因是**規劃器自己產生的句子**，不是模型寫的。這一點在介面上也
 * 要站得住：手動加入的課沒有那些句子，所以它顯示的是「由你手動加入，
 * 不是系統依畢業缺口推薦的」—— 不能留一句空的「推薦原因」讓學生
 * 以為系統認可這個選擇。
 */

export function CourseDetailDialog({
  course,
  planWarnings,
  onClose,
  onToggleLock,
  onRemove,
  disabled,
}: {
  course: PlannedCourse | null;
  planWarnings: PlanWarning[];
  onClose: () => void;
  onToggleLock: (course: PlannedCourse) => void;
  onRemove: (course: PlannedCourse) => void;
  disabled?: boolean;
}) {
  if (!course) return null;

  // 只顯示和這門課有關的警告，整份方案的其他警告留在側欄。
  const related = planWarnings.filter(
    (warning) =>
      course.warnings.includes(warning.code) &&
      (warning.courseCodes.length === 0 ||
        warning.courseCodes.includes(course.courseCode)),
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="cf-inner cf-inner-dialog max-w-lg">
        <DialogHeader className="cf-dialog-header">
          <DialogTitle className="cf-inner-heading">
            {course.courseName}
            <span className="mt-1 block font-mono text-xs font-normal text-muted-foreground">
              {course.courseCode}-{course.classCode}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            {course.credits === null ? "學分未知" : `${course.credits} 學分`}
            {" · "}
            {course.category}
            {" · "}
            {course.grade} 年級開課
            {course.instructor ? ` · ${course.instructor}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 text-sm">
          <dl className="grid grid-cols-2 gap-2">
            <div className="cf-inner-inset p-3">
              <dt className="text-xs text-muted-foreground">學分</dt>
              <dd className="mt-1 text-lg font-bold text-accent-foreground">{course.credits ?? "未知"}</dd>
            </div>
            <div className="cf-inner-inset p-3">
              <dt className="text-xs text-muted-foreground">方案狀態</dt>
              <dd className="mt-1 flex items-center gap-1 font-semibold">
                {course.locked ? <Icons.lock aria-hidden="true" className="h-4 w-4" /> : <Icons.lockOpen aria-hidden="true" className="h-4 w-4" />}
                {course.locked ? "已鎖定" : "未鎖定"}
              </dd>
            </div>
          </dl>
          <div className="cf-inner-inset p-3">
            <p className="cf-inner-section-title mb-1">
              上課時間
            </p>
            <p className="text-sm">
              {course.scheduleUnknown
                ? "目錄裡沒有時間代碼，時間未定（不納入衝堂判斷）"
                : formatMeetings(course.meetings)}
            </p>
            {!course.scheduleUnknown ? (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                原始時間代碼：{course.scheduleCodes.join("、")}
                。只顯示節次，不換算鐘點。
              </p>
            ) : null}
          </div>

          <div className="cf-inner-inset p-3">
            <p className="cf-inner-section-title mb-1">
              為什麼推薦
            </p>
            <RequirementTagBadges tags={course.requirementTags} className="mb-1.5" />
            <p className="text-sm leading-relaxed">{course.reason}</p>
          </div>

          {related.length > 0 ? (
            <div>
              <p className="cf-inner-section-title mb-1">
                這門課的警告
              </p>
              <PlanWarningList warnings={related} />
            </div>
          ) : null}

          {course.syllabusUrl ? (
            <a
              href={course.syllabusUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cf-inner-inset flex items-center gap-1.5 p-3 text-sm font-medium text-accent-foreground underline-offset-2 hover:underline"
            >
              <Icons.searchCode className="h-3.5 w-3.5" />
              開啟官方課綱頁
            </a>
          ) : null}
        </div>

        <div className="grid gap-2 border-t pt-3 sm:grid-cols-2">
          <Button
            variant="outline"
            size="sm"
            className="cf-inner-cta"
            aria-pressed={course.locked}
            onClick={() => onToggleLock(course)}
            disabled={disabled}
          >
            {course.locked ? (
              <>
                <Icons.lockOpen className="mr-1.5 h-3.5 w-3.5" />
                解除鎖定
              </>
            ) : (
              <>
                <Icons.lock className="mr-1.5 h-3.5 w-3.5" />
                鎖定（重排時不換掉）
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="cf-inner-cta text-destructive hover:text-destructive"
            onClick={() => onRemove(course)}
            disabled={disabled}
          >
            <Icons.minus className="mr-1.5 h-3.5 w-3.5" />
            從方案移除
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
