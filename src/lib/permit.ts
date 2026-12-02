/** @format */
import type { Request, Response } from "express";
import { requirePermission } from "../middleware/auth";

/**
 * هل المستخدم الحالي عنده إجراء معيّن؟ بيستخدم نفس منطق requirePermission بالظبط
 * (الاستثناءات الفردية والمنح بتاريخ انتهاء والتفويض وصلاحية الرئيس) من غير ما يرد على الطلب.
 */
export function permits(req: Request, actionKey: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const res = {
      status() {
        return this;
      },
      json() {
        resolve(false);
        return this;
      },
    } as unknown as Response;
    requirePermission(actionKey)(req, res, (err?: unknown) => (err ? reject(err) : resolve(true))).catch(reject);
  });
}
