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
 * ⚠️ 帳號與密碼的格式限制目前刻意放寬（2026-12-10，為了方便測試）。
 *
 * 已移除：帳號的字元集限制（原本只允許英數與 `_ . -`）、帳號 3 字下限、
 * 密碼 8 字下限。現在只剩「不能空白」與長度上限。
 *
 * **開放給同學之前要還原。** 對應 `封測待辦清單.md` 第 1 節 ——
 * 那一節的結論是封測改成預先配發帳號並關閉自助註冊，所以屆時這支端點
 * 會直接回 403；若最後決定保留自助註冊，就必須把下限與字元集加回來。
 *
 * 保留的兩個上限不是測試的阻礙，不要一起拿掉：
 *   密碼上限  scrypt 是刻意慢的 KDF，無上限的輸入等於一個很便宜的
 *             消耗伺服器 CPU 的方法。
 *   帳號上限  它會進一個有 UNIQUE 索引的欄位。
 */
router.post("/auth/register", async (req, res) => {
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "請輸入帳號與密碼（帳號 64 字內，密碼 200 字內）",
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

export default router;
