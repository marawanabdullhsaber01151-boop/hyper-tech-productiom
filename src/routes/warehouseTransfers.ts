/** @format */
// التحويلات بين المخازن (م-ج): إرسال، استلام بالكمية الفعلية، رفض، إلغاء. المنطق في lib/warehouseTransfers (معاملة واحدة لكل خطوة).
import { Router, type NextFunction, type Request, type Response } from "express";
import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { inventoryItemsTable, systemUsersTable, warehouseKeepersTable, warehouseTransferLinesTable, warehouseTransfersTable, warehousesTable } from "../db/schema";
import { requireAuth, requireRole } from "../middleware/auth";
import { findPostgresError } from "../middleware/errorHandler";
import { parseIdParam } from "../lib/validate";
import { notifyRole, notifyUser } from "../lib/notifications";
import { WAREHOUSE_VIEW_ROLES, inScope, kindsFor } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { cancelAllowed, normalizeLines, receiverAllowed, TRANSFER_ACT_ROLES, TRANSFER_STATUSES, type TransferStatus } from "../lib/transferCore";
import { cancelTransfer, receiveTransfer, rejectTransfer, sendTransfer, type Actor } from "../lib/warehouseTransfers";

const router = Router();
const fromW = alias(warehousesTable, "from_w");
const toW = alias(warehousesTable, "to_w");
const creator = alias(systemUsersTable, "creator");

const send = (res: Response, next: NextFunction, e: unknown) => {
  if (e instanceof Error && "status" in e) {
    res.status((e as Error & { status: number }).status).json({ error: { message: e.message } });
    return;
  }
  const pg = findPostgresError(e);
  if (pg?.code === "23505") {
    res.status(409).json({ error: { message: "التحويل ده اتسجّل قبل كده" } });
    return;
  }
  next(e);
};

async function actorOf(req: Request): Promise<Actor> {
  const u = req.user!;
  return { userId: u.userId, username: u.username, role: u.role, scope: await warehouseScopeOf(u.role, u.userId), ip: req.ip, userAgent: req.get("user-agent") ?? undefined };
}

/** التحويل ظاهر للدور لو نوع أي طرف من أنواعه، ولو أمين مقيّد فأحد الطرفين من مخازنه. */
const visible = (role: string, scope: "all" | number[], f: { id: number; kind: string }, t: { id: number; kind: string }) => {
  const kinds = kindsFor(role) as string[];
  return (kinds.includes(f.kind) || kinds.includes(t.kind)) && (inScope(scope, f.id) || inScope(scope, t.id));
};

/** مين يتنبّه عند الاستلام: أمناء المخزن المستلم، ولو مفيش فمدير المخازن. */
async function notifyReceivers(toWarehouseId: number, payload: { type: string; title: string; body: string; referenceType: string; referenceId: number }) {
  const keepers = await db.select({ userId: warehouseKeepersTable.userId }).from(warehouseKeepersTable).where(eq(warehouseKeepersTable.warehouseId, toWarehouseId));
  if (keepers.length) await Promise.all(keepers.map((k) => notifyUser(k.userId, payload)));
  else await notifyRole("warehouse_manager", payload);
}

const selectRow = {
  id: warehouseTransfersTable.id,
  number: warehouseTransfersTable.number,
  status: warehouseTransfersTable.status,
  hasDiff: warehouseTransfersTable.hasDiff,
  notes: warehouseTransfersTable.notes,
  closeNote: warehouseTransfersTable.closeNote,
  createdAt: warehouseTransfersTable.createdAt,
  closedAt: warehouseTransfersTable.closedAt,
  createdBy: warehouseTransfersTable.createdBy,
  createdByName: creator.fullName,
  fromId: fromW.id, fromName: fromW.name, fromKind: fromW.kind,
  toId: toW.id, toName: toW.name, toKind: toW.kind,
};

