import { useState } from 'react';
import type { AgentRun, AgentVisualMetric, AgentVisualSource } from '@workspace/api-client-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Icons } from '@/components/icons';
import { FlowDiagram } from '@/components/flow-diagram';
import { DeliveryTracker } from '@/components/delivery-tracker';
import { PlanActions } from '@/components/planner/plan-actions';
import { cn } from '@/lib/utils';

/**
 * 右側工作區：Agent 回答的附圖。兩個頁籤 —
 *   視覺化：流程圖 / 學分缺口儀表 / 重點簡報
 *   執行軌跡：完整 trace，資安論述的細節都在這裡
 */

type Tab = 'visual' | 'trace';

function MetricBar({ metric }: { metric: AgentVisualMetric }) {
  const hasTotal = typeof metric.total === 'number' && metric.total > 0;
  const pct = hasTotal ? Math.min(100, (metric.value / metric.total!) * 100) : null;
  const complete = hasTotal && metric.value >= metric.total!;

  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium">{metric.label}</p>
        <p className="shrink-0 tabular-nums">
          <span className="text-xl font-bold tracking-tight">{metric.value}</span>
          {hasTotal && (
            <span className="text-sm text-muted-foreground"> / {metric.total}</span>
          )}
          {metric.unit && (
            <span className="ml-1 text-xs text-muted-foreground">{metric.unit}</span>
          )}
        </p>
      </div>

      {pct !== null && (
        <div className="mb-2 h-2 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              'h-full rounded-full transition-all',
              complete ? 'bg-emerald-500' : 'bg-amber-500',
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {metric.hint && <p className="text-xs text-muted-foreground">{metric.hint}</p>}
    </div>
  );
}

function SourceList({ sources }: { sources: AgentVisualSource[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <Icons.searchCode className="h-3.5 w-3.5" />
        引用來源
      </p>
      <p className="rounded-md bg-muted/40 px-2.5 py-2 text-[10px] leading-relaxed text-muted-foreground">
        可點擊的來源會直接連到原始資料。標示「提案規格」者為本專案自訂規範，非現行校內規章。
      </p>
      {sources.map((source) => (
        <div key={source.qaId} className="rounded-lg border bg-muted/30 p-3">
          <div className="mb-1 flex items-center gap-2">
            <code className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium dark:bg-muted">
              {source.qaId}
            </code>
            {source.effectiveYear && (
              <span className="text-[10px] text-muted-foreground">
                適用 {source.effectiveYear} 學年度
              </span>
            )}
          </div>
          <p className="mb-1 text-sm leading-tight">{source.title}</p>
          {source.url && (
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="break-all text-xs text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
            >
              {source.url}
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

const TRACE_DOT: Record<string, string> = {
  ok: 'bg-emerald-500',
  warning: 'bg-amber-500',
  blocked: 'bg-destructive',
  pending: 'bg-blue-500 animate-pulse',
};

function TraceList({ run }: { run: AgentRun }) {
  return (
    <ol className="flex flex-col gap-3">
      {run.trace.map((item) => (
        <li key={item.id} className="flex gap-3">
          <span
            className={cn(
              'mt-1.5 h-2 w-2 shrink-0 rounded-full',
              TRACE_DOT[item.status] ?? 'bg-muted-foreground/40',
            )}
          />
          <div className="min-w-0 flex-1">
            <div className="mb-0.5 flex items-baseline justify-between gap-2">
              <p className="font-mono text-xs font-semibold">{item.title}</p>
              <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                {format(new Date(item.at), 'HH:mm:ss')}
              </span>
            </div>
            <span className="mb-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground dark:bg-muted">
              {item.kind}
            </span>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {item.detail}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function WorkspacePanel({
  run,
  onClose,
}: {
  run: AgentRun;
  onClose: () => void;
}) {
  const visual = run.visual;
  const [tab, setTab] = useState<Tab>(visual ? 'visual' : 'trace');

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-l bg-card">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{visual?.title ?? '執行軌跡'}</h2>
          <p className="truncate font-mono text-[10px] text-muted-foreground">
            {run.id.split('-')[0]} · {run.state}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 rounded-full"
          onClick={onClose}
          aria-label="關閉工作區"
        >
          <Icons.x className="h-4 w-4" />
        </Button>
      </header>

      <div className="flex shrink-0 gap-1 border-b px-3 py-2">
        {visual && (
          <button
            onClick={() => setTab('visual')}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              tab === 'visual'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted',
            )}
          >
            視覺化
          </button>
        )}
        <button
          onClick={() => setTab('trace')}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            tab === 'trace'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted',
          )}
        >
          執行軌跡 ({run.trace.length})
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === 'trace' || !visual ? (
          <TraceList run={run} />
        ) : (
          <div className="flex flex-col gap-4">
            {visual.summary && (
              <p className="rounded-lg bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
                {visual.summary}
              </p>
            )}

            {visual.kind === 'flow' && visual.steps && visual.steps.length > 0 && (
              <FlowDiagram steps={visual.steps} />
            )}

            {visual.kind === 'delivery' && visual.delivery && (
              <DeliveryTracker delivery={visual.delivery} />
            )}

            {visual.kind === 'metrics' && visual.metrics && (
              <div className="flex flex-col gap-3">
                {visual.metrics.map((metric) => (
                  <MetricBar key={metric.label} metric={metric} />
                ))}
              </div>
            )}

            {visual.kind === 'slide' && visual.bullets && (
              <ul className="flex flex-col gap-2.5">
                {visual.bullets.map((bullet, index) => (
                  <li key={index} className="flex gap-2.5 rounded-lg border bg-card p-3">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded bg-primary/10 text-[11px] font-bold tabular-nums text-primary">
                      {index + 1}
                    </span>
                    <p className="text-sm leading-relaxed">{bullet}</p>
                  </li>
                ))}
              </ul>
            )}

            {visual.actions && visual.actions.length > 0 && (
              <PlanActions actions={visual.actions} />
            )}

            {visual.sources && visual.sources.length > 0 && (
              <SourceList sources={visual.sources} />
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
