/** @format */
// إشعارات السلامة وتتبّع الدفعة (الخطوة 59).
//   الموظفين: GET /safety-notices/affected?lot= (معاينة) | GET /safety-notices | GET /safety-notices/:id | POST /safety-notices (مسودة)
//             DELETE /safety-notices/:id (مسودة بس) | POST /safety-notices/:id/send | POST /safety-notices/:id/close
//   البوابة:  GET /portal/safety-notices | POST /portal/safety-notices/:id/ack  (نطاق الشركة من الجلسة، مش من العميل)
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { db } from "../db";
import { requireAuth, requireRole } from "../middleware/auth";
import { requirePortalAuth } from "../middleware/portal-auth";
import { FACTORY_FLOOR_ROLES } from "../lib/fieldMasking";
import { LOT_MAX, SAFETY_MANAGE_ROLES, SAFETY_VIEW_ROLES, maskCompanies, maskManual } from "../lib/safetyCore";
import { ackNotice, closeNotice, createNotice, deleteDraft, getNotice, listNotices, portalNotices, previewAffected, sendNotice, type Actor } from "../lib/safetyNotices";
import { parseBefore } from "../lib/movementsCore";

const router = Router();

const send = (res: Response, next: NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    const x = e as Error & { status: number; code?: string };
    res.status(x.status).json({ error: { message: e.message, ...(x.code ? { code: x.code } : {}) } });
    return;
  }
  next(e);
};

// أدوار الأرضية مابتشوفش هوية العملاء (نفس سياسة أوامر الإنتاج)
const maskedFor = (req: Request): boolean => FACTORY_FLOOR_ROLES.has(req.user!.role);

const actorOf = (req: Request): Actor => ({ userId: req.user!.userId, username: req.user!.username, ip: req.ip, userAgent: req.get("user-agent") });
const idOf = (req: Request, res: Response): number | null => {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n < 1) {
    res.status(400).json({ error: { message: "رقم الإشعار غير صحيح" } });
    return null;
  }
  return n;
};

router.get("/safety-notices/affected", requireAuth, requireRole(...SAFETY_MANAGE_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lot = String(req.query.lot ?? "").trim();
    if (!lot || lot.length > LOT_MAX) {
      res.status(400).json({ error: { message: "رقم التشغيلة مطلوب" } });
      return;
    }
    const p = await previewAffected(db, lot);
    const masked = maskedFor(req);
    res.json({ ...p, companies: maskCompanies(p.companies, masked), manual: maskManual(p.manual, masked) });
  } catch (err) {
    send(res, next, err);
  }
});

router.get("/safety-notices", requireAuth, requireRole(...SAFETY_VIEW_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
    res.json(await listNotices(db, { limit, before: parseBefore(q.before) }));
  } catch (err) {
    send(res, next, err);
  }
});

router.get("/safety-notices/:id", requireAuth, requireRole(...SAFETY_VIEW_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = idOf(req, res);
    if (id === null) return;
    const out = await getNotice(db, id);
    if (!out) {
      res.status(404).json({ error: { message: "الإشعار مش موجود" } });
      return;
    }
    const masked = maskedFor(req);
    res.json({ ...out, manual: maskManual(out.manual, masked), recipients: masked ? maskCompanies(out.recipients, true).map((r) => ({ ...r, ackedBy: null })) : out.recipients });
  } catch (err) {
    send(res, next, err);
  }
});

router.post("/safety-notices", requireAuth, requireRole(...SAFETY_MANAGE_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await db.transaction((tx) => createNotice(tx, actorOf(req), (req.body ?? {}) as Record<string, unknown>));
    res.status(201).json(out);
  } catch (err) {
    send(res, next, err);
  }
});

router.delete("/safety-notices/:id", requireAuth, requireRole(...SAFETY_MANAGE_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = idOf(req, res);
    if (id === null) return;
    await db.transaction((tx) => deleteDraft(tx, actorOf(req), id));
    res.status(204).send();
  } catch (err) {
    send(res, next, err);
  }
});

router.post("/safety-notices/:id/send", requireAuth, requireRole(...SAFETY_MANAGE_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = idOf(req, res);
    if (id === null) return;
    res.json(await db.transaction((tx) => sendNotice(tx, actorOf(req), id)));
  } catch (err) {
    send(res, next, err);
  }
});

router.post("/safety-notices/:id/close", requireAuth, requireRole(...SAFETY_MANAGE_ROLES), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = idOf(req, res);
    if (id === null) return;
    const body = (req.body ?? {}) as { note?: unknown };
    res.json(await db.transaction((tx) => closeNotice(tx, actorOf(req), id, body.note)));
  } catch (err) {
    send(res, next, err);
  }
});

router.get("/portal/safety-notices", requirePortalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req.portalAuth;
    if (!auth) {
      res.status(401).json({ error: { message: "غير مصرح" } });
      return;
    }
    res.json({ items: await portalNotices(db, auth.companyId) });
  } catch (err) {
    send(res, next, err);
  }
});

router.post("/portal/safety-notices/:id/ack", requirePortalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req.portalAuth;
    if (!auth) {
      res.status(401).json({ error: { message: "غير مصرح" } });
      return;
    }
    // الإقرار باسم الشركة: المالك أو اللي بيشوف طلبات الشركة. الموظف العادي مايقرّش بدالها.
    if (!auth.isOwner && !auth.can("orders.view_company")) {
      res.status(403).json({ error: { code: "PORTAL_PERMISSION_DENIED", message: "مفيش عندك صلاحية للحاجة دي" } });
      return;
    }
    const id = idOf(req, res);
    if (id === null) return;
    const out = await db.transaction((tx) =>
      ackNotice(tx, { companyId: auth.companyId, memberId: auth.memberId, userId: auth.userId, ip: req.ip, userAgent: req.get("user-agent") }, id),
    );
    res.json(out);
  } catch (err) {
    send(res, next, err);
  }
});

export default router;
