/**
 * 開發時把「React 之外」的未捕捉錯誤顯示在畫面上。
 *
 * 取代 `@replit/vite-plugin-runtime-error-modal`（2026-12-10 隨著與 Replit
 * 脫鉤一起移除）。那個 plugin 做的事就是這件：把 runtime 錯誤彈到畫面上，
 * 不然你要一直開著 console 才會發現。
 *
 * 為什麼不是「移除就好」：
 *
 *   `ErrorBoundary` 只接得到 **render 階段**的錯誤。事件處理函式裡丟出的
 *   錯誤、`await` 失敗、沒有 catch 的 Promise —— 這些完全不會經過 React 的
 *   錯誤邊界，只會靜靜地進 console。開發時看不到它們，等於要靠運氣發現。
 *
 * 刻意很小，而且只在 `import.meta.env.DEV` 執行 —— production bundle 裡
 * 連這段程式都不會存在（Vite 會把它搖掉）。它只顯示訊息與堆疊，不試圖
 * 恢復狀態、不攔截錯誤（原本的 console 輸出照常發生）。
 *
 * mockup-sandbox 沒有裝這個：那是元件草稿頁，開著 console 就夠了。
 */

const CONTAINER_ID = "dev-error-reporter";

function ensureContainer(): HTMLElement {
  const existing = document.getElementById(CONTAINER_ID);
  if (existing) return existing;

  const container = document.createElement("div");
  container.id = CONTAINER_ID;
  container.setAttribute(
    "style",
    [
      "position:fixed",
      "inset:auto 1rem 1rem 1rem",
      "z-index:2147483647",
      "display:flex",
      "flex-direction:column",
      "gap:0.5rem",
      "max-height:60vh",
      "overflow:auto",
      "font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace",
      "pointer-events:none",
    ].join(";"),
  );
  document.body.appendChild(container);
  return container;
}

function show(kind: string, message: string, stack?: string): void {
  const card = document.createElement("div");
  card.setAttribute(
    "style",
    [
      "pointer-events:auto",
      "border:1px solid #f87171",
      "border-radius:0.5rem",
      "background:#450a0a",
      "color:#fecaca",
      "padding:0.75rem",
      "box-shadow:0 8px 24px rgba(0,0,0,0.35)",
      "white-space:pre-wrap",
      "word-break:break-word",
    ].join(";"),
  );

  const title = document.createElement("div");
  title.setAttribute(
    "style",
    "display:flex;gap:0.5rem;align-items:baseline;margin-bottom:0.25rem",
  );

  const label = document.createElement("strong");
  label.textContent = `${kind}（僅開發環境顯示）`;
  label.setAttribute("style", "flex:1");

  const close = document.createElement("button");
  close.textContent = "✕";
  close.setAttribute(
    "style",
    "all:unset;cursor:pointer;padding:0 0.25rem;color:#fecaca",
  );
  close.setAttribute("aria-label", "關閉");
  close.addEventListener("click", () => card.remove());

  title.append(label, close);

  const body = document.createElement("div");
  body.textContent = stack ? `${message}\n\n${stack}` : message;

  card.append(title, body);
  ensureContainer().appendChild(card);
}

/**
 * 掛上監聽。重複呼叫是安全的（`installed` 旗標），因為 Vite 的 HMR
 * 會讓這個模組被重新求值。
 */
let installed = false;

export function installDevErrorReporter(): void {
  if (!import.meta.env.DEV || installed) return;
  installed = true;

  window.addEventListener("error", (eventObject) => {
    // 載入失敗的 <img>／<script> 也會觸發 error，但它們不是例外，
    // 沒有 message 可顯示 —— 那種情況交給 Network 面板。
    if (!eventObject.error && !eventObject.message) return;
    const error = eventObject.error as Error | undefined;
    show(
      "未捕捉的錯誤",
      error?.message ?? eventObject.message,
      error?.stack,
    );
  });

  window.addEventListener("unhandledrejection", (eventObject) => {
    const reason = eventObject.reason as unknown;
    const error = reason instanceof Error ? reason : undefined;
    show(
      "未處理的 Promise rejection",
      error?.message ?? String(reason),
      error?.stack,
    );
  });
}
