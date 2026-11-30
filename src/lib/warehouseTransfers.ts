/** @format */
// التحويلات بين المخازن (م-ج): الإرسال (خروج من المرسل) → الاستلام بالكمية الفعلية (دخول للمستلم + النقص يرجع للمرسل) أو الرفض/الإلغاء (كله يرجع).
// كل خطوة في معاملة واحدة: مفيش رصيد بيضيع ولا بيتكرر، وكل حركة مربوطة بالتحويل (reference_type = warehouse_transfer*).
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { inventoryItemsTable, warehouseTransferLinesTable, warehouseTransfersTable, warehousesTable } from "../db/schema";
import { writeAuditEvent } from "./governance";
import { postTransferReclass } from "./stockLedger";
import { applyStockMovement } from "./stock";
import { cancelAllowed, planReceipt, reasonProblem, receiverAllowed, routeProblem, transferNumber, TRANSFER_ACT_ROLES, type Line, type SentLine } from "./transferCore";
import { inScope } from "./warehouseAccess";
import { fromMilli, kindAllowed, type WarehouseKind } from "./warehouseCore";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Scope = "all" | number[];
export interface Actor { userId: number; username: string; role: string; scope: Scope; ip?: string; userAgent?: string }

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const isActor = (role: string) => (TRANSFER_ACT_ROLES as readonly string[]).includes(role);
const qtyText = (milli: number) => String(Number(fromMilli(milli)));

async function audit(tx: Tx, a: Actor, actionKey: string, id: number, after: unknown) {
  await writeAuditEvent({ actorUserId: a.userId, actorName: a.username, actionKey, resourceType: "warehouse_transfer", resourceId: id, beforeData: null, afterData: after, ipAddress: a.ip, userAgent: a.userAgent, executor: tx });
}

async function warehouseOf(tx: Tx, id: number) {
  const [w] = await tx.select().from(warehousesTable).where(eq(warehousesTable.id, id)).limit(1);
  if (!w) throw fail("المخزن غير موجود", 404);
  return w;
}

/** يسلّم تحويل: الكمية بتخرج من مخزن المرسل فورًا (من المتاح بس، مش المحجوز) والتحويل بيبقى «مُرسَل» لحد ما المستلم يرد. */
export async function sendTransfer(tx: Tx, a: Actor, input: { fromId: number; toId: number; lines: Line[]; notes?: string | null }) {
  if (!isActor(a.role)) throw fail("مش مسموح لك تعمل تحويل", 403);
  if (input.fromId === input.toId) throw fail("المخزن المرسل والمستلم لازم يكونوا مختلفين", 400);
  const from = await warehouseOf(tx, input.fromId);
  const to = await warehouseOf(tx, input.toId);
  if (!inScope(a.scope, from.id)) throw fail("المخزن ده مش من مخازنك", 403);
  if (!from.active) throw fail(`المخزن "${from.name}" موقوف`, 409);
  if (!to.active) throw fail(`المخزن "${to.name}" موقوف ومينفعش يستقبل`, 409);
  const route = routeProblem(from.kind as WarehouseKind, to.kind as WarehouseKind);
  if (route) throw fail(route, 409);

  const lines = [...input.lines].sort((x, y) => x.itemId - y.itemId); // ترتيب ثابت لقفل الأصناف: يمنع deadlock بين تحويلين
  const items = await tx.select().from(inventoryItemsTable).where(inArray(inventoryItemsTable.id, lines.map((l) => l.itemId)));
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const l of lines) {
    const it = byId.get(l.itemId);
    if (!it) throw fail("صنف في التحويل مش موجود", 404);
    if (!kindAllowed(it.category, to.kind)) throw fail(`الصنف "${it.name}" مينفعش يتخزن في "${to.name}" لأن نوع المخزن مايناسبش الصنف`, 409);
  }

  const [t] = await tx.insert(warehouseTransfersTable).values({ fromWarehouseId: from.id, toWarehouseId: to.id, status: "sent", notes: input.notes?.trim() || null, createdBy: a.userId }).returning();
  const number = transferNumber(t!.id);
  await tx.update(warehouseTransfersTable).set({ number }).where(eq(warehouseTransfersTable.id, t!.id));
  for (const l of lines) {
    await tx.insert(warehouseTransferLinesTable).values({ transferId: t!.id, itemId: l.itemId, qtySent: qtyText(l.qty) });
    await applyStockMovement(tx, {
      inventoryItemId: l.itemId, movementType: "out", qty: qtyText(l.qty), warehouseId: from.id, respectReserved: true,
      referenceType: "warehouse_transfer", referenceId: t!.id, notes: `تحويل ${number} إلى ${to.name}`,
    });
  }
  await audit(tx, a, "warehouse_transfers.sent", t!.id, { number, from: from.name, to: to.name, lines: lines.length });
  return { id: t!.id, number, from, to, lines: lines.length };
}

