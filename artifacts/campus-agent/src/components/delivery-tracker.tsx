import { useEffect, useState } from 'react';
import type { AgentDelivery } from '@workspace/api-client-react';
import { Icons } from '@/components/icons';
import { cn } from '@/lib/utils';

/**
 * 機器人配送進度。
 *
 * 進度不是後端推送的，而是由 dispatchedAt + totalSeconds 在前端換算。
 * 後端只記「何時出發」，所以沒有背景排程器、沒有 WebSocket；
 * 這裡用 200ms 的 tick 讓機器人平滑移動，而不是跟著 4 秒的輪詢一格一格跳。
 */

function useElapsedSeconds(dispatchedAt: string | null | undefined, active: boolean): number {
  const [elapsed, setElapsed] = useState(() =>
    dispatchedAt ? (Date.now() - new Date(dispatchedAt).getTime()) / 1000 : 0,
  );

  useEffect(() => {
    if (!dispatchedAt || !active) return;

    const tick = () => setElapsed((Date.now() - new Date(dispatchedAt).getTime()) / 1000);
    tick();

    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [dispatchedAt, active]);

  return elapsed;
}

const STATUS_LABEL: Record<AgentDelivery['status'], { text: string; className: string }> = {
  awaiting_approval: {
    text: '等待派遣授權',
    className: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  },
  in_transit: {
    text: '配送中',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
  },
  delivered: {
    text: '已簽收',
    className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  },
  aborted: {
    text: '已取消',
    className: 'bg-muted text-muted-foreground',
  },
};

export function DeliveryTracker({ delivery }: { delivery: AgentDelivery }) {
  const inTransit = delivery.status === 'in_transit';
  const elapsed = useElapsedSeconds(delivery.dispatchedAt, inTransit);

  const total = delivery.totalSeconds || 1;
  const progress =
    delivery.status === 'delivered'
      ? 1
      : inTransit
        ? Math.min(1, Math.max(0, elapsed / total))
        : 0;

  const remaining = Math.max(0, Math.ceil(total - elapsed));
  const status = STATUS_LABEL[delivery.status];

  return (
    <div className="flex flex-col gap-4">
      {/* 狀態列 */}
      <div className="rounded-lg border bg-card p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <Icons.bot className="h-4 w-4 text-primary" />
            {delivery.robotId}
          </span>
          <span
            className={cn('rounded px-2 py-0.5 text-[11px] font-medium', status.className)}
          >
            {status.text}
          </span>
        </div>

        <dl className="flex flex-col gap-1 text-xs">
          {delivery.pickup && (
            <div className="flex gap-2">
              <dt className="w-10 shrink-0 text-muted-foreground">取件</dt>
              <dd className="min-w-0">{delivery.pickup}</dd>
            </div>
          )}
          {delivery.destination && (
            <div className="flex gap-2">
              <dt className="w-10 shrink-0 text-muted-foreground">送達</dt>
              <dd className="min-w-0">{delivery.destination}</dd>
            </div>
          )}
        </dl>

        {inTransit && (
          <>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-blue-500 transition-[width] duration-200 ease-linear"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
            <p className="mt-1.5 flex justify-between text-[11px] tabular-nums text-muted-foreground">
              <span>{Math.round(progress * 100)}%</span>
              <span>剩餘約 {remaining} 秒</span>
            </p>
          </>
        )}

        {delivery.status === 'delivered' && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
            <Icons.checkCircle className="h-3.5 w-3.5" />
            配送完成，系辦人員已簽收
          </p>
        )}

        {delivery.status === 'awaiting_approval' && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <Icons.shieldQuestion className="mt-px h-3.5 w-3.5 shrink-0" />
            dispatch_robot 尚未被呼叫；核可後才會派出
          </p>
        )}
      </div>

      {/* 路線與航點 */}
      <ol className="relative flex flex-col gap-3">
        {/* 底線 */}
        <span aria-hidden className="absolute bottom-3 left-[11px] top-3 w-px bg-border" />
        {/* 已完成的進度線 */}
        <span
          aria-hidden
          className="absolute left-[11px] top-3 w-px bg-blue-500 transition-[height] duration-200 ease-linear"
          style={{ height: `calc((100% - 1.5rem) * ${progress})` }}
        />

        {delivery.waypoints.map((waypoint) => {
          const reached = progress * total >= waypoint.atSecond;
          const isCurrent =
            inTransit &&
            reached &&
            !delivery.waypoints.some(
              (other) => other.atSecond > waypoint.atSecond && progress * total >= other.atSecond,
            );

          return (
            <li key={waypoint.id} className="relative flex gap-3">
              <span
                className={cn(
                  'relative z-10 mt-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                  reached
                    ? 'border-blue-500 bg-blue-500 text-white'
                    : 'border-border bg-background text-muted-foreground',
                  isCurrent && 'ring-4 ring-blue-200 dark:ring-blue-900',
                )}
              >
                {isCurrent ? (
                  <Icons.bot className="h-3 w-3" />
                ) : reached ? (
                  <Icons.check className="h-3 w-3" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                )}
              </span>

              <div className="min-w-0 flex-1 pb-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <p
                    className={cn(
                      'text-sm leading-tight',
                      reached ? 'font-medium' : 'text-muted-foreground',
                    )}
                  >
                    {waypoint.label}
                  </p>
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {Math.round(waypoint.atSecond)}s
                  </span>
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  {waypoint.detail}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