const base = () =>
  db.select(selectRow).from(warehouseTransfersTable)
    .innerJoin(fromW, eq(fromW.id, warehouseTransfersTable.fromWarehouseId))
    .innerJoin(toW, eq(toW.id, warehouseTransfersTable.toWarehouseId))
    .leftJoin(creator, eq(creator.id, warehouseTransfersTable.createdBy));

// GET /api/v1/warehouse-transfers?status=&warehouseId=&mine=1
router.get("/warehouse-transfers", requireAuth, requireRole(...WAREHOUSE_VIEW_ROLES), async (req, res, next) => {
  try {
    const role = req.user!.role;
    const scope = await warehouseScopeOf(role, req.user!.userId);
    const status = typeof req.query.status === "string" && (TRANSFER_STATUSES as readonly string[]).includes(req.query.status) ? req.query.status : null;
    const wh = Number(req.query.warehouseId);
    const conds = [
      status ? eq(warehouseTransfersTable.status, status) : undefined,
      Number.isInteger(wh) && wh > 0 ? or(eq(warehouseTransfersTable.fromWarehouseId, wh), eq(warehouseTransfersTable.toWarehouseId, wh)) : undefined,
    ].filter((c) => c !== undefined);
    const rows = await base().where(conds.length ? and(...conds) : undefined).orderBy(desc(warehouseTransfersTable.id)).limit(300);
    const mine = rows.filter((r) => visible(role, scope, { id: r.fromId, kind: r.fromKind }, { id: r.toId, kind: r.toKind }));
    const ids = mine.map((r) => r.id);
    const counts = ids.length
      ? await db.select({ id: warehouseTransferLinesTable.transferId, n: sql<number>`count(*)::int` }).from(warehouseTransferLinesTable).where(inArray(warehouseTransferLinesTable.transferId, ids)).groupBy(warehouseTransferLinesTable.transferId)
      : [];
    const nOf = new Map(counts.map((c) => [c.id, c.n]));
    const acts = (TRANSFER_ACT_ROLES as readonly string[]).includes(role);
    res.json({
      canAct: acts,
      items: mine.map((r) => ({
        ...r,
        lines: nOf.get(r.id) ?? 0,
        // المستنية استلامي: مُرسَل + مخزني المستلم في نطاقي + مش أنا اللي سلّمت (إلا الإدارة العليا)
        awaitingMe: acts && r.status === "sent" && inScope(scope, r.toId) && receiverAllowed(role, req.user!.userId, r.createdBy),
      })),
    });
  } catch (e) {
    send(res, next, e);
  }
});

// GET /api/v1/warehouse-transfers/:id
router.get("/warehouse-transfers/:id", requireAuth, requireRole(...WAREHOUSE_VIEW_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const role = req.user!.role;
    const userId = req.user!.userId;
    const scope = await warehouseScopeOf(role, userId);
    const [t] = await base().where(eq(warehouseTransfersTable.id, id)).limit(1);
    if (!t || !visible(role, scope, { id: t.fromId, kind: t.fromKind }, { id: t.toId, kind: t.toKind })) {
      res.status(404).json({ error: { message: "التحويل غير موجود" } });
      return;
    }
    const lines = await db.select({
      id: warehouseTransferLinesTable.id, itemId: warehouseTransferLinesTable.itemId, itemName: inventoryItemsTable.name, unit: inventoryItemsTable.unit,
      qtySent: warehouseTransferLinesTable.qtySent, qtyReceived: warehouseTransferLinesTable.qtyReceived, diffReason: warehouseTransferLinesTable.diffReason,
    }).from(warehouseTransferLinesTable).innerJoin(inventoryItemsTable, eq(inventoryItemsTable.id, warehouseTransferLinesTable.itemId))
      .where(eq(warehouseTransferLinesTable.transferId, id)).orderBy(warehouseTransferLinesTable.id);
    const acts = (TRANSFER_ACT_ROLES as readonly string[]).includes(role);
    res.json({
      ...t,
      lines,
      canReceive: acts && t.status === "sent" && inScope(scope, t.toId) && receiverAllowed(role, userId, t.createdBy),
      canCancel: acts && cancelAllowed(role, userId, t.createdBy, t.status as TransferStatus),
    });
  } catch (e) {
    send(res, next, e);
  }
});

