import { existsSync } from "node:fs";
import { join } from "node:path";
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { fromRepoRoot } from "./lib/paths";
import { recordServerError } from "./lib/alerting";

const app: Express = express();

/**
 * 信任前面那一層反向代理（Cloudflare Tunnel 或 Caddy）送來的 X-Forwarded-*。
 *
 * 不是為了 cookie —— cookie 的 secure 看的是 NODE_ENV。是為了速率限制：
 * 沒有這一行，`req.ip` 對每個請求都會是代理那一個位址，整個封測的流量
 * 會被算成同一個來源，上限會在第一個人用完之前就先鎖住所有人。
 */
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// 2026-12-28 拿掉 cors()：封測改成單一行程同時供前端與 API，天然同源。
// 開發時 Vite 的 /api proxy 也是同源（瀏覽器只看到 5173）。留著一個不限
// 來源的 CORS 中介層，對一個用 cookie 認證的站台只有壞處沒有好處。
// 真的需要跨源時請加 origin 白名單 + credentials: true，不要改回 cors()。
app.use(cookieParser());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: "找不到這個端點。" });
};

/**
 * 統一錯誤出口。
 *
 * Express 預設的錯誤處理器在非 production 會把堆疊寫進回應 body —— 那裡面有
 * 伺服器的絕對路徑與內部模組結構。試用者只需要知道下一步能做什麼，所以細節
 * 一律只進日誌，回應固定是安全的 JSON。
 */
const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  const status = Number(
    (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode ??
      500,
  );

  logger.error(
    { err, status, method: req.method, url: req.url.split("?")[0] },
    "Unhandled request error",
  );

  // 只有伺服器端的錯誤算數。4xx 多半是使用者輸入，一個人連點十次
  // 壞掉的表單不該把你從睡夢中叫起來。
  if (status >= 500) recordServerError(status);

  // 回應已經開始寫出時不能再換內容，交回 Express 收尾。
  if (res.headersSent) {
    next(err);
    return;
  }

  if (status === 413) {
    res.status(413).json({ error: "檔案超過大小上限，請確認不超過 5 MB。" });
    return;
  }
  if (status === 415) {
    res.status(415).json({ error: "不支援這種檔案格式。" });
    return;
  }
  if (status === 400) {
    res.status(400).json({ error: "請求內容無法解析。" });
    return;
  }
  if (status > 400 && status < 500) {
    res.status(status).json({ error: "這個請求無法處理。" });
    return;
  }

  res
    .status(500)
    .json({ error: "伺服器處理失敗，請稍後再試；若持續發生請回報給開發者。" });
};

// 只接 /api 底下的漏網路徑。順序重要：放在靜態檔之前，API 的 404 才不會
// 被下面的 SPA fallback 吃掉變成一份 index.html。
app.use("/api", notFound);

/**
 * 同一個行程供前端靜態檔，TLS 交給外層的 Cloudflare Tunnel 或 Caddy。
 *
 * 零件最少、同源天然成立、不必設 CORS，10～20 人的量體完全夠。
 * 目錄不存在就整段不掛 —— 開發時走 Vite dev server，這裡沒東西可供。
 */
const webRoot = fromRepoRoot("artifacts/campus-agent/dist/public");

if (existsSync(webRoot)) {
  app.use(express.static(webRoot));

  // wouter 用 history API 做路由，直接開 /conversations 這種網址時伺服器上
  // 沒有對應檔案，要回 index.html 讓前端自己解析。
  // 寫成 middleware 而不是 app.get(樣式)：Express 5 換到 path-to-regexp v8，
  // "*" 不再是合法的路徑樣式。
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    res.sendFile(join(webRoot, "index.html"));
  });
  logger.info({ webRoot }, "Serving frontend from the API process");
} else {
  logger.info({ webRoot }, "No frontend build found; API only");
}

app.use(errorHandler);

export default app;
