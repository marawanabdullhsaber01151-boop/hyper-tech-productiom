/** @format */
// مرتجعات العملاء وإشعار الدائن (57أ).
//   GET  /sales-returns                    قائمة (?status)                        مبيعات + مخازن
//   GET  /sales-returns/order/:orderId     أصناف الأمر وكمية المتاح إرجاعها          مبيعات
//   GET  /sales-returns/:id                تفاصيل + سطور                           مبيعات + مخازن
//   POST /sales-returns                    طلب مرتجع                              مبيعات
//   POST /sales-returns/:id/receive        استلام فعلي (حجر)                       مخازن
//   POST /sales-returns/:id/inspect        فحص سليم/تالف                           مخازن
//   POST /sales-returns/:id/approve        اعتماد + إشعار دائن + مخزون + قيد         الإدارة العليا
//   POST /sales-returns/:id/reject         رفض                                    الإدارة العليا
//   POST /sales-returns/:id/cancel         إلغاء قبل الفحص                          صاحب الطلب/الإدارة العليا
//   GET  /credit-notes/:id                 إشعار دائن                              مبيعات + مالية
import { Router, type NextFunction, type Request, type Response } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { requireAuth, requireRole } from "../middleware/auth";
import { InvoiceError } from "../lib/salesInvoices";
import { notifyRole, notifyUser } from "../lib/notifications";
import { PERMISSIONS } from "../lib/permissions";
import { parseIdParam } from "../lib/validate";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { returnableMilli, RETURN_DECIDE_ROLES, RETURN_REQUEST_ROLES, RETURN_VIEW_ROLES, RETURN_WAREHOUSE_ROLES, RETURN_STATUSES } from "../lib/salesReturnCore";
import { approveReturn, cancelReturn, createReturn, returnItemSql, getCreditNote, getReturn, inspectReturn, listReturns, receiveReturn, rejectReturn, type ReturnActor } from "../lib/salesReturns";

const router = Router();
const qty = z.string().trim().regex(/^\d+(\.\d{1,3})?$/);
const requestSchema = z.object({ orderId: z.number().int().positive(), reason: z.string().trim().min(3).max(500), lines: z.array(z.object({ orderItemId: z.number().int().positive(), qty, note: z.string().trim().max(300).nullish() })).min(1).max(100) });
const receiveSchema = z.object({ warehouseId: z.number().int().positive(), lines: z.array(z.object({ lineId: z.number().int().positive(), qtyReceived: qty })).min(1).max(100) });
const inspectSchema = z.object({ lines: z.array(z.object({ lineId: z.number().int().positive(), qtyGood: qty, qtyScrap: qty, note: z.string().trim().max(300).nullish() })).min(1).max(100) });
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
  if (e instanceof InvoiceError) {
    res.status(e.status).json({ error: { message: e.message, code: e.code } });
    return;
  }
  if (e instanceof Error && "status" in e) {
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message } });
    return;
  }
  if (e instanceof Error && (e as { code?: string }).code === "PERIOD_CLOSED") {
    res.status(422).json({ error: { message: e.message } });
    return;
  }
  if (dbMessageHas(e, "SR_CLOSED") || dbMessageHas(e, "SR_FLOW")) {
    res.status(409).json({ error: { message: "حالة المرتجع اتغيّرت. حدّث الصفحة وجرّب تاني" } });
    return;
  }
  next(e);
};

async function actorOf(req: Request): Promise<ReturnActor> {
  const u = req.user!;
  return { userId: u.userId, username: u.username, role: u.role, scope: await warehouseScopeOf(u.role, u.userId), ip: req.ip, userAgent: req.get("user-agent") ?? undefined };
}

const viewers = [requireAuth, requireRole(...RETURN_VIEW_ROLES)];

