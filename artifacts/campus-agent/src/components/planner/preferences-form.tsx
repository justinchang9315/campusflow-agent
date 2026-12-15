import { useEffect, useState } from "react";
import type {
  CareerGoal,
  PlanningPreferences,
  PlanningPreferencesInput,
  WorkloadPreference,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * 規劃偏好表單（11_18Agent.md §8）。
 *
 * 必填：目標學期、目前年級、希望學分或負荷。
 *
 * 年級欄位有一個重要細節：**預設值標示為「建議」而且可以改。**
 * 入學年度推算出的年級對休學、延畢與轉系的學生都是錯的，而選課公告
 * 本身就寫「年級應依學生當期實際身分確認，不能只用入學年度推算」。
 * 所以表單只拿它當預設值，送出的是學生看過的那個數字。
 *
 * 欄位錯誤由伺服器逐欄回報並顯示在欄位旁邊。前端不自己做第二套驗證規則 ——
 * 兩套規則遲早會分歧，而分歧的那一刻學生會看到一個「前端說可以、
 * 送出卻失敗」的欄位。
 */

/**
 * 前三個是乙組的三個特色學程（畢業前至少要完成一項），不是興趣分類。
 * 文字必須與伺服器 CAREER_GOAL_LABELS 一致 —— 那邊拿同一串字去比對
 * 選課訊息裡的學程歸屬，這裡改字會讓畫面與比對條件對不起來。
 */
const CAREER_OPTIONS: Array<{ value: CareerGoal; label: string }> = [
  { value: "telecom", label: "電信工程學程" },
  { value: "smart-info", label: "智慧資訊學程" },
  { value: "high-frequency", label: "高頻技術學程" },
  { value: "graduate-school", label: "研究所準備" },
  { value: "undecided", label: "尚未決定" },
];

const WORKLOAD_OPTIONS: Array<{
  value: WorkloadPreference;
  label: string;
  hint: string;
}> = [
  { value: "light", label: "輕量", hint: "照學則下限排" },
  { value: "balanced", label: "一般", hint: "取上下限的中間值" },
  { value: "heavy", label: "較重", hint: "照學則上限排" },
];

const WEEKDAYS = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 7, label: "日" },
];

export type PreferencesFormProps = {
  /** 已存的偏好；null 代表第一次設定。 */
  current: PlanningPreferences | null;
  /** 可選的學期清單（已匯入目錄的那些）。 */
  semesters: string[];
  fieldErrors: Array<{ field: string; message: string }>;
  isSaving: boolean;
  onSubmit: (input: Omit<PlanningPreferencesInput, "expectedVersion">) => void;
  onCancel?: () => void;
};

