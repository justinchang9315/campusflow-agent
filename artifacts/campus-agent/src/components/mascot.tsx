import { cn } from '@/lib/utils';

/**
 * 吉祥物「元氣」—— 海豚。
 *
 * 用 inline SVG 而不是圖檔：可以直接吃 currentColor 跟著主題變色、
 * 任意尺寸不失真、不需要處理 asset 路徑，也不多一個網路請求。
 *
 * 名稱集中在 MASCOT_NAME，要改名只動這一個常數
 * （競賽匿名規定下若覺得「元」字有連結風險，改這裡就好）。
 */
export const MASCOT_NAME = '元氣';
export const PRODUCT_NAME = 'CampusFlow';

export function Dolphin({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden
      className={cn('shrink-0', className)}
    >
      {/* 身體 */}
      <path
        d="M54 20c-6.5-1.2-12 1.4-16.3 5.6-3.3 3.2-7.4 4.9-11.9 4.4-5.3-.6-9.6-3.2-13.3-7-1-1-2.7-.2-2.5 1.2.9 6.9 4.3 12.6 9.8 16.4-2.5 1.6-5.3 2.4-8.4 2.3-1.3 0-2 1.6-1 2.5 4.2 3.8 9.4 5.6 15.2 5.4 13.1-.5 23.6-9.6 27.2-22.3.8-2.8 1.3-5.3 1.5-7.4.1-1-.7-1.9-1.7-1.7l1.4.2z"
        fill="currentColor"
        opacity="0.92"
      />
      {/* 背鰭 */}
      <path
        d="M33.5 24.8c1.2-4.6 3.4-8.4 6.8-11.3.9-.8 2.3-.1 2.2 1.1-.3 3.9-1.6 7.4-3.9 10.4-1.6.5-3.3.5-5.1-.2z"
        fill="currentColor"
        opacity="0.6"
      />
      {/* 胸鰭 */}
      <path
        d="M28 38.5c-2.6 2.6-4.1 5.8-4.4 9.5-.1 1.2 1.3 1.9 2.2 1.1 2.9-2.6 4.8-5.8 5.6-9.5-1.1-.3-2.2-.7-3.4-1.1z"
        fill="currentColor"
        opacity="0.6"
      />
      {/* 眼睛 */}
      <circle cx="45.5" cy="25.5" r="1.9" fill="white" />
      <circle cx="45.9" cy="25.9" r="1" fill="#0b3b5c" />
      {/* 水花 */}
      <circle cx="12" cy="16" r="1.6" fill="currentColor" opacity="0.35" />
      <circle cx="18" cy="11" r="1.1" fill="currentColor" opacity="0.25" />
    </svg>
  );
}

/** 頭像：圓形漸層底 + 海豚。用在對話泡泡與頁首。 */
export function MascotAvatar({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex items-center justify-center rounded-full bg-gradient-to-br from-sky-400 to-cyan-600 text-white shadow-sm',
        className,
      )}
    >
      <Dolphin className="h-[70%] w-[70%]" />
    </span>
  );
}

/**
 * 海浪分隔線。放在頁首底部，用兩層不同透明度的波形做出水面的層次。
 */
export function WaveDivider({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1200 24"
      preserveAspectRatio="none"
      aria-hidden
      className={cn('block w-full', className)}
    >
      <path
        d="M0 12c100-10 200 10 300 4s200-16 300-8 200 16 300 10 200-14 300-10v18H0z"
        fill="currentColor"
        opacity="0.18"
      />
      <path
        d="M0 16c120-8 240 8 360 2s240-12 360-4 240 12 360 6v4H0z"
        fill="currentColor"
        opacity="0.3"
      />
    </svg>
  );
}
