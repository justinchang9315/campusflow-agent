import type { AgentVisualStep } from '@workspace/api-client-react';
import { Icons } from '@/components/icons';
import { cn } from '@/lib/utils';

/**
 * 垂直流程圖。刻意用 CSS 畫而不是引入 mermaid：
 * 步驟數固定在 4~5 個，用 flex + 一條絕對定位的連接線就夠，
 * 省掉一個會卡 minimumReleaseAge 的相依套件，也不必處理圖表的深色模式。
 */

const STEP_STYLES: Record<
  AgentVisualStep['status'],
  { ring: string; dot: string; label: string; icon: React.ReactNode; badge: string | null }
> = {
  done: {
    ring: 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40',
    dot: 'bg-emerald-500 text-white',
    label: 'text-foreground',
    icon: <Icons.check className="h-3.5 w-3.5" />,
    badge: null,
  },
  active: {
    ring: 'border-blue-300 bg-blue-50 ring-2 ring-blue-200/60 dark:border-blue-800 dark:bg-blue-950/40 dark:ring-blue-900/50',
    dot: 'bg-blue-500 text-white',
    label: 'text-foreground font-semibold',
    icon: <Icons.activity className="h-3.5 w-3.5" />,
    badge: '進行中',
  },
  blocked: {
    ring: 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40',
    dot: 'bg-destructive text-white',
    label: 'text-foreground',
    icon: <Icons.x className="h-3.5 w-3.5" />,
    badge: '失敗',
  },
  pending: {
    ring: 'border-dashed border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/30',
    dot: 'bg-amber-500 text-white',
    label: 'text-muted-foreground',
    icon: <Icons.clock className="h-3.5 w-3.5" />,
    badge: '待授權',
  },
  skipped: {
    ring: 'border-border bg-muted/50',
    dot: 'bg-muted-foreground/30 text-muted-foreground',
    label: 'text-muted-foreground line-through',
    icon: <Icons.x className="h-3.5 w-3.5" />,
    badge: '未執行',
  },
};

export function FlowDiagram({ steps }: { steps: AgentVisualStep[] }) {
  return (
    <ol className="relative flex flex-col gap-3">
      {steps.map((step, index) => {
        const style = STEP_STYLES[step.status];
        const isLast = index === steps.length - 1;

        return (
          <li key={step.id} className="relative flex gap-3">
            {/* 連接線：最後一步不畫 */}
            {!isLast && (
              <span
                aria-hidden
                className="absolute left-[11px] top-7 h-[calc(100%+0.75rem-1.75rem)] w-px bg-border"
              />
            )}

            <span
              className={cn(
                'relative z-10 mt-1.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full',
                style.dot,
                step.status === 'active' && 'animate-pulse',
              )}
            >
              {style.icon}
            </span>

            <div className={cn('min-w-0 flex-1 rounded-lg border p-3', style.ring)}>
              <div className="mb-1 flex items-start justify-between gap-2">
                <p className={cn('text-sm leading-tight', style.label)}>
                  <span className="mr-1.5 text-xs tabular-nums text-muted-foreground">
                    {index + 1}.
                  </span>
                  {step.label}
                </p>
                {style.badge && (
                  <span className="shrink-0 rounded bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {style.badge}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{step.detail}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
