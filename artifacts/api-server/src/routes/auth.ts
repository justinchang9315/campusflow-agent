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
  asLanguage,
  authenticate,
  createSession,
  createUser,
  destroySession,
  setUserLanguage,
} from "../lib/auth";
import { requireAuth } from "../middlewares/require-auth";
import { config } from "../lib/config";
import { authRateLimit } from "../middlewares/rate-limit";
import { deleteAccount } from "../lib/account-deletion";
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

/**
 * 封測是邀請制，這支端點預設直接回 403（`ALLOW_SELF_REGISTER`，見 config.ts）。
 *
 * 2026-12-10 為了測試放寬的格式限制已於 2026-12-28 還原：帳號 3 字下限與
 * 英數 `_ . -` 字元集、密碼 8 字下限，定義在 openapi 的 `RegisterInput`。
 * 配發的密碼是隨機產生的，所以這些規則在封測期間其實沒有作用 —— 它們的
 * 意義是讓 `ALLOW_SELF_REGISTER=true` 這個開關可以安全地被打開。
 *
 * 兩個上限的理由和下限不同，不要混在一起看：
 *   密碼上限  scrypt 是刻意慢的 KDF，無上限的輸入等於一個很便宜的
 *             消耗伺服器 CPU 的方法。
 *   帳號上限  它會進一個有 UNIQUE 索引的欄位。
 */
router.post("/auth/register", authRateLimit, async (req, res) => {
  // 擋在解析之前：關閉時連格式規則都不該透露。
  if (!config.allowSelfRegister) {
    res.status(403).json({
      error: "本系統目前為邀請制，請使用發給你的帳號登入。",
    });
    return;
  }

  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "帳號需 3～64 字，限英數與 _ . -；密碼需 8～200 字。",
    });
    return;
  }

  // zod 的 minLength 看的是原字串，所以全是空白的帳號會通過。
  // 擋在這裡而不是靠 zod：帳號會被 trim 後寫入，空字串會讓
  // username_fold 的唯一性失去意義。
  if (!parsed.data.username.trim()) {
    res.status(400).json({ error: "帳號不能只有空白。" });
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

router.post("/auth/login", authRateLimit, async (req, res) => {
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

/**
 * 語言偏好跟著帳號走，不是只記在瀏覽器。
 *
 * 不接受未知的語言代碼：介面只有這兩套字串，回答的提示詞也只有這兩套，
 * 收下一個不支援的值等於讓之後每一則回答都退回預設，而使用者以為切過了。
 */
router.patch("/auth/me/language", requireAuth, (req, res) => {
  const language = asLanguage((req.body as { language?: unknown } | undefined)?.language);
  if (!language) {
    res.status(400).json({ message: "不支援的語言；目前只有 zh-TW 與 en。" });
    return;
  }

  const updated = setUserLanguage(req.user!.id, language);
  if (!updated) {
    res.status(401).json({ message: "請重新登入。" });
    return;
  }
  res.json(GetCurrentUserResponse.parse(updated));
});

/**
 * 刪除帳號。封測待辦清單 §2。
 *
 * 要求在 body 重新輸入密碼，用 authenticate() 再驗一次 ——
 * 刪除不可逆，不能只靠一個 cookie。借用 authRateLimit：這支也是
 * 一個可以拿來猜密碼的端點，而且猜對的代價比登入更高。
 *
 * 回 204，前端收到之後要 queryClient.clear() 再導回登入頁。
 */
router.delete("/auth/account", authRateLimit, requireAuth, async (req, res) => {
  const password = (req.body as { password?: unknown } | undefined)?.password;
  if (typeof password !== "string" || password === "") {
    res.status(400).json({ error: "請輸入密碼以確認刪除。" });
    return;
  }

  const user = req.user!;
  const verified = await authenticate(user.username, password);
  if (!verified || verified.id !== user.id) {
    res.status(401).json({ error: "密碼錯誤。" });
    return;
  }

  const report = deleteAccount(user.id);
  // 不記 username —— 帳號已經不存在了，日誌不需要留下它。
  req.log.warn({ userId: user.id, ...report }, "Account deleted");

  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.status(204).end();
});

export default router;
