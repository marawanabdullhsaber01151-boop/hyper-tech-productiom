/** @format */

import { Router } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  stockMovementsTable,
  inventoryItemsTable,
  insertStockMovementSchema,
} from "../db";
import { warehousesTable } from "../db/schema";
import {
  requireAuth,
  requirePermission,
} from "../middleware/auth";
import { parseIdParam } from "../lib/validate";
import { applyStockMovement } from "../lib/stock";
import { inScope, kindsFor } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { findPostgresError } from "../middleware/errorHandler";
import { writeAuditEvent } from "../lib/governance";
import { permits } from "../lib/permit";
import { REVERSAL_REF, clampLimit, kindOfCategory, oppositeType, parseBefore, reasonOk, reversalProblem, warehouseRequired } from "../lib/movementsCore";
import { PERMISSIONS } from "../lib/permissions";
import { assertReferencedMovement } from "../lib/phase0";
import { withManualReference } from "../lib/stockManual";
import { convertEntry, loadUnitContexts } from "../lib/lineUnits";
import { updateAverageCost } from "../lib/inventoryCost";
import { FIELD_VISIBILITY } from "../lib/fieldMasking";

const router = Router();

type Row = Record<string, string | number | null>;
const rowsOf = (r: unknown): Row[] => (r as { rows: Row[] }).rows;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const send = (res: import("express").Response, next: import("express").NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    const code = (e as Error & { code?: unknown }).code;
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message, ...(typeof code === "string" ? { code } : {}) } });
    return;
  }
  next(e);
};

interface ListOpts {
  /** null = كل المخازن (مع الحركات القديمة من غير مخزن). مصفوفة = المخازن دي بس. */
  warehouseIds: number[] | null;
  itemId?: number;
  type?: string;
  ref?: string;
  from?: string;
  to?: string;
  before: number | null;
  limit: number;
}

/**
 * قايمة حركات بالرصيد بعد/قبل الحركة. الرصيد مربوط برصيد المخزن الحالي (stock_balances) ونازل منه بحركات اللي بعدها،
 * فمش بيتأثر بالصفحة اللي بنجيبها. فلاتر المخزن والصنف جوه (لأنها عمود التقسيم) وباقي الفلاتر برّه عشان الرصيد يفضل صح.
 */
async function listMovements(o: ListOpts) {
  const inner: ReturnType<typeof sql>[] = [];
  if (o.warehouseIds) inner.push(o.warehouseIds.length ? sql`m.warehouse_id in (${sql.join(o.warehouseIds.map((x) => sql`${x}`), sql`, `)})` : sql`false`);
  if (o.itemId) inner.push(sql`m.inventory_item_id = ${o.itemId}`);
  const outer: ReturnType<typeof sql>[] = [];
  if (o.before) outer.push(sql`x.id < ${o.before}`);
  if (o.type === "in" || o.type === "out") outer.push(sql`x.movement_type = ${o.type}`);
  if (o.ref) outer.push(sql`x.reference_type = ${o.ref}`);
  if (o.from) outer.push(sql`x.created_at >= ${o.from}::date`);
  if (o.to) outer.push(sql`x.created_at < (${o.to}::date + 1)`);
  const where = (xs: ReturnType<typeof sql>[]) => (xs.length ? sql`where ${sql.join(xs, sql` and `)}` : sql``);
  const res = await db.execute(sql`
    select * from (
      select m.id, m.created_at, m.inventory_item_id as item_id, i.name as item_name, i.unit as unit,
             m.warehouse_id, w.name as warehouse_name, w.kind as warehouse_kind,
             m.movement_type, m.qty::text as qty, m.reference_type, m.reference_id, m.notes,
             (coalesce(b.qty, 0) - coalesce(sum(case when m.movement_type = 'in' then m.qty else -m.qty end)
                over (partition by m.inventory_item_id, m.warehouse_id order by m.id desc rows between unbounded preceding and 1 preceding), 0))::text as balance_after,
             (select r.id from stock_movements r where r.reference_type = ${REVERSAL_REF} and r.reference_id = m.id limit 1) as reversed_by
      from stock_movements m
      join inventory_items i on i.id = m.inventory_item_id
      left join warehouses w on w.id = m.warehouse_id
      left join stock_balances b on b.item_id = m.inventory_item_id and b.warehouse_id = m.warehouse_id
      ${where(inner)}
    ) x
    ${where(outer)}
    order by x.id desc
    limit ${o.limit + 1}`);
  const all = rowsOf(res);
  const page = all.slice(0, o.limit);
  const items = page.map((r) => {
    const after = r.balance_after === null ? null : Number(r.balance_after);
    const qty = Number(r.qty);
    const before = after === null ? null : r.movement_type === "in" ? after - qty : after + qty;
    return {
      id: r.id, createdAt: r.created_at, itemId: r.item_id, itemName: r.item_name, unit: r.unit,
      warehouseId: r.warehouse_id, warehouseName: r.warehouse_name, warehouseKind: r.warehouse_kind,
      movementType: r.movement_type, qty: r.qty, balanceBefore: before === null ? null : Math.round(before * 1000) / 1000, balanceAfter: after === null ? null : Math.round(after * 1000) / 1000,
      referenceType: r.reference_type, referenceId: r.reference_id, notes: r.notes, reversedBy: r.reversed_by,
      reversible: reversalProblem({ movementType: String(r.movement_type), referenceType: (r.reference_type as string | null) ?? null, warehouseId: (r.warehouse_id as number | null) ?? null }, (r.reversed_by as number | null) ?? null) === null,
    };
  });
  return { items, next: all.length > o.limit ? (page[page.length - 1]!.id as number) : null };
}

