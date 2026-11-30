/** @format */
// الجرد الدوري والتسويات (م-د): بدء جرد (لقطة + تصنيف ABC) ← حفظ العدّ ← تسليم بسبب لكل فرق ← اعتماد/رفض حسب قيمة الفرق.
// كل خطوة في معاملة واحدة بقفل FOR UPDATE على الجرد. الاعتماد بيطبّق «فرق» (المعدود − اللقطة) كحركة دخول/خروج مربوطة بالجرد.
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { inventoryItemsTable, stockBalancesTable, stockCountLinesTable, stockCountsTable, warehousesTable } from "../db/schema";
import { writeAuditEvent } from "./governance";
import { applyStockMovement } from "./stock";
import { postCountAdjustment } from "./stockLedger";
import { ABC_CLASSES, ABC_WINDOW_DAYS, abcClassify, approvalLevel, cancelCountAllowed, COUNT_ACT_ROLES, countNumber, deciderAllowed, deltaText, MAX_COUNT_LINES, planCount, type AbcClass, type ApprovalLevel, type CountLineState } from "./stockCountCore";
import { reasonProblem } from "./transferCore";
import { inScope } from "./warehouseAccess";
import { toMilli } from "./warehouseCore";
import type { Actor } from "./warehouseTransfers";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const isActor = (role: string) => (COUNT_ACT_ROLES as readonly string[]).includes(role);
const costOf = (i: { avgCost: string; unitPrice: string }): number => {
  const c = Number(i.avgCost);
  if (c > 0) return c;
  const p = Number(i.unitPrice);
  return p > 0 ? p : 0;
};

async function audit(tx: Tx, a: Actor, actionKey: string, id: number, after: unknown) {
  await writeAuditEvent({ actorUserId: a.userId, actorName: a.username, actionKey, resourceType: "stock_count", resourceId: id, beforeData: null, afterData: after, ipAddress: a.ip, userAgent: a.userAgent, executor: tx });
}

/** تصنيف ABC لكل أصناف النظام بقيمة الاستهلاك (خروج × تكلفة) آخر 90 يوم. التحويلات وتسويات الجرد مش استهلاك. */
export async function abcMap(ex: Pick<typeof db, "execute">): Promise<Map<number, AbcClass>> {
  const res = await ex.execute(sql`
    SELECT i.id AS id, COALESCE(SUM(m.qty::numeric), 0)::float8 * (CASE WHEN i.avg_cost > 0 THEN i.avg_cost::float8 ELSE i.unit_price::float8 END) AS value
    FROM inventory_items i
    LEFT JOIN stock_movements m ON m.inventory_item_id = i.id AND m.movement_type = 'out'
      AND m.created_at >= now() - make_interval(days => ${ABC_WINDOW_DAYS})
      AND COALESCE(m.reference_type, '') NOT LIKE 'warehouse_transfer%' AND COALESCE(m.reference_type, '') <> 'stock_count'
    GROUP BY i.id, i.avg_cost, i.unit_price`);
  const rows = (res as unknown as { rows: Array<{ id: number; value: number }> }).rows;
  return abcClassify(rows.map((r) => ({ itemId: Number(r.id), value: Number(r.value) })));
}

async function loadCount(tx: Tx, id: number) {
  const [c] = await tx.select().from(stockCountsTable).where(eq(stockCountsTable.id, id)).for("update");
  if (!c) throw fail("الجرد غير موجود", 404);
  return c;
}
const linesOf = (tx: Tx, id: number) => tx.select().from(stockCountLinesTable).where(eq(stockCountLinesTable.countId, id)).orderBy(stockCountLinesTable.itemId);

