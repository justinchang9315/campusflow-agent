import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import conversationsRouter from "./conversations";
import agentRouter from "./agent";
import { attachUser } from "../middlewares/require-auth";

const router: IRouter = Router();

// 先把 cookie 解析成 req.user，之後各路由再決定要不要強制登入
router.use(attachUser);

router.use(healthRouter);
router.use(authRouter);
router.use(conversationsRouter);
router.use(agentRouter);

export default router;
