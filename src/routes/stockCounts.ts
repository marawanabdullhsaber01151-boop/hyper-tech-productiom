/** @format */
// الجرد الدوري والتسويات (م-د): بدء جرد، حفظ العدّ، تسليم، اعتماد/رفض بحسب قيمة الفرق، إلغاء. المنطق في lib/stockCounts (معاملة لكل خطوة).
import { Router, type NextFunction, type Request, type Response } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { inventoryItemsTable, stockCountLinesTable, stockCountsTable, warehousesTable } from "../db/schema";
import { requireAuth, requireRole } from "../middleware/auth";
import { findPostgresError } from "../middleware/errorHandler";
import { parseIdParam } from "../lib/validate";
import { notifyRole, notifyUser } from "../lib/notifications";
import { loadSettingValues } from "../lib/settingsStore";
import { WAREHOUSE_VIEW_ROLES, inScope, kindsFor } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { COUNT_ACT_ROLES, COUNT_STATUSES, COUNT_VALUE_ROLES, cancelCountAllowed, deciderAllowed, thresholdFrom, type ApprovalLevel } from "../lib/stockCountCore";
import { abcMap, approveCount, cancelCount, createCount, rejectCount, saveCounts, submitCount } from "../lib/stockCounts";
import type { Actor } from "../lib/warehouseTransfers";

const router = Router();
const seesValue = (role: string) => (COUNT_VALUE_ROLES as readonly string[]).includes(role);

const send = (res: Response, next: NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message } });
    return;
  }
  const pg = findPostgresError(e);
  if (pg?.code === "23505") {
    res.status(409).json({ error: { message: "فيه جرد لسه مفتوح على المخزن ده" } });
    return;
  }
  next(e);
};

async function actorOf(req: Request): Promise<Actor> {
  const u = req.user!;
  return { userId: u.userId, username: u.username, role: u.role, scope: await warehouseScopeOf(u.role, u.userId), ip: req.ip, userAgent: req.get("user-agent") ?? undefined };
}
const thresholdNow = async () => thresholdFrom((await loadSettingValues())["stock.adjust_threshold"]);

/** الجرد ظاهر لنوع مخزنه ونطاق الأمين. */
const visible = (role: string, scope: "all" | number[], w: { id: number; kind: string }) => (kindsFor(role) as string[]).includes(w.kind) && inScope(scope, w.id);

const head = () =>
  db.select({
    id: stockCountsTable.id, number: stockCountsTable.number, status: stockCountsTable.status, abcClass: stockCountsTable.abcClass, notes: stockCountsTable.notes,
    totalDiffValue: stockCountsTable.totalDiffValue, approvalLevel: stockCountsTable.approvalLevel, decisionNote: stockCountsTable.decisionNote,
    createdBy: stockCountsTable.createdBy, createdAt: stockCountsTable.createdAt, submittedBy: stockCountsTable.submittedBy, submittedAt: stockCountsTable.submittedAt, decidedAt: stockCountsTable.decidedAt,
    warehouseId: warehousesTable.id, warehouseName: warehousesTable.name, warehouseKind: warehousesTable.kind,
  }).from(stockCountsTable).innerJoin(warehousesTable, eq(warehousesTable.id, stockCountsTable.warehouseId));