const queryOf = (req: import("express").Request) => {
  const q = req.query as Record<string, string | undefined>;
  const num = (v?: string) => (v && Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  const date = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  return { warehouseId: num(q.warehouse_id), kind: q.kind, itemId: num(q.item_id), type: q.type, ref: q.ref && /^[a-z_]{1,40}$/.test(q.ref) ? q.ref : undefined, from: date(q.from), to: date(q.to), before: parseBefore(q.before), limit: clampLimit(q.limit) };
};

/** المخازن اللي المستخدم ده يقدر يقرا حركاتها (من غير التجميع): في نطاقه ونوعها متاح لدوره. null = مفيش قيد (التجميع). */
async function readableWarehouses(req: import("express").Request): Promise<{ all: boolean; ids: number[]; legacyNull: boolean }> {
  if (await permits(req, "movements.viewAll")) return { all: true, ids: [], legacyNull: true };
  if (!(PERMISSIONS.movements.view as readonly string[]).includes(req.user!.role)) throw fail(403, "ليس لديك صلاحية للقيام بهذا الإجراء");
  const scope = await warehouseScopeOf(req.user!.role, req.user!.userId);
  const kinds = kindsFor(req.user!.role);
  const whs = kinds.length ? await db.select({ id: warehousesTable.id }).from(warehousesTable).where(inArray(warehousesTable.kind, kinds)) : [];
  return { all: false, ids: whs.map((w) => w.id).filter((id) => inScope(scope, id)), legacyNull: scope === "all" };
}

// GET /api/v1/stock-movements — كل حركات المخزون لكل المخازن: للإدارة العليا ولمن تمنحه لهم (movements.viewAll)
router.get("/stock-movements", requireAuth, requirePermission("movements.viewAll"), async (req, res, next) => {
  try {
    const q = queryOf(req);
    let warehouseIds: number[] | null = null;
    if (q.warehouseId) warehouseIds = [q.warehouseId];
    else if (q.kind === "raw" || q.kind === "wip" || q.kind === "finished") {
      warehouseIds = (await db.select({ id: warehousesTable.id }).from(warehousesTable).where(eq(warehousesTable.kind, q.kind))).map((w) => w.id);
    }
    res.json(await listMovements({ warehouseIds, itemId: q.itemId, type: q.type, ref: q.ref, from: q.from, to: q.to, before: q.before, limit: q.limit }));
  } catch (err) {
    send(res, next, err);
  }
});

// GET /api/v1/warehouses/:id/movements — حركات مخزن واحد (لأمينه ومديره والإدارة)
router.get("/warehouses/:id/movements", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const access = await readableWarehouses(req);
    const [w] = await db.select({ id: warehousesTable.id, name: warehousesTable.name, kind: warehousesTable.kind }).from(warehousesTable).where(eq(warehousesTable.id, id));
    if (!w || (!access.all && !access.ids.includes(w.id))) throw fail(404, "المخزن غير موجود أو مش متاح لدورك");
    const q = queryOf(req);
    const out = await listMovements({ warehouseIds: [w.id], itemId: q.itemId, type: q.type, ref: q.ref, from: q.from, to: q.to, before: q.before, limit: q.limit });
    res.json({ warehouse: { id: w.id, name: w.name, kind: w.kind }, ...out });
  } catch (err) {
    send(res, next, err);
  }
});

