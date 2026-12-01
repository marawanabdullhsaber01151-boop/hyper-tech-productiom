/** @format */
// مرتجعات الموردين وإشعار المدين (57ج).
//   GET  /supplier-returns                    قائمة (?status)                    مشتريات + مخازن
//   GET  /supplier-returns/receipt/:receiptId بنود الإيصال المتاح إرجاعها          مشتريات
//   GET  /supplier-returns/:id                تفاصيل + بنود                      مشتريات + مخازن
//   POST /supplier-returns                    طلب مرتجع                          مشتريات
//   POST /supplier-returns/:id/approve        اعتماد                              مدير المشتريات/الإدارة العليا
//   POST /supplier-returns/:id/reject         رفض                                 مدير المشتريات/الإدارة العليا
//   POST /supplier-returns/:id/dispatch       صرف: خروج مخزون + إشعار مدين + قيد    مخازن
//   POST /supplier-returns/:id/cancel         إلغاء قبل الصرف                      صاحب الطلب/مدير المشتريات/الإدارة العليا
//   GET  /debit-notes/:id                     إشعار مدين                          مشتريات + مخازن + مالية
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "../db";
import { requireAuth, requireRole } from "../middleware/auth";
import { notifyRole, notifyUser } from "../lib/notifications";
import { PERMISSIONS } from "../lib/permissions";
import { parseIdParam } from "../lib/validate";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { RTV_DECIDE_ROLES, RTV_REQUEST_ROLES, RTV_STATUSES, RTV_VIEW_ROLES, RTV_WAREHOUSE_ROLES } from "../lib/supplierReturnCore";
import { approveReturn, cancelReturn, createReturn, dispatchReturn, getDebitNote, getReturn, listReturns, receiptReturnable, rejectReturn, type RtvActor } from "../lib/supplierReturns";

const router = Router();
const qty = z.string().trim().regex(/^\d+(\.\d{1,3})?$/);
const requestSchema = z.object({ receiptId: z.number().int().positive(), reason: z.string().trim().min(3).max(500), lines: z.array(z.object({ receiptLineId: z.number().int().positive(), qty })).min(1).max(100) });
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const approveSchema = z.object({ note: z.string().trim().max(500).nullish() });

/** رسائل القاعدة (RAISE EXCEPTION) بتيجي جوه سلسلة cause. */
function dbMessageHas(err: unknown, needle: string): boolean {
  let cur: unknown = err;
  for (let i = 0; i < 4 && typeof cur === "object" && cur !== null; i += 1) {
    if (String((cur as { message?: unknown }).message ?? "").includes(needle)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

const send = (res: Response, next: NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message } });
    return;
  }
  if (e instanceof Error && (e as { code?: string }).code === "PERIOD_CLOSED") {
    res.status(422).json({ error: { message: e.message } });
    return;
  }
  if (dbMessageHas(e, "RTV_CLOSED") || dbMessageHas(e, "RTV_FLOW")) {
    res.status(409).json({ error: { message: "حالة المرتجع اتغيّرت. حدّث الصفحة وجرّب تاني" } });
    return;
  }
  next(e);
};

async function actorOf(req: Request): Promise<RtvActor> {
  const u = req.user!;
  return { userId: u.userId, username: u.username, role: u.role, scope: await warehouseScopeOf(u.role, u.userId), ip: req.ip, userAgent: req.get("user-agent") ?? undefined };
}
const has = (list: readonly string[], role: string) => list.includes(role);
const viewers = [requireAuth, requireRole(...RTV_VIEW_ROLES)];