export function PreferencesForm({
  current,
  semesters,
  fieldErrors,
  isSaving,
  onSubmit,
  onCancel,
}: PreferencesFormProps) {
  const [targetSemester, setTargetSemester] = useState(
    current?.targetSemester ?? semesters[0] ?? "",
  );
  const [grade, setGrade] = useState(
    String(current?.currentGrade ?? current?.suggestedGrade ?? ""),
  );
  const [useDesired, setUseDesired] = useState(
    current?.desiredCredits !== null && current?.desiredCredits !== undefined,
  );
  const [desiredCredits, setDesiredCredits] = useState(
    current?.desiredCredits === null || current?.desiredCredits === undefined
      ? ""
      : String(current.desiredCredits),
  );
  const [workload, setWorkload] = useState<WorkloadPreference>(
    current?.workloadPreference ?? "balanced",
  );
  const [careerGoals, setCareerGoals] = useState<CareerGoal[]>(
    current?.careerGoals ?? [],
  );
  const [unavailableWeekdays, setUnavailableWeekdays] = useState<number[]>(
    current?.unavailableWeekdays ?? [],
  );
  const [preferredText, setPreferredText] = useState(
    (current?.preferredCourseCodes ?? []).join(", "),
  );
  const [avoidedText, setAvoidedText] = useState(
    (current?.avoidedCourseCodes ?? []).join(", "),
  );
  const [notes, setNotes] = useState(current?.notes ?? "");

  // 第一次載入時若沒有存過偏好，用伺服器算的建議年級填進去。
  useEffect(() => {
    if (current?.currentGrade) setGrade(String(current.currentGrade));
  }, [current?.currentGrade]);

  const errorFor = (field: string) =>
    fieldErrors.find((item) => item.field.startsWith(field))?.message ?? null;

  const splitCodes = (text: string) =>
    text
      .split(/[,，\s]+/)
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean);

  const toggle = <T,>(list: T[], value: T): T[] =>
    list.includes(value)
      ? list.filter((item) => item !== value)
      : [...list, value];

  const submit = () => {
    onSubmit({
      targetSemester: targetSemester.trim(),
      currentGrade: Number(grade),
      desiredCredits: useDesired && desiredCredits ? Number(desiredCredits) : null,
      workloadPreference: workload,
      careerGoals,
      unavailableWeekdays,
      unavailableSlots: current?.unavailableSlots ?? [],
      preferredCourseCodes: splitCodes(preferredText),
      avoidedCourseCodes: splitCodes(avoidedText),
      notes: notes.trim() ? notes.trim() : null,
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-base font-semibold">規劃條件</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          這些條件只用於這次規劃，會跟著工作區一起過期清除。
          不含成績，也不會寫進共用的知識庫。
        </p>
      </div>

      {/* --- 目標學期 --- */}
      <Field label="目標學期" required error={errorFor("targetSemester")}>
        {semesters.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {semesters.map((semester) => (
              <Chip
                key={semester}
                active={targetSemester === semester}
                onClick={() => setTargetSemester(semester)}
              >
                {semester}
              </Chip>
            ))}
          </div>
        ) : (
          <Input
            value={targetSemester}
            onChange={(event) => setTargetSemester(event.target.value)}
            placeholder="115-2"
            className="h-8 max-w-[10rem] text-sm"
          />
        )}
        {semesters.length === 0 ? (
          <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
            目前沒有已匯入的開課目錄，所以排不出課表。
          </p>
        ) : null}
      </Field>

      {/* --- 年級 --- */}
      <Field label="目前年級" required error={errorFor("currentGrade")}>
        <div className="flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5].map((value) => (
            <Chip
              key={value}
              active={Number(grade) === value}
              onClick={() => setGrade(String(value))}
            >
              {value <= 4 ? `${value} 年級` : "延修"}
            </Chip>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {current?.suggestedGrade
            ? `依你的入學年度推算是 ${current.suggestedGrade} 年級，這只是建議值。`
            : "請填你這學期的實際身分。"}
          休學、延畢、轉系都會讓推算不準，選課公告也明寫年級要依當期實際身分確認，
          所以請自己確認一次 —— 這個數字決定學分上下限。
        </p>
      </Field>

      {/* --- 學分 --- */}
      <Field label="希望的總學分或負荷" required error={errorFor("desiredCredits")}>
        <div className="flex flex-wrap gap-1.5">
          <Chip active={!useDesired} onClick={() => setUseDesired(false)}>
            用負荷偏好
          </Chip>
          <Chip active={useDesired} onClick={() => setUseDesired(true)}>
            我自己填學分
          </Chip>
        </div>

        {useDesired ? (
          <Input
            type="number"
            min={0}
            max={40}
            value={desiredCredits}
            onChange={(event) => setDesiredCredits(event.target.value)}
            placeholder="18"
            className="mt-2 h-8 max-w-[8rem] text-sm"
          />
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {WORKLOAD_OPTIONS.map((option) => (
              <Chip
                key={option.value}
                active={workload === option.value}
                onClick={() => setWorkload(option.value)}
                title={option.hint}
              >
                {option.label}
              </Chip>
            ))}
          </div>
        )}
        {errorFor("workloadPreference") ? (
          <p className="mt-1 text-[11px] text-destructive">
            {errorFor("workloadPreference")}
          </p>
        ) : null}
      </Field>

      {/* --- 發展方向 --- */}
      <Field label="發展方向（選填，可多選）" error={errorFor("careerGoals")}>
        <div className="flex flex-wrap gap-1.5">
          {CAREER_OPTIONS.map((option) => (
            <Chip
              key={option.value}
              active={careerGoals.includes(option.value)}
              onClick={() =>
                setCareerGoals((list) => toggle(list, option.value))
              }
            >
              {option.label}
            </Chip>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          前三個是乙組的特色學程，畢業前至少要完成一項。比對的是學校在選課訊息
          標的學程歸屬，不是猜課名；「研究所準備」沒有這種標記，比對的是考科課名。
          選了之後會多一個 Plan B，保留大約三分之一的學分給這些課 ——
          只影響排序，不會因此跳過必修，也不代表學程就算修畢。
        </p>
      </Field>

      {/* --- 不排課的星期 --- */}
      <Field
        label="整天不排課的星期（選填）"
        error={errorFor("unavailableWeekdays")}
      >
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => (
            <Chip
              key={day.value}
              active={unavailableWeekdays.includes(day.value)}
              onClick={() =>
                setUnavailableWeekdays((list) => toggle(list, day.value))
              }
            >
              {day.label}
            </Chip>
          ))}
        </div>
      </Field>

      {/* --- 指定與排除 --- */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="一定要修的課號（選填）"
          error={errorFor("preferredCourseCodes")}
        >
          <Input
            value={preferredText}
            onChange={(event) => setPreferredText(event.target.value)}
            placeholder="EEB211, EEB332"
            className="h-8 text-sm"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            這些課會優先排進每一個方案，不受目標學分限制。
          </p>
        </Field>

        <Field label="不想選的課號（選填）" error={errorFor("avoidedCourseCodes")}>
          <Input
            value={avoidedText}
            onChange={(event) => setAvoidedText(event.target.value)}
            placeholder="EEB216"
            className="h-8 text-sm"
          />
        </Field>
      </div>

      <Field label="其他說明（選填）" error={errorFor("notes")}>
        <Textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="例如：想留星期五去實習"
          rows={2}
          className="text-sm"
        />
        <p className="mt-1 text-[11px] text-muted-foreground">
          這一欄不參與計算。規劃器只看上面那些結構化條件 ——
          系統不會自己把文字解讀成規劃條件。
        </p>
      </Field>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button onClick={submit} disabled={isSaving} size="sm">
          {isSaving ? (
            <Icons.activity className="mr-1.5 h-3.5 w-3.5 animate-pulse" />
          ) : (
            <Icons.check className="mr-1.5 h-3.5 w-3.5" />
          )}
          儲存條件
        </Button>
        {onCancel ? (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            取消
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div>
      <Label className="mb-1.5 block text-xs font-medium">
        {label}
        {required ? <span className="ml-0.5 text-destructive">*</span> : null}
      </Label>
      {children}
      {error ? (
        <p className="mt-1 text-[11px] text-destructive">{error}</p>
      ) : null}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
  title,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        "rounded-full border px-2.5 py-1 text-xs transition",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "bg-card hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}
