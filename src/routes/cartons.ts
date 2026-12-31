/** @format */
// T5-A (ADR 0090): الكرتونة وQR — التعبئة وطباعة الاستيكر، استلام المخزن بالمسح، الإلغاء قبل الاستلام.
import { Router, type Request } from "express";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { packCartonsSchema, productionBatchesTable, productionCartonsTable, productionWorkflowOrdersTable, receiveCartonSchema, voidCartonSchema, warehousesTable } from "../db/schema";
import { cartonOverpackTolerancePct } from "../domain/settings-registry";
import { requireAuth, requirePermission } from "../middleware/auth";
import { cartonPayload, cartonTally, PACKABLE_STATUSES, packError, receiveError, verifyCartonScan, voidCartonError } from "../lib/cartonCore";
import { sealKeyProblem } from "../lib/invoiceSealCore";
import { writeAuditEvent } from "../lib/governance";
import { hasPermission } from "../lib/permissionProbe";
import { nextPhase0Number } from "../lib/phase0";
import { loadSettingValues } from "../lib/settingsStore";
import { inScope } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";

const router = Router();
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const parseId = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw fail(400, "رقم غير صالح", "BAD_ID");
  return n;
};
/** مفتاح توقيع الـQR (مشتق من مفتاح ختم الفاتورة بفصل نطاق). من غيره مفيش استيكر موثوق. */
function cartonKey(): string {
  const p = sealKeyProblem(process.env.INVOICE_SEAL_KEY);
  if (p) throw fail(503, "مفتاح توقيع الكراتين (INVOICE_SEAL_KEY) مش متضبط على السيرفر أو ضعيف", "SEAL_KEY_MISSING");
  return process.env.INVOICE_SEAL_KEY!.trim();
}
async function audit(req: Request, actionKey: string, resourceId: number, afterData: object, tx: Tx) {
  await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey, resourceType: "production_carton", resourceId, afterData: afterData as never, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx as never });
}

const packedOf = async (tx: Tx | typeof db, orderId: number) => {
  const [r] = await tx.select({ n: sql<string>`coalesce(sum(${productionCartonsTable.qty}), 0)::text` }).from(productionCartonsTable).where(and(eq(productionCartonsTable.workflowOrderId, orderId), ne(productionCartonsTable.status, "voided")));
  return Math.round(Number(r?.n ?? 0));
};
const tallyOf = async (tx: Tx | typeof db, orderId: number) =>
  cartonTally(await tx.select({ status: productionCartonsTable.status, qty: productionCartonsTable.qty }).from(productionCartonsTable).where(eq(productionCartonsTable.workflowOrderId, orderId)));

// أوامر قابلة للتعبئة (من غير بيانات العميل).
router.get("/cartons/pack-orders", requireAuth, requirePermission("cartons.pack"), async (_req, res, next) => {
  try {
    const rows = await db
      .select({ id: productionWorkflowOrdersTable.id, orderNumber: productionWorkflowOrdersTable.orderNumber, productName: productionWorkflowOrdersTable.productName, lengthM: productionWorkflowOrdersTable.lengthM, qty: productionWorkflowOrdersTable.qty, piecesPerCarton: productionWorkflowOrdersTable.piecesPerCarton, status: productionWorkflowOrdersTable.workflowStatus, orderKind: productionWorkflowOrdersTable.orderKind })
      .from(productionWorkflowOrdersTable)
      .where(inArray(productionWorkflowOrdersTable.workflowStatus, [...PACKABLE_STATUSES]))
      .orderBy(desc(productionWorkflowOrdersTable.id))
      .limit(100);
    const ids = rows.map((r) => r.id);
    const sums = ids.length
      ? await db.select({ id: productionCartonsTable.workflowOrderId, n: sql<string>`coalesce(sum(${productionCartonsTable.qty}), 0)::text` }).from(productionCartonsTable).where(and(inArray(productionCartonsTable.workflowOrderId, ids), ne(productionCartonsTable.status, "voided"))).groupBy(productionCartonsTable.workflowOrderId)
      : [];
    const m = new Map(sums.map((s) => [s.id, Math.round(Number(s.n))]));
    res.json({ data: rows.map((r) => ({ ...r, packedPieces: m.get(r.id) ?? 0 })) });
  } catch (err) { next(err); }
});