/** يبدأ جرد لمخزن: لقطة لأرصدته (كلها أو فئة ABC واحدة). */
export async function createCount(tx: Tx, a: Actor, input: { warehouseId: number; abcClass?: string | null; notes?: string | null }) {
  if (!isActor(a.role)) throw fail("مش مسموح لك تبدأ جرد", 403);
  const abc = input.abcClass ? input.abcClass.toUpperCase() : null;
  if (abc && !(ABC_CLASSES as readonly string[]).includes(abc)) throw fail("فئة ABC غير صحيحة", 400);
  const [w] = await tx.select().from(warehousesTable).where(eq(warehousesTable.id, input.warehouseId)).limit(1);
  if (!w) throw fail("المخزن غير موجود", 404);
  if (!inScope(a.scope, w.id)) throw fail("المخزن ده مش من مخازنك", 403);
  if (!w.active) throw fail(`المخزن "${w.name}" موقوف`, 409);
  const [open] = await tx.select({ id: stockCountsTable.id, number: stockCountsTable.number }).from(stockCountsTable)
    .where(and(eq(stockCountsTable.warehouseId, w.id), sql`${stockCountsTable.status} IN ('open', 'submitted')`)).limit(1);
  if (open) throw fail(`فيه جرد لسه مفتوح على المخزن ده (${open.number ?? open.id}). اقفله الأول (اعتماد أو رفض أو إلغاء)`, 409);

  const classes = await abcMap(tx);
  const bal = await tx.select({ itemId: stockBalancesTable.itemId, qty: stockBalancesTable.qty, avgCost: inventoryItemsTable.avgCost, unitPrice: inventoryItemsTable.unitPrice })
    .from(stockBalancesTable).innerJoin(inventoryItemsTable, eq(inventoryItemsTable.id, stockBalancesTable.itemId))
    .where(eq(stockBalancesTable.warehouseId, w.id)).orderBy(stockBalancesTable.itemId);
  const picked = bal.filter((b) => !abc || (classes.get(b.itemId) ?? "C") === abc);
  if (!picked.length) throw fail(abc ? `مفيش أصناف من فئة ${abc} في المخزن ده` : "المخزن ده مفيهوش أصناف تتجرد", 409);
  if (picked.length > MAX_COUNT_LINES) throw fail(`عدد الأصناف ${picked.length} أكبر من ${MAX_COUNT_LINES}. اختار فئة ABC عشان الجرد يبقى أصغر`, 409);

  const [c] = await tx.insert(stockCountsTable).values({ warehouseId: w.id, abcClass: abc, status: "open", notes: input.notes?.trim() || null, createdBy: a.userId }).returning();
  const number = countNumber(c!.id);
  await tx.update(stockCountsTable).set({ number }).where(eq(stockCountsTable.id, c!.id));
  for (const b of picked) {
    await tx.insert(stockCountLinesTable).values({ countId: c!.id, itemId: b.itemId, abcClass: classes.get(b.itemId) ?? "C", systemQty: b.qty });
  }
  await audit(tx, a, "stock_counts.created", c!.id, { number, warehouse: w.name, abc, lines: picked.length });
  return { id: c!.id, number, warehouse: w, lines: picked.length };
}

function guardOpen(a: Actor, c: typeof stockCountsTable.$inferSelect) {
  if (!isActor(a.role)) throw fail("مش مسموح لك تعدّ في الجرد", 403);
  if (!inScope(a.scope, c.warehouseId)) throw fail("المخزن ده مش من مخازنك", 403);
  if (c.status !== "open") throw fail("الجرد اتسلّم أو اتقفل، مينفعش يتعدّل", 409);
}

/** يحفظ العدّ الجزئي (من غير تسليم): الكمية المعدودة والسبب، السطور الفاضية بتفضل فاضية. */
export async function saveCounts(tx: Tx, a: Actor, id: number, raw: unknown) {
  const c = await loadCount(tx, id);
  guardOpen(a, c);
  const lines = await linesOf(tx, id);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const list = Array.isArray(raw) ? (raw as Array<{ lineId?: unknown; countedQty?: unknown; diffReason?: unknown }>) : [];
  if (!list.length) throw fail("مفيش عدّ يتحفظ", 400);
  let saved = 0;
  for (const r of list) {
    const l = byId.get(Number(r?.lineId));
    if (!l) throw fail("في سطر مش تبع الجرد ده", 400);
    const blank = r.countedQty === null || r.countedQty === undefined || (typeof r.countedQty === "string" && r.countedQty.trim() === "");
    let counted: string | null = null;
    if (!blank) {
      const q = Number(r.countedQty);
      if (!Number.isFinite(q) || q < 0 || q > 1_000_000_000 || Math.abs(q * 1000 - Math.round(q * 1000)) > 1e-6) throw fail("كمية معدودة غير صحيحة (صفر أو أكتر، 3 أرقام عشرية بالكتير)", 400);
      counted = q.toFixed(3);
    }
    const reason = typeof r.diffReason === "string" ? r.diffReason.trim().slice(0, 300) : "";
    await tx.update(stockCountLinesTable).set({ countedQty: counted, diffReason: reason || null }).where(eq(stockCountLinesTable.id, l.id));
    saved++;
  }
  return { id, number: c.number, saved };
}