// GET /api/v1/stock-counts?status=
router.get("/stock-counts", requireAuth, requireRole(...WAREHOUSE_VIEW_ROLES), async (req, res, next) => {
  try {
    const role = req.user!.role;
    const userId = req.user!.userId;
    const scope = await warehouseScopeOf(role, userId);
    const status = typeof req.query.status === "string" && (COUNT_STATUSES as readonly string[]).includes(req.query.status) ? req.query.status : null;
    const rows = await head().where(status ? eq(stockCountsTable.status, status) : undefined).orderBy(desc(stockCountsTable.id)).limit(300);
    const mine = rows.filter((r) => visible(role, scope, { id: r.warehouseId, kind: r.warehouseKind }));
    const ids = mine.map((r) => r.id);
    const counts = ids.length ? await db.select({ id: stockCountLinesTable.countId, n: sql<number>`count(*)::int` }).from(stockCountLinesTable).where(inArray(stockCountLinesTable.countId, ids)).groupBy(stockCountLinesTable.countId) : [];
    const nOf = new Map(counts.map((c) => [c.id, c.n]));
    const acts = (COUNT_ACT_ROLES as readonly string[]).includes(role);
    res.json({
      canAct: acts,
      canSeeValue: seesValue(role),
      items: mine.map((r) => ({
        ...r,
        totalDiffValue: seesValue(role) ? r.totalDiffValue : null,
        lines: nOf.get(r.id) ?? 0,
        awaitingMe: r.status === "submitted" && deciderAllowed(role, userId, r.submittedBy, (r.approvalLevel ?? "top") as ApprovalLevel),
      })),
    });
  } catch (e) {
    send(res, next, e);
  }
});

// GET /api/v1/stock-counts/abc?warehouseId= — أعداد الأصناف في كل فئة ABC لمخزن (لاختيار الفئة قبل بدء الجرد)
router.get("/stock-counts/abc", requireAuth, requireRole(...COUNT_ACT_ROLES), async (req, res, next) => {
  try {
    const wid = Number(req.query.warehouseId);
    if (!Number.isInteger(wid) || wid <= 0) {
      res.status(400).json({ error: { message: "اختار المخزن" } });
      return;
    }
    const scope = await warehouseScopeOf(req.user!.role, req.user!.userId);
    const [w] = await db.select().from(warehousesTable).where(eq(warehousesTable.id, wid)).limit(1);
    if (!w || !visible(req.user!.role, scope, w)) {
      res.status(404).json({ error: { message: "المخزن غير موجود" } });
      return;
    }
    const classes = await abcMap(db);
    const bal = await db.execute(sql`SELECT item_id FROM stock_balances WHERE warehouse_id = ${wid}`);
    const out = { A: 0, B: 0, C: 0 };
    for (const r of (bal as unknown as { rows: Array<{ item_id: number }> }).rows) out[classes.get(Number(r.item_id)) ?? "C"]++;
    res.json({ warehouseId: wid, A: out.A, B: out.B, C: out.C, total: out.A + out.B + out.C });
  } catch (e) {
    send(res, next, e);
  }
});

// GET /api/v1/stock-counts/:id
router.get("/stock-counts/:id", requireAuth, requireRole(...WAREHOUSE_VIEW_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const role = req.user!.role;
    const userId = req.user!.userId;
    const scope = await warehouseScopeOf(role, userId);
    const [c] = await head().where(eq(stockCountsTable.id, id)).limit(1);
    if (!c || !visible(role, scope, { id: c.warehouseId, kind: c.warehouseKind })) {
      res.status(404).json({ error: { message: "الجرد غير موجود" } });
      return;
    }
    const v = seesValue(role);
    const lines = await db.select({
      id: stockCountLinesTable.id, itemId: stockCountLinesTable.itemId, itemName: inventoryItemsTable.name, unit: inventoryItemsTable.unit, abcClass: stockCountLinesTable.abcClass,
      systemQty: stockCountLinesTable.systemQty, countedQty: stockCountLinesTable.countedQty, unitCost: stockCountLinesTable.unitCost, diffReason: stockCountLinesTable.diffReason,
    }).from(stockCountLinesTable).innerJoin(inventoryItemsTable, eq(inventoryItemsTable.id, stockCountLinesTable.itemId)).where(eq(stockCountLinesTable.countId, id)).orderBy(inventoryItemsTable.name);
    const acts = (COUNT_ACT_ROLES as readonly string[]).includes(role) && inScope(scope, c.warehouseId);
    res.json({
      ...c,
      totalDiffValue: v ? c.totalDiffValue : null,
      canSeeValue: v,
      threshold: v ? await thresholdNow() : null,
      lines: lines.map((l) => ({ ...l, unitCost: v ? l.unitCost : null })),
      canCount: acts && c.status === "open",
      canDecide: c.status === "submitted" && deciderAllowed(role, userId, c.submittedBy, (c.approvalLevel ?? "top") as ApprovalLevel),
      canCancel: acts && cancelCountAllowed(role, userId, c.createdBy, c.status),
    });
  } catch (e) {
    send(res, next, e);
  }
});