// تعبئة: بيعمل count كرتونة بنفس عدد القطع، تحت قفل صف الأمر (منع تجاوز متزامن)، وبيرجّع حمولة الـQR للطباعة.
router.post("/cartons", requireAuth, requirePermission("cartons.pack"), async (req, res, next) => {
  try {
    const body = packCartonsSchema.parse(req.body);
    const key = cartonKey();
    const tolerance = cartonOverpackTolerancePct(await loadSettingValues(db));
    const out = await db.transaction(async (tx) => {
      const [o] = await tx.select({ id: productionWorkflowOrdersTable.id, status: productionWorkflowOrdersTable.workflowStatus, qty: productionWorkflowOrdersTable.qty, lengthM: productionWorkflowOrdersTable.lengthM, orderNumber: productionWorkflowOrdersTable.orderNumber, productName: productionWorkflowOrdersTable.productName }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, body.workflowOrderId)).limit(1).for("update");
      if (!o) throw fail(404, "أمر الإنتاج غير موجود");
      const e = packError({ orderStatus: o.status, qty: body.qty, count: body.count, orderQty: o.qty, packedPieces: await packedOf(tx, o.id), tolerancePct: tolerance });
      if (e) throw fail(e.code === "ORDER_NOT_PACKABLE" ? 409 : 422, e.message, e.code);
      const [batch] = await tx.select({ id: productionBatchesTable.id }).from(productionBatchesTable).where(and(eq(productionBatchesTable.workflowOrderId, o.id), eq(productionBatchesTable.status, "open"))).orderBy(desc(productionBatchesTable.id)).limit(1);
      const made: Array<typeof productionCartonsTable.$inferSelect> = [];
      for (let i = 0; i < body.count; i++) {
        const code = await nextPhase0Number(tx, "carton");
        const [c] = await tx.insert(productionCartonsTable).values({ cartonCode: code, workflowOrderId: o.id, batchId: batch?.id ?? null, qty: body.qty.toFixed(3), lengthM: o.lengthM, packedBy: req.user!.userId }).returning();
        made.push(c!);
      }
      await audit(req, "carton.pack", made[0]!.id, { orderId: o.id, orderNumber: o.orderNumber, qty: body.qty, count: body.count, codes: made.map((c) => c.cartonCode) }, tx);
      return { o, made };
    });
    res.status(201).json({ data: out.made.map((c) => ({ ...c, payload: cartonPayload(c.cartonCode, key), orderNumber: out.o.orderNumber, productName: out.o.productName })) });
  } catch (err) { next(err); }
});