// GET /api/v1/inventory/:id/recent-movements — آخر حركات صنف واحد لدرج الصنف في شاشة المخزون.
// بتحترم نطاق الدور (الإدارة: كل المخازن، غيرهم: مخازنهم بس)، فأمين المخزن مابيشوفش حركات مخزن مش بتاعه.
router.get("/inventory/:id/recent-movements", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const access = await readableWarehouses(req);
    const out = await listMovements({ warehouseIds: access.all ? null : access.ids, itemId: id, before: null, limit: 8 });
    res.json(out);
  } catch (err) {
    send(res, next, err);
  }
});

// GET /api/v1/stock-movements/access — إيه اللي المستخدم ده يقدر يعمله في الحركات (الواجهة بتبني الشاشة عليه، والسيرفر هو الحَكَم)
router.get("/stock-movements/access", requireAuth, async (req, res, next) => {
  try {
    const viewAll = await permits(req, "movements.viewAll");
    const canView = viewAll || (PERMISSIONS.movements.view as readonly string[]).includes(req.user!.role);
    const canReverse = canView && (await permits(req, "movements.reverse"));
    res.json({ viewAll, canView, canReverse });
  } catch (err) {
    send(res, next, err);
  }
});

// POST /api/v1/stock-movements
router.post(
  "/stock-movements",
  requireAuth,
  requirePermission("movements.create"),
  async (req, res, next) => {
    try {
      const data = withManualReference(insertStockMovementSchema.parse(req.body));
      assertReferencedMovement(data);
      if (data.referenceType === "production") {
        res.status(403).json({
          error: { message: "حركات الإنتاج لا تُسجّل من المسار العام؛ استخدم مسار التشغيل والتحويلات الرسمية." },
        });
        return;
      }

      // أمين المخزن المعيّن على مخازن: بيتحرك في مخازنه بس، ولازم يحدد المخزن
      const scope = await warehouseScopeOf(req.user!.role, req.user!.userId);
      if (scope !== "all") {
        if (!data.warehouseId) {
          res.status(400).json({ error: { message: "اختار المخزن اللي الحركة فيه" } });
          return;
        }
        if (!inScope(scope, data.warehouseId)) {
          res.status(403).json({ error: { message: "المخزن ده مش من مخازنك" } });
          return;
        }
      }

      // المخزن إجباري لما يبقى فيه أكتر من مخزن نشط من نوع الصنف (مفيش «افتراضي» صامت)
      if (!data.warehouseId) {
        const [item] = await db.select({ category: inventoryItemsTable.category }).from(inventoryItemsTable).where(eq(inventoryItemsTable.id, data.inventoryItemId));
        if (!item) throw fail(404, `الصنف رقم ${data.inventoryItemId} غير موجود في المخزون`);
        const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(warehousesTable).where(and(eq(warehousesTable.kind, kindOfCategory(item.category)), eq(warehousesTable.active, true)))) as [{ n: number }];
        if (warehouseRequired(n, data.warehouseId)) throw fail(400, "اختار المخزن اللي الحركة فيه (فيه أكتر من مخزن لنوع الصنف ده)");
      }

      // U6: الإدخال/الصرف بوحدة بديلة (كيلو/بكرة…) بيتحوّل لوحدة المخزون هنا، والمُدخل الأصلي بيتسجّل في الملاحظة
      let entry = { qty: data.qty, unitPrice: data.unitPrice, note: null as string | null };
      if (data.unit) {
        const ctxs = await loadUnitContexts(db, [data.inventoryItemId]);
        if (!ctxs.has(data.inventoryItemId)) throw fail(404, `الصنف رقم ${data.inventoryItemId} غير موجود في المخزون`);
        const conv = convertEntry(ctxs, data.inventoryItemId, data.unit, data.qty, data.unitPrice);
        if (!conv.ok) throw Object.assign(fail(422, conv.message), { code: conv.code });
        entry = { qty: conv.qty, unitPrice: conv.unitPrice, note: conv.note };
      }

      // U7: سعر الإدخال اليدوي (بعد تحويله لوحدة المخزون) بيغذّي متوسط تكلفة الصنف، فالوصفة بتسعّر منه من غير إعادة كتابة.
      // الإدارة العليا بس (متوسط التكلفة تكلفة الشركة، FIELD_VISIBILITY)؛ غيرهم السعر بيتسجّل على الحركة بس.
      const priceRaw = entry.unitPrice === undefined || entry.unitPrice === null ? "" : String(entry.unitPrice).trim();
      if (priceRaw !== "" && !/^\d+(\.\d{1,4})?$/.test(priceRaw)) throw fail(400, "السعر لازم يكون رقم (لحد 4 أرقام عشرية)");
      const feedsCost = data.movementType === "in" && data.referenceType === "adjustment" && priceRaw !== "" && Number(priceRaw) > 0 && (FIELD_VISIBILITY.inventory_items?.avgCost ?? []).includes(req.user!.role);

      const created = await db.transaction(async (tx) => {
        if (feedsCost) await updateAverageCost(tx, data.inventoryItemId, entry.qty, priceRaw);
        return applyStockMovement(tx, {
          warehouseId: data.warehouseId ?? null,
          inventoryItemId: data.inventoryItemId,
          movementType: data.movementType as "in" | "out",
          qty: entry.qty,
          referenceType: data.referenceType,
          referenceId: data.referenceId,
          unitPrice: entry.unitPrice,
          notes: entry.note ? `${data.notes ? `${data.notes.trim()} — ` : ""}${entry.note}` : data.notes,
        });
      });

      res.status(201).json(created);
    } catch (err) {
      send(res, next, err);
    }
  },
);