const createSchema = z.object({ warehouseId: z.number().int().positive(), abcClass: z.enum(["A", "B", "C"]).optional().nullable(), notes: z.string().trim().max(300).optional().nullable() });

// POST /api/v1/stock-counts — بدء جرد
router.post("/stock-counts", requireAuth, requireRole(...COUNT_ACT_ROLES), async (req, res, next) => {
  try {
    const p = createSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "اختار المخزن (وفئة ABC لو عايز)" } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => createCount(tx, actor, p.data));
    res.status(201).json({ id: r.id, number: r.number, lines: r.lines });
  } catch (e) {
    send(res, next, e);
  }
});

// PATCH /api/v1/stock-counts/:id/lines — حفظ العدّ الجزئي
router.patch("/stock-counts/:id/lines", requireAuth, requireRole(...COUNT_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => saveCounts(tx, actor, id, req.body?.lines));
    res.json({ id: r.id, saved: r.saved });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/stock-counts/:id/submit — تسليم الجرد
router.post("/stock-counts/:id/submit", requireAuth, requireRole(...COUNT_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const threshold = await thresholdNow();
    const r = await db.transaction((tx) => submitCount(tx, actor, id, req.body?.lines, threshold));
    if (r.status === "submitted") {
      const payload = { type: "stock_count", title: `جرد ${r.number} مستني اعتمادك`, body: r.level === "top" ? "فرق الجرد فوق حد مدير المخازن (أو فيه صنف تكلفته غير معروفة)، محتاج اعتماد الإدارة." : "افتح الجرد وراجع الفروق وأسبابها ثم اعتمد أو ارفض.", referenceType: "stock_count", referenceId: r.id };
      if (r.level === "top") await Promise.all([notifyRole("executive_manager", payload), notifyRole("chairman", payload)]);
      else await notifyRole("warehouse_manager", payload);
    }
    res.json({ id: r.id, number: r.number, status: r.status, level: r.level, diffs: r.diffs, totalValue: seesValue(req.user!.role) ? r.totalValue : null });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/stock-counts/:id/approve — اعتماد التسوية (بيطبّق الفروق كحركات)
router.post("/stock-counts/:id/approve", requireAuth, requireRole("chairman", "executive_manager", "warehouse_manager"), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => approveCount(tx, actor, id, typeof req.body?.note === "string" ? req.body.note : null));
    if (r.submittedBy) await notifyUser(r.submittedBy, { type: "stock_count", title: `جرد ${r.number} اتعتمد`, body: `اتطبقت التسوية (${r.applied} صنف).`, referenceType: "stock_count", referenceId: r.id });
    res.json({ id: r.id, number: r.number, applied: r.applied });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/stock-counts/:id/reject — رفض التسوية بسبب (الرصيد زي ما هو)
router.post("/stock-counts/:id/reject", requireAuth, requireRole("chairman", "executive_manager", "warehouse_manager"), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => rejectCount(tx, actor, id, req.body?.reason));
    if (r.submittedBy) await notifyUser(r.submittedBy, { type: "stock_count", title: `جرد ${r.number} اترفض`, body: "التسوية ماتطبقتش والرصيد زي ما هو. افتح الجرد وشوف السبب.", referenceType: "stock_count", referenceId: r.id });
    res.json({ id: r.id, number: r.number });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/stock-counts/:id/cancel — إلغاء جرد لسه ماتقرّرش
router.post("/stock-counts/:id/cancel", requireAuth, requireRole(...COUNT_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => cancelCount(tx, actor, id, req.body?.reason));
    res.json({ id: r.id, number: r.number });
  } catch (e) {
    send(res, next, e);
  }
});

export default router;
