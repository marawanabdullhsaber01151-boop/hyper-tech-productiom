import type { NextFunction, Request, Response } from "express";
import { requirePermission } from "../middleware/auth";

/**
 * سؤال «هل المستخدم ده معاه إجراء كذا؟» بنفس منطق requirePermission بالظبط (استثناءات، أدوار، تفويض) بدون تكرار.
 * بيستخدم نفس الميدلوير ويلتقط نتيجته (next = نعم، أي رد = لا).
 */
export function hasPermission(req: Request, actionKey: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const res = {
      status() { return this; },
      json() { resolve(false); return this; },
    } as unknown as Response;
    const next: NextFunction = (err?: unknown) => (err ? reject(err) : resolve(true));
    void requirePermission(actionKey)(req, res, next).catch(reject);
  });
}