/** يسلّم الجرد: كل السطور معدودة، سبب لكل فرق، وبيتحسب مستوى الاعتماد من قيمة الفرق (أو بيتقفل مباشرة لو مفيش فرق). */
export async function submitCount(tx: Tx, a: Actor, id: number, raw: unknown, threshold: number) {
  const c = await loadCount(tx, id);
  guardOpen(a, c);
  const lines = await linesOf(tx, id);
  const items = await tx.select({ id: inventoryItemsTable.id, name: inventoryItemsTable.name, avgCost: inventoryItemsTable.avgCost, unitPrice: inventoryItemsTable.unitPrice }).from(inventoryItemsTable);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const states: CountLineState[] = lines.map((l) => ({ id: l.id, itemId: l.itemId, systemQty: toMilli(l.systemQty), unitCost: costOf(itemById.get(l.itemId) ?? { avgCost: "0", unitPrice: "0" }) }));
  const plan = planCount(states, raw);
  if (!plan.ok) throw fail(plan.message, 400);
  for (const it of plan.items) {
    await tx.update(stockCountLinesTable).set({ countedQty: (it.counted / 1000).toFixed(3), unitCost: it.unitCost.toFixed(4), diffReason: it.reason }).where(eq(stockCountLinesTable.id, it.lineId));
  }
  const hasDiff = plan.items.some((i) => i.delta !== 0);
  const level: ApprovalLevel = approvalLevel(plan.totalValue, plan.unknownCost, hasDiff, threshold);
  const now = new Date();
  if (level === "none") {
    // مفيش فرق: الجرد بيتقفل معتمد من غير حركات (الرصيد مطابق).
    await tx.update(stockCountsTable).set({ status: "submitted", submittedBy: a.userId, submittedAt: now, totalDiffValue: "0", approvalLevel: "none" }).where(eq(stockCountsTable.id, id));
    await tx.update(stockCountsTable).set({ status: "approved", decidedBy: a.userId, decidedAt: now, decisionNote: "مطابق للنظام من غير فروق" }).where(eq(stockCountsTable.id, id));
    await audit(tx, a, "stock_counts.approved", id, { number: c.number, level, diffs: 0, auto: true });
    return { id, number: c.number, warehouseId: c.warehouseId, level, status: "approved" as const, totalValue: 0, diffs: 0 };
  }
  await tx.update(stockCountsTable).set({ status: "submitted", submittedBy: a.userId, submittedAt: now, totalDiffValue: plan.totalValue.toFixed(2), approvalLevel: level }).where(eq(stockCountsTable.id, id));
  const diffs = plan.items.filter((i) => i.delta !== 0).length;
  await audit(tx, a, "stock_counts.submitted", id, { number: c.number, level, diffs, totalValue: plan.totalValue });
  return { id, number: c.number, warehouseId: c.warehouseId, level, status: "submitted" as const, totalValue: plan.totalValue, diffs };
}