const listQuery = z.object({ orderId: z.coerce.number().int().positive().optional(), status: z.enum(["packed", "received", "voided"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(60) });
router.get("/cartons", requireAuth, async (req, res, next) => {
  try {
    const allowed = (await hasPermission(req, "cartons.pack")) || (await hasPermission(req, "cartons.receive")) || (await hasPermission(req, "cartons.manage"));
    if (!allowed) throw fail(403, "مفيش صلاحية", "FORBIDDEN");
    const q = listQuery.parse(req.query);
    const where = and(q.orderId ? eq(productionCartonsTable.workflowOrderId, q.orderId) : undefined, q.status ? eq(productionCartonsTable.status, q.status) : undefined);
    const rows = await db
      .select({ c: productionCartonsTable, orderNumber: productionWorkflowOrdersTable.orderNumber, productName: productionWorkflowOrdersTable.productName, warehouseName: warehousesTable.name })
      .from(productionCartonsTable)
      .innerJoin(productionWorkflowOrdersTable, eq(productionWorkflowOrdersTable.id, productionCartonsTable.workflowOrderId))
      .leftJoin(warehousesTable, eq(warehousesTable.id, productionCartonsTable.warehouseId))
      .where(where)
      .orderBy(desc(productionCartonsTable.id))
      .limit(q.limit);
    res.json({ data: rows.map((r) => ({ ...r.c, orderNumber: r.orderNumber, productName: r.productName, warehouseName: r.warehouseName })) });
  } catch (err) { next(err); }
});

// عدّاد الكراتين لأمر (للأمين وقت تأكيد الاستلام): معلومة مساعدة بس، الكمية الفعلية بيحددها الأمين بنفسه (ADR 0073).
router.get("/cartons/tally/:orderId", requireAuth, async (req, res, next) => {
  try {
    const allowed = (await hasPermission(req, "cartons.pack")) || (await hasPermission(req, "cartons.receive")) || (await hasPermission(req, "cartons.manage"));
    if (!allowed) throw fail(403, "مفيش صلاحية", "FORBIDDEN");
    res.json({ data: await tallyOf(db, parseId(req.params.orderId)) });
  } catch (err) { next(err); }
});

// إعادة طباعة الاستيكر (نفس الـQR): بيزوّد عدّاد الطباعة ويتسجّل.
router.get("/cartons/:id/label", requireAuth, async (req, res, next) => {
  try {
    if (!((await hasPermission(req, "cartons.pack")) || (await hasPermission(req, "cartons.manage")))) throw fail(403, "مفيش صلاحية", "FORBIDDEN");
    const id = parseId(req.params.id);
    const key = cartonKey();
    const out = await db.transaction(async (tx) => {
      const [c] = await tx.select().from(productionCartonsTable).where(eq(productionCartonsTable.id, id)).limit(1).for("update");
      if (!c) throw fail(404, "الكرتونة غير موجودة");
      if (c.status === "voided") throw fail(409, "الكرتونة ملغية", "CARTON_VOIDED");
      const [o] = await tx.select({ orderNumber: productionWorkflowOrdersTable.orderNumber, productName: productionWorkflowOrdersTable.productName }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, c.workflowOrderId)).limit(1);
      const [u] = await tx.update(productionCartonsTable).set({ printCount: sql`${productionCartonsTable.printCount} + 1` }).where(eq(productionCartonsTable.id, id)).returning();
      await audit(req, "carton.reprint", id, { code: c.cartonCode, printCount: u!.printCount }, tx);
      return { ...u!, payload: cartonPayload(c.cartonCode, key), orderNumber: o?.orderNumber ?? "", productName: o?.productName ?? "" };
    });
    res.json({ data: out });
  } catch (err) { next(err); }
});

// استلام المخزن بمسح الـQR: التوقيع يتفحص أولًا، وبعدين الحالة والمرحلة ونوع المخزن ونطاق الأمين، تحت قفل الكرتونة.
router.post("/cartons/receive", requireAuth, requirePermission("cartons.receive"), async (req, res, next) => {
  try {
    const body = receiveCartonSchema.parse(req.body);
    const v = verifyCartonScan(body.scan, cartonKey());
    if (!v.ok) throw fail(422, v.problem === "FORMAT" ? "الكود المقروء مش كود كرتونة" : "توقيع الكرتونة غلط — الاستيكر ده مش من النظام", v.problem === "FORMAT" ? "SCAN_FORMAT" : "SCAN_SIGNATURE");
    const scope = await warehouseScopeOf(req.user!.role, req.user!.userId);
    if (!inScope(scope, body.warehouseId)) throw fail(403, "المخزن ده مش في نطاقك", "WAREHOUSE_OUT_OF_SCOPE");
    const out = await db.transaction(async (tx) => {
      const [c] = await tx.select().from(productionCartonsTable).where(eq(productionCartonsTable.cartonCode, v.code)).limit(1).for("update");
      if (!c) throw fail(404, "الكرتونة مش موجودة في النظام", "CARTON_NOT_FOUND");
      const [o] = await tx.select({ id: productionWorkflowOrdersTable.id, status: productionWorkflowOrdersTable.workflowStatus, kind: productionWorkflowOrdersTable.orderKind, orderNumber: productionWorkflowOrdersTable.orderNumber, productName: productionWorkflowOrdersTable.productName }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, c.workflowOrderId)).limit(1);
      const [wh] = await tx.select({ active: warehousesTable.active, kind: warehousesTable.kind }).from(warehousesTable).where(eq(warehousesTable.id, body.warehouseId)).limit(1);
      const e = receiveError({ status: c.status, orderStatus: o?.status ?? "", orderKind: o?.kind ?? "customer", warehouse: wh });
      if (e) throw fail(e.code === "WAREHOUSE_NOT_FOUND" ? 404 : e.code === "WAREHOUSE_KIND_INVALID" ? 422 : 409, e.message, e.code);
      const [u] = await tx.update(productionCartonsTable).set({ status: "received", warehouseId: body.warehouseId, receivedBy: req.user!.userId, receivedAt: new Date() }).where(eq(productionCartonsTable.id, c.id)).returning();
      await audit(req, "carton.receive", c.id, { code: c.cartonCode, orderNumber: o?.orderNumber, qty: c.qty, warehouseId: body.warehouseId }, tx);
      return { carton: { ...u!, orderNumber: o?.orderNumber ?? "", productName: o?.productName ?? "" }, tally: await tallyOf(tx, c.workflowOrderId) };
    });
    res.json({ data: out });
  } catch (err) { next(err); }
});

router.patch("/cartons/:id/void", requireAuth, requirePermission("cartons.manage"), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const body = voidCartonSchema.parse(req.body);
    const out = await db.transaction(async (tx) => {
      const [c] = await tx.select().from(productionCartonsTable).where(eq(productionCartonsTable.id, id)).limit(1).for("update");
      if (!c) throw fail(404, "الكرتونة غير موجودة");
      const e = voidCartonError({ status: c.status, reason: body.reason });
      if (e) throw fail(409, e.message, e.code);
      const [u] = await tx.update(productionCartonsTable).set({ status: "voided", voidedBy: req.user!.userId, voidedAt: new Date(), voidReason: body.reason }).where(eq(productionCartonsTable.id, id)).returning();
      await audit(req, "carton.void", id, { code: c.cartonCode, reason: body.reason }, tx);
      return u!;
    });
    res.json({ data: out });
  } catch (err) { next(err); }
});

export default router;