router.get("/sales-returns", ...viewers, async (req, res, next) => {
  try {
    const q = z.object({ status: z.enum(RETURN_STATUSES).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    const role = req.user!.role;
    res.json({
      items: await listReturns(db, q),
      canRequest: (RETURN_REQUEST_ROLES as readonly string[]).includes(role),
      canWarehouse: (RETURN_WAREHOUSE_ROLES as readonly string[]).includes(role),
      canDecide: (RETURN_DECIDE_ROLES as readonly string[]).includes(role),
    });
  } catch (e) {
    next(e);
  }
});

router.get("/sales-returns/order/:orderId", requireAuth, requireRole(...RETURN_REQUEST_ROLES), async (req, res, next) => {
  try {
    const orderId = parseIdParam(req.params.orderId, res);
    if (orderId === null) return;
    const res1 = await db.execute(sql`select o.id, o.order_number as "orderNumber", o.status, (select invoice_number from sales_invoices where order_id = o.id) as "invoiceNumber" from sales_orders o where o.id = ${orderId}`);
    const order = (res1 as unknown as { rows: Array<Record<string, string | null>> }).rows[0];
    if (!order) {
      res.status(404).json({ error: { message: "أمر البيع مش موجود" } });
      return;
    }
    const items = (await db.execute(sql`select soi.id, soi.description, soi.qty::text as qty, soi.unit_price::text as "unitPrice" from sales_order_items soi where soi.order_id = ${orderId} and ${returnItemSql("soi")} is not null order by soi.id`)) as unknown as { rows: Array<{ id: number; description: string; qty: string; unitPrice: string }> };
    const used = (await db.execute(sql`
      select l.order_item_id as "itemId", r.status, l.qty_requested::text as requested, l.qty_received::text as received
      from sales_return_lines l join sales_returns r on r.id = l.return_id where r.order_id = ${orderId}`)) as unknown as { rows: Array<{ itemId: number; status: string; requested: string; received: string | null }> };
    res.json({
      order,
      items: items.rows.map((i) => ({ ...i, returnable: (returnableMilli(i.qty, used.rows.filter((u) => Number(u.itemId) === Number(i.id))) / 1000).toFixed(3) })),
    });
  } catch (e) {
    next(e);
  }
});

router.get("/sales-returns/:id", ...viewers, async (req, res, next) => {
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

router.post("/sales-returns", requireAuth, requireRole(...RETURN_REQUEST_ROLES), async (req, res, next) => {
  try {
    const p = requestSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اكتب سبب المرتجع واختار الأصناف والكميات (أرقام لحد 3 خانات عشرية)" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => createReturn(tx, actor, p.data));
    await notifyRole("warehouse_manager", { type: "sales_return", title: `طلب مرتجع ${r.number}`, body: `أمر ${r.orderNumber}: جهّز استلام البضاعة المرتجعة.`, referenceType: "sales_return", referenceId: r.id });
    res.status(201).json(r);
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/sales-returns/:id/receive", requireAuth, requireRole(...RETURN_WAREHOUSE_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const p = receiveSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اختار المخزن وسجّل المستلم لكل صنف" } });
      return;
    }
    const actor = await actorOf(req);
    await db.transaction((tx) => receiveReturn(tx, actor, id, p.data));
    res.json({ id, status: "received" });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/sales-returns/:id/inspect", requireAuth, requireRole(...RETURN_WAREHOUSE_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const p = inspectSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "سجّل السليم والتالف لكل صنف" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => inspectReturn(tx, actor, id, p.data));
    const payload = { type: "sales_return", title: "مرتجع مستني اعتمادك", body: "اتفحص مرتجع ومحتاج قرارك لإصدار إشعار الدائن.", referenceType: "sales_return", referenceId: id };
    await Promise.all([notifyRole("executive_manager", payload), notifyRole("chairman", payload)]);
    res.json({ id, status: "inspected", creditTotal: r.creditTotal });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/sales-returns/:id/approve", requireAuth, requireRole(...RETURN_DECIDE_ROLES), async (req, res, next) => {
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
    if (r.requestedBy) await notifyUser(r.requestedBy, { type: "sales_return", title: `مرتجع ${r.number} اتعتمد`, body: `اتصدر إشعار الدائن ${r.creditNoteNumber}.`, referenceType: "sales_return", referenceId: id });
    res.json({ id, status: "approved", creditNoteId: r.creditNoteId, creditNoteNumber: r.creditNoteNumber, total: r.total, ledger: r.ledger, stockBooked: r.stockBooked });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/sales-returns/:id/reject", requireAuth, requireRole(...RETURN_DECIDE_ROLES), async (req, res, next) => {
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
    if (r.requestedBy) await notifyUser(r.requestedBy, { type: "sales_return", title: `مرتجع ${r.number} اترفض`, body: "ماتصدرش إشعار دائن. افتح المرتجع وشوف السبب.", referenceType: "sales_return", referenceId: id });
    res.json({ id, status: "rejected" });
  } catch (e) {
    send(res, next, e);
  }
});

router.post("/sales-returns/:id/cancel", requireAuth, requireRole(...RETURN_VIEW_ROLES), async (req, res, next) => {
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

const noteViewers = [...new Set([...PERMISSIONS.sales.view, ...PERMISSIONS.finance.view, ...RETURN_VIEW_ROLES])];
router.get("/credit-notes/:id", requireAuth, requireRole(...noteViewers), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const n = await getCreditNote(db, id);
    if (!n) {
      res.status(404).json({ error: { message: "إشعار الدائن مش موجود" } });
      return;
    }
    res.json(n);
  } catch (e) {
    next(e);
  }
});

export default router;