/** يعتمد التسوية: كل فرق بيتطبق حركة دخول (زيادة) أو خروج (نقص) في مخزن الجرد، مربوطة بالجرد، وكله في معاملة واحدة. */
export async function approveCount(tx: Tx, a: Actor, id: number, note?: string | null) {
  const c = await loadCount(tx, id);
  if (c.status !== "submitted") throw fail("الجرد مش مستني اعتماد", 409);
  if (!isActor(a.role) && a.role !== "chairman") throw fail("مش مسموح لك تعتمد الجرد", 403);
  const level = (c.approvalLevel ?? "top") as ApprovalLevel;
  if (!deciderAllowed(a.role, a.userId, c.submittedBy, level)) {
    throw fail(level === "top" ? "فرق الجرد ده فوق حد اعتماد مدير المخازن. محتاج اعتماد المدير التنفيذي أو رئيس المجلس" : "اللي سلّم الجرد مايقدرش يعتمده بنفسه، ولا يعتمده غير مدير المخازن والإدارة", 403);
  }
  const lines = await linesOf(tx, id);
  const [w] = await tx.select().from(warehousesTable).where(eq(warehousesTable.id, c.warehouseId)).limit(1);
  let applied = 0;
  for (const l of lines) {
    if (l.countedQty === null) throw fail("جرد فيه سطر مش معدود", 409);
    const delta = toMilli(l.countedQty) - toMilli(l.systemQty);
    if (delta === 0) continue;
    try {
      await applyStockMovement(tx, {
        inventoryItemId: l.itemId, movementType: delta > 0 ? "in" : "out", qty: deltaText(delta), warehouseId: c.warehouseId,
        referenceType: "stock_count", referenceId: id, notes: `تسوية جرد ${c.number} في ${w?.name ?? ""}: ${l.diffReason ?? ""}`.trim(),
      });
    } catch (e) {
      if (e instanceof Error && "status" in e && (e as Error & { status: number }).status === 400) {
        throw fail(`رصيد النظام اتغيّر بعد الجرد ومبقاش يكفي النقص ده: ${e.message}. ارفض الجرد وابدأ جرد جديد`, 409);
      }
      throw e;
    }
    applied++;
  }
  await tx.update(stockCountsTable).set({ status: "approved", decidedBy: a.userId, decidedAt: new Date(), decisionNote: note?.trim() || null }).where(eq(stockCountsTable.id, id));
  // الدفتر: صافي الفرق بقيمة لقطة التكلفة المعتمدة، على حساب مخزون نوع المخزن مقابل «فروق جرد المخزون» (نفس المعاملة).
  const gl = await postCountAdjustment(tx, { countId: id, number: c.number, kind: w?.kind ?? "raw", lines: lines.map((l) => ({ systemQty: String(l.systemQty), countedQty: l.countedQty === null ? null : String(l.countedQty), unitCost: l.unitCost === null ? null : String(l.unitCost) })) }, { userId: a.userId, username: a.username });
  await audit(tx, a, "stock_counts.approved", id, { number: c.number, level, applied, totalValue: c.totalDiffValue, ledger: { posted: gl.posted, netCents: String(gl.netCents) } });
  return { id, number: c.number, submittedBy: c.submittedBy, applied };
}

/** يرفض التسوية بسبب: مفيش حركات، والرصيد زي ما هو. */
export async function rejectCount(tx: Tx, a: Actor, id: number, reason: unknown) {
  const problem = reasonProblem(reason);
  if (problem) throw fail(problem, 400);
  const c = await loadCount(tx, id);
  if (c.status !== "submitted") throw fail("الجرد مش مستني اعتماد", 409);
  const level = (c.approvalLevel ?? "top") as ApprovalLevel;
  if (!deciderAllowed(a.role, a.userId, c.submittedBy, level)) throw fail("مش مسموح لك ترفض الجرد ده", 403);
  await tx.update(stockCountsTable).set({ status: "rejected", decidedBy: a.userId, decidedAt: new Date(), decisionNote: String(reason).trim() }).where(eq(stockCountsTable.id, id));
  await audit(tx, a, "stock_counts.rejected", id, { number: c.number, reason: String(reason).trim() });
  return { id, number: c.number, submittedBy: c.submittedBy };
}

export async function cancelCount(tx: Tx, a: Actor, id: number, reason: unknown) {
  const problem = reasonProblem(reason);
  if (problem) throw fail(problem, 400);
  const c = await loadCount(tx, id);
  if (!isActor(a.role)) throw fail("مش مسموح لك تلغي الجرد", 403);
  if (!cancelCountAllowed(a.role, a.userId, c.createdBy, c.status)) throw fail("الجرد اتقفل أو مش من حقك تلغيه", c.status === "open" || c.status === "submitted" ? 403 : 409);
  if (!inScope(a.scope, c.warehouseId)) throw fail("المخزن ده مش من مخازنك", 403);
  await tx.update(stockCountsTable).set({ status: "cancelled", decidedBy: a.userId, decidedAt: new Date(), decisionNote: String(reason).trim() }).where(eq(stockCountsTable.id, id));
  await audit(tx, a, "stock_counts.cancelled", id, { number: c.number, reason: String(reason).trim() });
  return { id, number: c.number, warehouseId: c.warehouseId };
}