async function loadOpen(tx: Tx, id: number) {
  const [t] = await tx.select().from(warehouseTransfersTable).where(eq(warehouseTransfersTable.id, id)).for("update");
  if (!t) throw fail("التحويل غير موجود", 404);
  if (t.status !== "sent") throw fail("التحويل اتقفل بالفعل", 409);
  const lines = await tx.select().from(warehouseTransferLinesTable).where(eq(warehouseTransferLinesTable.transferId, id)).orderBy(warehouseTransferLinesTable.itemId);
  return { t, lines };
}

const sentMilli = (v: string) => Math.round(Number(v) * 1000);

/** يرجّع كمية لمخزن المرسل (نقص استلام / رفض / إلغاء). */
async function giveBack(tx: Tx, t: { id: number; number: string | null; fromWarehouseId: number }, itemId: number, milli: number, why: string) {
  if (milli <= 0) return;
  await applyStockMovement(tx, { inventoryItemId: itemId, movementType: "in", qty: qtyText(milli), warehouseId: t.fromWarehouseId, referenceType: "warehouse_transfer_return", referenceId: t.id, notes: `${why} ${t.number ?? ""}`.trim() });
}

/** المستلم يأكّد الاستلام بالكمية الفعلية. النقص (بسبب إجباري) بيرجع للمرسل. */
export async function receiveTransfer(tx: Tx, a: Actor, id: number, inputs: unknown) {
  if (!isActor(a.role)) throw fail("مش مسموح لك تستلم تحويل", 403);
  const { t, lines } = await loadOpen(tx, id);
  if (!inScope(a.scope, t.toWarehouseId)) throw fail("المخزن المستلم مش من مخازنك", 403);
  if (!receiverAllowed(a.role, a.userId, t.createdBy)) throw fail("اللي سلّم التحويل مايقدرش يستلمه بنفسه. لازم أمين تاني يأكّد الاستلام", 403);
  const sent: SentLine[] = lines.map((l) => ({ id: l.id, itemId: l.itemId, sent: sentMilli(l.qtySent) }));
  const plan = planReceipt(sent, inputs);
  if (!plan.ok) throw fail(plan.message, 400);
  const to = await warehouseOf(tx, t.toWarehouseId);
  for (const it of plan.items) {
    await tx.update(warehouseTransferLinesTable).set({ qtyReceived: qtyText(it.received), diffReason: it.reason }).where(eq(warehouseTransferLinesTable.id, it.lineId));
    if (it.received > 0) {
      await applyStockMovement(tx, { inventoryItemId: it.itemId, movementType: "in", qty: qtyText(it.received), warehouseId: t.toWarehouseId, referenceType: "warehouse_transfer", referenceId: t.id, notes: `استلام تحويل ${t.number} في ${to.name}` });
    }
    await giveBack(tx, t, it.itemId, it.shortage, "نقص استلام رجع للمرسل: تحويل");
  }
  await tx.update(warehouseTransfersTable).set({ status: "received", hasDiff: plan.hasDiff, closedBy: a.userId, closedAt: new Date() }).where(eq(warehouseTransfersTable.id, id));
  // الدفتر: انتقال بين نوعين = إعادة تصنيف بمتوسط التكلفة بالكمية المستلمة فعلًا (نفس المعاملة، فمفيش حركة من غير قيد).
  const from = await warehouseOf(tx, t.fromWarehouseId);
  const gl = await postTransferReclass(tx, { transferId: id, number: t.number, fromKind: from.kind, toKind: to.kind, lines: plan.items.map((it) => ({ itemId: it.itemId, qty: qtyText(it.received) })) }, { userId: a.userId, username: a.username });
  await audit(tx, a, "warehouse_transfers.received", id, { number: t.number, hasDiff: plan.hasDiff, lines: lines.length, ledger: { posted: gl.posted, cents: String(gl.cents), unvalued: gl.unvalued } });
  return { id, number: t.number, hasDiff: plan.hasDiff, fromWarehouseId: t.fromWarehouseId, createdBy: t.createdBy };
}