const sendSchema = z.object({
  fromWarehouseId: z.number().int().positive(),
  toWarehouseId: z.number().int().positive(),
  lines: z.array(z.object({ itemId: z.number().int().positive(), qty: z.union([z.number(), z.string()]) })).min(1).max(60),
  notes: z.string().trim().max(300).optional().nullable(),
});

// POST /api/v1/warehouse-transfers — تسليم تحويل (الخروج من المرسل)
router.post("/warehouse-transfers", requireAuth, requireRole(...TRANSFER_ACT_ROLES), async (req, res, next) => {
  try {
    const p = sendSchema.safeParse(req.body);
    if (!p.success) {
      res.status(400).json({ error: { message: "بيانات التحويل ناقصة أو غلط" } });
      return;
    }
    const lines = normalizeLines(p.data.lines);
    if (!lines.ok) {
      res.status(400).json({ error: { message: lines.message } });
      return;
    }
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => sendTransfer(tx, actor, { fromId: p.data.fromWarehouseId, toId: p.data.toWarehouseId, lines: lines.lines, notes: p.data.notes }));
    await notifyReceivers(r.to.id, { type: "warehouse_transfer", title: `تحويل ${r.number} مستني استلامك`, body: `من ${r.from.name} إلى ${r.to.name} (${r.lines} صنف). افتح التحويل وأكّد الاستلام بالكمية الفعلية.`, referenceType: "warehouse_transfer", referenceId: r.id });
    res.status(201).json({ id: r.id, number: r.number });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/warehouse-transfers/:id/receive — تأكيد الاستلام بالكمية الفعلية
router.post("/warehouse-transfers/:id/receive", requireAuth, requireRole(...TRANSFER_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => receiveTransfer(tx, actor, id, req.body?.lines));
    if (r.hasDiff) {
      const payload = { type: "warehouse_transfer", title: `تحويل ${r.number} اتستلم بنقص`, body: "النقص رجع لمخزنك. راجع أسباب النقص في التحويل.", referenceType: "warehouse_transfer", referenceId: r.id };
      if (r.createdBy) await notifyUser(r.createdBy, payload);
      await notifyRole("warehouse_manager", payload);
    }
    res.json({ id: r.id, number: r.number, hasDiff: r.hasDiff });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/warehouse-transfers/:id/reject — المستلم يرفض (الكل يرجع للمرسل)
router.post("/warehouse-transfers/:id/reject", requireAuth, requireRole(...TRANSFER_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => rejectTransfer(tx, actor, id, req.body?.reason));
    if (r.createdBy) await notifyUser(r.createdBy, { type: "warehouse_transfer", title: `تحويل ${r.number} اترفض`, body: "الكمية رجعت لمخزنك. افتح التحويل وشوف السبب.", referenceType: "warehouse_transfer", referenceId: r.id });
    res.json({ id: r.id, number: r.number });
  } catch (e) {
    send(res, next, e);
  }
});

// POST /api/v1/warehouse-transfers/:id/cancel — المرسل يلغي قبل الاستلام (الكل يرجع له)
router.post("/warehouse-transfers/:id/cancel", requireAuth, requireRole(...TRANSFER_ACT_ROLES), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const actor = await actorOf(req);
    const r = await db.transaction((tx) => cancelTransfer(tx, actor, id, req.body?.reason));
    await notifyReceivers(r.toWarehouseId, { type: "warehouse_transfer", title: `تحويل ${r.number} اتلغى`, body: "المرسل لغى التحويل قبل الاستلام. مفيش حاجة مطلوبة منك.", referenceType: "warehouse_transfer", referenceId: r.id });
    res.json({ id: r.id, number: r.number });
  } catch (e) {
    send(res, next, e);
  }
});

export default router;
