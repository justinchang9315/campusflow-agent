import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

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
app.use(cors());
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

// 只接 /api 底下的漏網路徑，將來若在同一個行程掛前端靜態檔才不會被攔截。
app.use("/api", notFound);
app.use(errorHandler);

export default app;
