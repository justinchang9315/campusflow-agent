import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { config } from "../lib/config";

const router: IRouter = Router();

/**
 * `selfRegister` 在這裡而不是另開端點：登入頁無論如何都要先問一次伺服器
 * 活著沒有，順便把這個旗標帶回去，就不必為了決定要不要畫註冊分頁再多一次
 * 往返。沒有它的話，同學會看到一個按下去才失敗的註冊表單。
 */
router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({
    status: "ok",
    selfRegister: config.allowSelfRegister,
  });
  res.json(data);
});

export default router;