async function closeAll(tx: Tx, a: Actor, id: number, status: "rejected" | "cancelled", reason: string, t: typeof warehouseTransfersTable.$inferSelect, lines: Array<typeof warehouseTransferLinesTable.$inferSelect>) {
  for (const l of lines) {
    await giveBack(tx, t, l.itemId, sentMilli(l.qtySent), status === "rejected" ? "تحويل مرفوض رجع للمرسل:" : "تحويل ملغي رجع للمرسل:");
    await tx.update(warehouseTransferLinesTable).set({ qtyReceived: "0", diffReason: reason }).where(eq(warehouseTransferLinesTable.id, l.id));
  }
  await tx.update(warehouseTransfersTable).set({ status, closeNote: reason, hasDiff: true, closedBy: a.userId, closedAt: new Date() }).where(and(eq(warehouseTransfersTable.id, id), eq(warehouseTransfersTable.status, "sent")));
  await audit(tx, a, `warehouse_transfers.${status}`, id, { number: t.number, reason });
}

/** المستلم يرفض التحويل كله (سبب إجباري): الكمية كلها ترجع لمخزن المرسل. */
export async function rejectTransfer(tx: Tx, a: Actor, id: number, reason: unknown) {
  if (!isActor(a.role)) throw fail("مش مسموح لك ترفض تحويل", 403);
  const bad = reasonProblem(reason);
  if (bad) throw fail(bad, 400);
  const { t, lines } = await loadOpen(tx, id);
  if (!inScope(a.scope, t.toWarehouseId)) throw fail("المخزن المستلم مش من مخازنك", 403);
  if (!receiverAllowed(a.role, a.userId, t.createdBy)) throw fail("اللي سلّم التحويل يلغيه مش يرفضه", 403);
  await closeAll(tx, a, id, "rejected", String(reason).trim(), t, lines);
  return { id, number: t.number, createdBy: t.createdBy };
}

/** المرسل (أو الإدارة/مدير المخازن) يلغي تحويل لسه مُرسَل: الكمية ترجع لمخزنه. */
export async function cancelTransfer(tx: Tx, a: Actor, id: number, reason: unknown) {
  if (!isActor(a.role)) throw fail("مش مسموح لك تلغي تحويل", 403);
  const bad = reasonProblem(reason);
  if (bad) throw fail(bad, 400);
  const { t, lines } = await loadOpen(tx, id);
  if (!cancelAllowed(a.role, a.userId, t.createdBy, t.status as "sent")) throw fail("الإلغاء للي سلّم التحويل أو الإدارة", 403);
  await closeAll(tx, a, id, "cancelled", String(reason).trim(), t, lines);
  return { id, number: t.number, toWarehouseId: t.toWarehouseId };
}

/** تحويلات مفتوحة على مخزن (مُرسَل منه أو إليه): بتمنع إيقافه. */
export async function openTransfersCount(tx: Pick<typeof db, "execute">, warehouseId: number): Promise<number> {
  const r = await tx.execute(sql`SELECT count(*)::int AS n FROM warehouse_transfers WHERE status = 'sent' AND (from_warehouse_id = ${warehouseId} OR to_warehouse_id = ${warehouseId})`);
  return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0);
}
