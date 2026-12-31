/** @format */
// T4-D (ADR 0089): إقفال وردية الإنتاج. شرطه: مفيش كروت شغّالة في الوردية، وكل كمية «سليمة» ناتجة اتسلّمت لمخزن.
import { Router } from "express";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { closeShiftSchema, factoryWorkersTable, productionDowntimesTable, productionCartonsTable, productionJobCardsTable, productionOutputHandoversTable, productionShiftClosuresTable } from "../db/schema";
import { requireAuth, requirePermission } from "../middleware/auth";
import { writeAuditEvent } from "../lib/governance";
import { nextPhase0Number } from "../lib/phase0";
import { todayCairo } from "../lib/operationsCapacityCore";
import { closureGate, closureTotals, parseMilli, type ClosureCard } from "../lib/shiftClosureCore";

const router = Router();
const MANAGE = "shiftClosure.manage";
const fail = (status: number, message: string, code?: string, extra?: object) => Object.assign(new Error(message), { status, ...(code ? { code } : {}), ...(extra ?? {}) });
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** كروت الوردية: المنتهية غير المقفولة (لحد تاريخ الإقفال بتوقيت القاهرة) + عدد الشغّالة، لنفس كود الوردية (فاضي = من غير وردية). */
async function loadScope(tx: Tx | typeof db, date: string, shift: string | null, lock: boolean) {
  const shiftEq = sql`${productionJobCardsTable.shiftCode} is not distinct from ${shift}::text`;
  const base = and(eq(productionJobCardsTable.status, "done"), isNull(productionJobCardsTable.shiftClosureId), shiftEq, sql`(${productionJobCardsTable.endedAt} at time zone 'Africa/Cairo')::date <= ${date}::date`);
  const q = tx
    .select({ id: productionJobCardsTable.id, cardNumber: productionJobCardsTable.cardNumber, good: productionJobCardsTable.goodQty, scrap: productionJobCardsTable.scrapQty, rework: productionJobCardsTable.reworkQty, workerName: factoryWorkersTable.name, endedAt: productionJobCardsTable.endedAt })
    .from(productionJobCardsTable)
    .innerJoin(factoryWorkersTable, eq(factoryWorkersTable.id, productionJobCardsTable.workerId))
    .where(base)
    .orderBy(productionJobCardsTable.id);
  const rows = lock ? await q.for("update", { of: productionJobCardsTable }) : await q;
  const [run] = await tx.select({ n: sql<number>`count(*)::int` }).from(productionJobCardsTable).where(and(eq(productionJobCardsTable.status, "running"), shiftEq));
  const ids = rows.map((r) => r.id);
  const [handed, stops] = ids.length
    ? await Promise.all([
        tx.select({ id: productionOutputHandoversTable.jobCardId, n: sql<string>`coalesce(sum(${productionOutputHandoversTable.qty}), 0)::text` }).from(productionOutputHandoversTable).where(and(inArray(productionOutputHandoversTable.jobCardId, ids), isNull(productionOutputHandoversTable.voidedAt))).groupBy(productionOutputHandoversTable.jobCardId),
        tx.select({ id: productionDowntimesTable.jobCardId, n: sql<number>`coalesce(sum(${productionDowntimesTable.minutes}), 0)::int` }).from(productionDowntimesTable).where(inArray(productionDowntimesTable.jobCardId, ids)).groupBy(productionDowntimesTable.jobCardId),
      ])
    : [[], []];
  const hm = new Map(handed.map((h) => [h.id, parseMilli(h.n) ?? 0]));
  const sm = new Map(stops.map((s) => [s.id, s.n]));
  const cards: Array<ClosureCard & { workerName: string; endedAt: Date | null }> = rows.map((r) => ({ id: r.id, cardNumber: r.cardNumber, goodQty: r.good, scrapQty: r.scrap, reworkQty: r.rework, handedMilli: hm.get(r.id) ?? 0, stoppageMinutes: sm.get(r.id) ?? 0, workerName: r.workerName, endedAt: r.endedAt }));
  return { cards, running: run?.n ?? 0 };
}

const scopeQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), shift: z.string().trim().max(40).optional() });

router.get("/shift-closures/preview", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const q = scopeQuery.parse(req.query);
    const date = q.date ?? todayCairo(new Date());
    const shift = q.shift ? q.shift : null;
    const { cards, running } = await loadScope(db, date, shift, false);
    // الكراتين اللي اتعبّت في اليوم (بتوقيت القاهرة، من غير الملغي): معلومة للمشرف، مش شرط في البوابة.
    const [ct] = await db.select({ n: sql<string>`count(*)::text`, q: sql<string>`coalesce(sum(${productionCartonsTable.qty}), 0)::text` }).from(productionCartonsTable)
      .where(and(sql`${productionCartonsTable.status} <> 'voided'`, sql`(${productionCartonsTable.packedAt} at time zone 'Africa/Cairo')::date = ${date}::date`));
    const cartons = { count: Number(ct?.n ?? 0), pieces: Math.round(Number(ct?.q ?? 0)) };
    res.json({ date, shift, running, cartons, cards: cards.map((c) => ({ ...c, handedQty: (c.handedMilli / 1000).toFixed(3) })), totals: closureTotals(cards), gate: closureGate({ running, cards }) });
  } catch (err) { next(err); }
});

router.get("/shift-closures", requireAuth, requirePermission(MANAGE), async (_req, res, next) => {
  try {
    res.json({ data: await db.select().from(productionShiftClosuresTable).orderBy(desc(productionShiftClosuresTable.id)).limit(50) });
  } catch (err) { next(err); }
});

router.post("/shift-closures", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const body = closeShiftSchema.parse(req.body);
    if (body.closureDate > todayCairo(new Date())) throw fail(422, "مينفعش تقفل وردية بتاريخ في المستقبل", "DATE_FUTURE");
    const shift = body.shiftCode?.trim() ? body.shiftCode.trim() : null;
    const out = await db.transaction(async (tx) => {
      const { cards, running } = await loadScope(tx, body.closureDate, shift, true);
      const blocked = closureGate({ running, cards });
      if (blocked) throw fail(409, blocked.message, blocked.code, blocked.unhanded ? { details: { unhanded: blocked.unhanded } } : undefined);
      const totals = closureTotals(cards);
      const number = await nextPhase0Number(tx, "shift_closure");
      const [closure] = await tx.insert(productionShiftClosuresTable).values({ closureNumber: number, closureDate: body.closureDate, shiftCode: shift, cardsCount: totals.cardsCount, goodQty: totals.goodQty, scrapQty: totals.scrapQty, reworkQty: totals.reworkQty, stoppageMinutes: totals.stoppageMinutes, notes: body.notes?.trim() || null, closedBy: req.user!.userId }).returning();
      await tx.update(productionJobCardsTable).set({ shiftClosureId: closure!.id }).where(inArray(productionJobCardsTable.id, cards.map((c) => c.id)));
      await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "shift_closure.close", resourceType: "production_shift_closure", resourceId: closure!.id, afterData: { closureNumber: number, closureDate: body.closureDate, shiftCode: shift, ...totals, cardIds: cards.map((c) => c.id) } as never, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx as never });
      return closure!;
    });
    res.status(201).json({ data: out });
  } catch (err) { next(err); }
});

export default router;
