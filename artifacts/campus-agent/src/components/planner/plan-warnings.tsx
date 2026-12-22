import type {
  PlanSource,
  PlanWarning,
  PlanWarningSeverity,
  PreferenceConflict,
} from "@workspace/api-client-react";
import { Icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * 方案的警告、未知項目與來源（11_18Agent.md §12.2、§11）。
 *
 * 嚴重度分三級，而顯示方式刻意不一樣：
 *
 *   blocking  紅色、在最上面、而且旁邊的「確認方案」按鈕會被停用。
 *   warning   琥珀色。真實存在的問題，但擋下來學生就無法規劃。
 *   info      灰色、可收合。這些是出處與範圍限制，不是問題，
 *             但也不能藏起來 —— 收合的預設是展開第一次看到的時候。
 *
 * **嚴重度一律用伺服器回的 severity，不由前端依 code 推。** 伺服器那邊
 * 有一張集中的對照表（warnings.ts），前端自己推一套就會在新增代碼時
 * 悄悄分歧，結果是一個有硬違規的方案在畫面上看起來可以確認。
 */

const SEVERITY_STYLE: Record<
  PlanWarningSeverity,
  { box: string; icon: typeof Icons.alert; label: string }
> = {
  blocking: {
    box: "border-destructive/50 bg-destructive/10 text-destructive",
    icon: Icons.shieldAlert,
    label: "必須解決",
  },
  warning: {
    box: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
    icon: Icons.alert,
    label: "請注意",
  },
  info: {
    box: "border-border bg-muted/50 text-muted-foreground",
    icon: Icons.help,
    label: "說明",
  },
};

export function PlanWarningSummary({ warnings }: { warnings: PlanWarning[] }) {
  const important = warnings.filter(({ severity }) => severity !== "info");
  if (important.length === 0) return null;

  const blocking = important.filter(({ severity }) => severity === "blocking");
  const preview = (blocking.length > 0 ? blocking : important)[0]!;
  const attentionCount = important.length - blocking.length;

  return (
    <details className={cn("rounded-xl border px-3 py-2.5", SEVERITY_STYLE[preview.severity].box)}>
      <summary className="cursor-pointer text-sm font-semibold">
        方案警告（{important.length} 項）
        <span className="ms-2 text-xs font-normal">
          {blocking.length > 0 && `${blocking.length} 項必須解決`}
          {blocking.length > 0 && attentionCount > 0 && " · "}
          {attentionCount > 0 && `${attentionCount} 項請注意`}
        </span>
        <span className="mt-1.5 block text-xs font-normal">{preview.message}</span>
      </summary>
      <PlanWarningList warnings={important} className="mt-3" />
    </details>
  );
}

export function PlanWarningList({
  warnings,
  className,
}: {
  warnings: PlanWarning[];
  className?: string;
}) {
  if (warnings.length === 0) return null;
  const severities = ["blocking", "warning", "info"] as const;
  const ordered = [...warnings].sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity));

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="警告分類">
        {severities.map((severity) => {
          const count = warnings.filter((warning) => warning.severity === severity).length;
          return count > 0 && <span key={severity} className={cn("rounded-full border px-2 py-1 text-xs font-medium", SEVERITY_STYLE[severity].box)}>{SEVERITY_STYLE[severity].label} {count}</span>;
        })}
      </div>
      {ordered.map((warning, index) => {
        const style = SEVERITY_STYLE[warning.severity];
        const Icon = style.icon;
        return (
          <div
            key={`${warning.code}-${index}`}
            className={cn("rounded-lg border p-2.5 text-xs", style.box)}
          >
            <p className="flex items-start gap-1.5">
              <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                <span className="font-semibold">{style.label}：</span>
                {warning.message}
              </span>
            </p>
            {warning.courseCodes.length > 0 ? (
              <p className="mt-1 pl-5 font-mono text-[11px] opacity-80">
                {warning.courseCodes.join("、")}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 無法判定的項目。
 *
 * 這一區永遠不會是空的，而那是刻意的：目錄只含本系開課、先修規則沒有
 * 經核對的來源、特色學程的完成認定要系辦判斷。空陣列會讓學生以為
 * 系統已經全部確認過。
 */
export function PlanMissingData({ items }: { items: string[] }) {
  if (items.length === 0) return null;

  return (
    <div>
      <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="flex gap-1.5">
            <span className="shrink-0">·</span>
            <span>{item}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted-foreground">
        這些項目方案沒有算進來。涉及畢業資格時請向系辦或教務處確認。
      </p>
    </div>
  );
}

export function PlanSourceList({ sources }: { sources: PlanSource[] }) {
  if (sources.length === 0) return null;

  return (
    <div>
      <ul className="flex flex-col gap-1.5 text-xs">
        {sources.map((source) => (
          <li key={source.id}>
            <span className="mr-1 rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
              {source.id}
            </span>
            {source.url ? (
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent-foreground underline underline-offset-2"
              >
                {source.title}
              </a>
            ) : (
              <span>{source.title}</span>
            )}
            <span className="ml-1 text-muted-foreground">
              （適用 {source.effectiveYear}）
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted-foreground">
        knowledge 是依官方公開資料做的非官方整理，不是校方正式答覆。
      </p>
    </div>
  );
}

/**
 * 學生自己兩個條件撞在一起的地方。
 *
 * 刻意放在最上面、用最強的顏色，而且**不收合**。這一區的典型內容是
 * 「你說 EEB221 一定要修，但它只開在你排除的星期五」—— 一門他親口說
 * 一定要修的課如果只出現在折疊的「為什麼沒推薦」清單裡，那就是系統
 * 替他做了選擇（§8 禁止的靜默修改規劃條件）。
 *
 * 也刻意不提供「要不要幫你自動放寬」的按鈕：放棄哪一邊是他的決定。
 */
export function PreferenceConflictList({
  conflicts,
}: {
  conflicts: PreferenceConflict[];
}) {
  if (conflicts.length === 0) return null;

  return (
    <div className="rounded-lg border-2 border-amber-400 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
        <Icons.shieldQuestion className="h-4 w-4" />
        你的條件有 {conflicts.length} 處互相矛盾，需要你決定
      </p>
      <ul className="flex flex-col gap-1.5 text-xs text-amber-900 dark:text-amber-200">
        {conflicts.map((conflict) => (
          <li key={conflict.courseCode}>
            <span className="font-medium">
              {conflict.courseCode} {conflict.courseName}
            </span>
            <span className="block">{conflict.reason}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-amber-800 dark:text-amber-300">
        系統沒有替你二選一。要排進這門課請到「調整條件」放寬對應的時段限制，
        或者把它從「一定要修」拿掉。
      </p>
    </div>
  );
}