router.get("/supplier-returns", ...viewers, async (req, res, next) => {
  try {
    const q = z.object({ status: z.enum(RTV_STATUSES).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    const role = req.user!.role;
    res.json({ items: await listReturns(db, q), canRequest: has(RTV_REQUEST_ROLES, role), canDecide: has(RTV_DECIDE_ROLES, role), canWarehouse: has(RTV_WAREHOUSE_ROLES, role) });
  } catch (e) {
    next(e);
  }
});

router.get("/supplier-returns/receipt/:receiptId", requireAuth, requireRole(...RTV_REQUEST_ROLES), async (req, res, next) => {
  try {
    const receiptId = parseIdParam(req.params.receiptId, res);
    if (receiptId === null) return;
    const r = await receiptReturnable(db, receiptId);
    if (!r) {
      res.status(404).json({ error: { message: "إيصال الاستلام مش موجود" } });
      return;
    }
    res.json(r);
  } catch (e) {
    next(e);
  }
});

router.get("/supplier-returns/:id", ...viewers, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const r = await getReturn(db, id);
    if (!r) {
      res.status(404).json({ error: { message: "المرتجع مش موجود" } });
      return;
    }
    res.json(r);
  } catch (e) {
    next(e);
  }
});

router.post("/supplier-returns", requireAuth, requireRole(...RTV_REQUEST_ROLES), async (req, res, next) => {
  try {
    const p = requestSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اكتب سبب المرتجع واختار الأصناف والكميات (أرقام لحد 3 خانات عشرية)" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => createReturn(tx, actor, p.data));
    await notifyRole("purchasing_manager", { type: "supplier_return", title: `طلب مرتجع مورد ${r.number}`, body: `أمر ${r.poNumber}: محتاج اعتمادك.`, referenceType: "supplier_return", referenceId: r.id });
    res.status(201).json(r);
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/supplier-returns/:id/approve", requireAuth, requireRole(...RTV_DECIDE_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const p = approveSchema.safeParse(req.body ?? {});
    if (!p.success) {
      res.status(400).json({ error: { message: "الملاحظة طويلة" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => approveReturn(tx, actor, id, p.data.note ?? null));
    await notifyRole("warehouse_manager", { type: "supplier_return", title: `مرتجع مورد ${r.number} معتمد`, body: "جهّز البضاعة واصرفها للمورد.", referenceType: "supplier_return", referenceId: id });
    if (r.requestedBy) await notifyUser(r.requestedBy, { type: "supplier_return", title: `مرتجع ${r.number} اتعتمد`, body: "مستني صرف المخزن.", referenceType: "supplier_return", referenceId: id });
    res.json({ id, status: "approved" });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/supplier-returns/:id/reject", requireAuth, requireRole(...RTV_DECIDE_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const p = reasonSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اكتب سبب الرفض (3 حروف على الأقل)" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => rejectReturn(tx, actor, id, p.data.reason));
    if (r.requestedBy) await notifyUser(r.requestedBy, { type: "supplier_return", title: `مرتجع ${r.number} اترفض`, body: "افتح المرتجع وشوف السبب.", referenceType: "supplier_return", referenceId: id });
    res.json({ id, status: "rejected" });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/supplier-returns/:id/dispatch", requireAuth, requireRole(...RTV_WAREHOUSE_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => dispatchReturn(tx, actor, id));
    if (r.requestedBy) await notifyUser(r.requestedBy, { type: "supplier_return", title: `مرتجع ${r.number} اتصرف`, body: `اتصدر إشعار المدين ${r.debitNoteNumber}.`, referenceType: "supplier_return", referenceId: id });
    res.json({ id, status: "dispatched", debitNoteId: r.debitNoteId, debitNoteNumber: r.debitNoteNumber, total: r.total, poStatus: r.poStatus, ledger: r.ledger });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/supplier-returns/:id/cancel", requireAuth, requireRole(...RTV_VIEW_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const p = reasonSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اكتب سبب الإلغاء (3 حروف على الأقل)" } });
      return;
    }
    const actor = await actorOf(req);
    await db.transaction((tx) => cancelReturn(tx, actor, id, p.data.reason));
    res.json({ id, status: "cancelled" });
  } catch (e) {
    send(res, next, e);
  }
});

const noteViewers = [...new Set([...PERMISSIONS.finance.view, ...RTV_VIEW_ROLES])];
router.get("/debit-notes/:id", requireAuth, requireRole(...noteViewers), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const n = await getDebitNote(db, id);
    if (!n) {
      res.status(404).json({ error: { message: "إشعار المدين مش موجود" } });
      return;
    }
    res.json(n);
  } catch (e) {
    next(e);
  }
});

export default router;
