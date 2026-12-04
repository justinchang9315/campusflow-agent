import type { NextFunction, Request, RequestHandler, Response } from "express";
import { SESSION_COOKIE, resolveSession, type AuthUser } from "../lib/auth";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** 只在記憶體中作為私人修課資料的隔離鍵，不得寫入日誌。 */
      sessionToken?: string;
    }
  }
}

/** 讀 cookie 解析出使用者，但不強制登入 —— 給 /auth/me 這種端點用。 */
export const attachUser: RequestHandler = (req, _res, next) => {
  const token = (req.cookies as Record<string, string> | undefined)?.[
    SESSION_COOKIE
  ];
  const user = resolveSession(token);
  if (user && token) {
    req.user = user;
    req.sessionToken = token;
  }
  next();
};

/**
 * 未登入一律 401。
 *
 * 回應刻意不說明「帳號不存在」還是「密碼錯誤」，也不透露資源是否存在 ——
 * 不屬於自己的對話回 404 而非 403，避免用錯誤碼列舉別人的對話 id。
 */
export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({ error: "請先登入" });
    return;
  }
  next();
}
