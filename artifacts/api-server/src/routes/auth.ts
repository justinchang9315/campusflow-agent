import { Router, type IRouter, type Response } from "express";
import {
  GetCurrentUserResponse,
  LoginBody,
  LoginResponse,
  RegisterBody,
  RegisterResponse,
} from "@workspace/api-zod";
import {
  SESSION_COOKIE,
  UsernameTakenError,
  authenticate,
  createSession,
  createUser,
  destroySession,
} from "../lib/auth";
import { requireAuth } from "../middlewares/require-auth";
import { clearStudentRecords } from "../lib/student-records/session-store";

const router: IRouter = Router();

/**
 * session 用 httpOnly cookie 而不是 bearer token：
 * 前端走 Vite 的 /api proxy，所以是同源請求，瀏覽器會自動帶 cookie，
 * JS 讀不到 token。custom-fetch.ts 的註解也說 web app 應該用 cookie。
 */
function setSessionCookie(res: Response, userId: string): void {
  const { token, expiresAt } = createSession(userId);

  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // 本機開發走 http；production 必須由 HTTPS 反向代理終結 TLS。
    secure: process.env.NODE_ENV === "production",
    expires: expiresAt,
    path: "/",
  });
}

router.post("/auth/register", async (req, res) => {
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res
      .status(400)
      .json({ error: "帳號需 3-32 字（英數、_ . -），密碼至少 8 字" });
    return;
  }

  try {
    const user = await createUser(parsed.data);
    setSessionCookie(res, user.id);
    req.log.info({ userId: user.id }, "User registered");
    res.status(201).json(RegisterResponse.parse(user));
  } catch (error) {
    if (error instanceof UsernameTakenError) {
      res.status(409).json({ error: error.message });
      return;
    }
    throw error;
  }
});

router.post("/auth/login", async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "請輸入帳號與密碼" });
    return;
  }

  const user = await authenticate(parsed.data.username, parsed.data.password);
  if (!user) {
    // 不區分「帳號不存在」與「密碼錯誤」
    res.status(401).json({ error: "帳號或密碼錯誤" });
    return;
  }

  setSessionCookie(res, user.id);
  req.log.info({ userId: user.id }, "User signed in");
  res.json(LoginResponse.parse(user));
});

router.post("/auth/logout", (req, res) => {
  const token = (req.cookies as Record<string, string> | undefined)?.[
    SESSION_COOKIE
  ];
  if (token) clearStudentRecords(token);
  destroySession(token);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.status(204).end();
});

router.get("/auth/me", requireAuth, (req, res) => {
  res.json(GetCurrentUserResponse.parse(req.user));
});

export default router;