// GET /api/v1/stock-movements/:id — بيفحص نطاق مخزن الحركة (مش أي مستخدم يفتح أي حركة برقمها)
router.get("/stock-movements/:id", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const access = await readableWarehouses(req);
    const [movement] = await db.select().from(stockMovementsTable).where(eq(stockMovementsTable.id, id)).limit(1);
    const allowed = movement && (access.all || (movement.warehouseId ? access.ids.includes(movement.warehouseId) : access.legacyNull));
    if (!movement || !allowed) throw fail(404, "حركة المخزون غير موجودة");
    // السعر مخفي هنا زي القايمة؛ الصنف والمخزن بالاسم
    const { unitPrice: _hidden, ...safe } = movement;
    void _hidden;
    res.json(safe);
  } catch (err) {
    send(res, next, err);
  }
});

// POST /api/v1/stock-movements/:id/reverse — عكس حركة يدوية بحركة معاكسة في نفس المخزن (بدل الحذف). السجل ما بيتمسحش.
router.post("/stock-movements/:id/reverse", requireAuth, requirePermission("movements.reverse"), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const reason = (req.body as { reason?: unknown } | undefined)?.reason;
    if (!reasonOk(reason)) throw fail(400, "اكتب سبب العكس (3 حروف على الأقل)");
    const scope = await warehouseScopeOf(req.user!.role, req.user!.userId);
    const created = await db.transaction(async (tx) => {
      const [m] = await tx.select().from(stockMovementsTable).where(eq(stockMovementsTable.id, id)).for("update");
      if (!m) throw fail(404, "حركة المخزون غير موجودة");
      if (m.warehouseId && !inScope(scope, m.warehouseId)) throw fail(403, "المخزن ده مش من مخازنك");
      const [prior] = await tx.select({ id: stockMovementsTable.id }).from(stockMovementsTable).where(and(eq(stockMovementsTable.referenceType, REVERSAL_REF), eq(stockMovementsTable.referenceId, m.id))).limit(1);
      const problem = reversalProblem({ movementType: m.movementType, referenceType: m.referenceType, warehouseId: m.warehouseId }, prior?.id ?? null);
      if (problem) throw fail(409, problem);
      const rev = await applyStockMovement(tx, {
        warehouseId: m.warehouseId,
        inventoryItemId: m.inventoryItemId,
        movementType: oppositeType(m.movementType),
        qty: m.qty,
        referenceType: REVERSAL_REF,
        referenceId: m.id,
        respectReserved: true,
        notes: `عكس الحركة #${m.id}: ${reason.trim()}`,
      } as Parameters<typeof applyStockMovement>[1]);
      await writeAuditEvent({
        executor: tx, actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "movements.reverse", resourceType: "stock_movement", resourceId: m.id,
        beforeData: { movementType: m.movementType, qty: m.qty, warehouseId: m.warehouseId }, afterData: { reversalId: rev.id }, reason: reason.trim(), ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      });
      return rev;
    });
    res.status(201).json(created);
  } catch (err) {
    if (findPostgresError(err)?.code === "23505") {
      res.status(409).json({ error: { message: "الحركة دي اتعكست قبل كده" } });
      return;
    }
    send(res, next, err);
  }
});

// DELETE /api/v1/stock-movements/:id — اتوقف: السجل ما بيتمسحش، التصحيح بالعكس بسبب.
router.delete("/stock-movements/:id", requireAuth, (_req, res) => {
  res.status(410).json({ error: { message: "حذف حركات المخزون اتوقف؛ استخدم «اعكس الحركة» (POST /stock-movements/:id/reverse) بسبب مكتوب" } });
});

export default router;
