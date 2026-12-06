/** @format */
// تقييم الطلب بعد التسليم والشكاوى (الخطوة 58).
//   POST /portal/orders/:batchRef/feedback — العميل بيقيّم إرسالية اتسلّمت كلها (نطاق الشركة من الجلسة، مش من العميل).
//   GET  /order-feedback                   — الموظفين: قايمة التقييمات وملخصها (متابعة الاتصال من المهمة المربوطة).
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { db } from "../db";
import { requireAuth, requireRole } from "../middleware/auth";
import { requirePortalAuth } from "../middleware/portal-auth";
import { FEEDBACK_VIEW_ROLES, lowStarsFrom, replyHoursFrom, summarize } from "../lib/feedbackCore";
import { listFeedback, submitFeedback } from "../lib/orderFeedback";
import { loadSettingValues } from "../lib/settingsStore";
import { parseBefore } from "../lib/movementsCore";

const router = Router();

const send = (res: Response, next: NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message } });
    return;
  }
  next(e);
};

router.post("/portal/orders/:batchRef/feedback", requirePortalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req.portalAuth;
    if (!auth) {
      res.status(401).json({ error: { message: "غير مصرح" } });
      return;
    }
    const canViewCompany = auth.can("orders.view_company");
    const canViewOwn = auth.can("orders.view_own");
    if (!canViewCompany && !canViewOwn) {
      res.status(403).json({ error: { code: "PORTAL_PERMISSION_DENIED", message: "مفيش عندك صلاحية للحاجة دي" } });
      return;
    }
    const batchRef = String(req.params.batchRef ?? "").trim();
    if (!batchRef || batchRef.length > 80) {
      res.status(400).json({ error: { message: "مرجع الطلب غير صحيح" } });
      return;
    }
    const body = (req.body ?? {}) as { stars?: unknown; reasons?: unknown; comment?: unknown };
    const out = await db.transaction((tx) =>
      submitFeedback(tx, { companyId: auth.companyId, memberId: auth.memberId, userId: auth.userId, canViewCompany, canViewOwn, ip: req.ip, userAgent: req.get("user-agent") }, batchRef, body),
    );
    res.status(201).json(out);
  } catch (err) {
    send(res, next, err);
  }
});

router.get("/order-feedback", requireAuth, requireRole(...FEEDBACK_VIEW_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await loadSettingValues();
    const lowStars = lowStarsFrom(settings["feedback.low_stars"]);
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
    const out = await listFeedback(db, { onlyLow: q.low === "1", limit, before: parseBefore(q.before) });
    res.json({ items: out.items, next: out.next, summary: summarize(out.stars, lowStars), lowStars, replyHours: replyHoursFrom(settings["feedback.reply_hours"]) });
  } catch (err) {
    send(res, next, err);
  }
});

export default router;
