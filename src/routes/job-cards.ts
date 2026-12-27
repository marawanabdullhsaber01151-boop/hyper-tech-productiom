/** @format */
// T4-A (ADR 0086): عمال المصنع + كروت التشغيل (عملية ← ماكينة ← عامل ← كمية).
import { Router } from "express";
import { and, asc, desc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import {
  cancelJobCardSchema,
  createFactoryWorkerSchema,
  createJobCardSchema,
  factoryWorkersTable,
  finishJobCardSchema,
  foundationMachinesTable,
  productionBatchesTable,
  productionDowntimesTable,
  productionJobCardsTable,
  productionOutputHandoversTable,
  productionScrapReasonsTable,
  warehousesTable,
  handoverSchema,
  voidHandoverSchema,
  productionWorkflowOrdersTable,
  startJobCardSchema,
  updateFactoryWorkerSchema,
} from "../db/schema";
import { requireAuth, requirePermission } from "../middleware/auth";
import { parseIdParam } from "../lib/validate";
import { writeAuditEvent } from "../lib/governance";
import { nextPhase0Number } from "../lib/phase0";
import { todayCairo } from "../lib/operationsCapacityCore";
import { hasPermission } from "../lib/permissionProbe";
import { recordOperationConfirmation } from "../lib/operationConfirm";
import { handoverError, handoverWarehouseError, milliToStr, parseMilli } from "../lib/shiftClosureCore";
import { canActOnCard, canTransition, finishQtyError, openStoppageBlocksClose, startGateError, stoppageStartError, type JobCardStatus } from "../lib/jobCardsCore";
import { isStoppageReason, stoppageMinutes } from "../domain/oee";
import { parseRoutingOps } from "../lib/jobCardsRouting";

const router = Router();
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const MANAGE = "productionWorkflow.execute";
const OWN = "jobCards.own";

async function actorMode(req: Parameters<typeof hasPermission>[0]) {
  const [canManage, canOwn] = await Promise.all([hasPermission(req, MANAGE), hasPermission(req, OWN)]);
  if (!canManage && !canOwn) throw fail(403, "مش مسموحلك بكروت التشغيل", "FORBIDDEN");
  return { canManage, canOwn };
}
const audit = (req: any, actionKey: string, id: number, before: unknown, after: unknown, tx?: unknown) =>
  writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey, resourceType: "production_job_card", resourceId: id, beforeData: before as never, afterData: after as never, ipAddress: req.ip, userAgent: req.get("user-agent"), ...(tx ? { executor: tx as never } : {}) });

// ───────── العمال ─────────
router.get("/factory-workers", requireAuth, requirePermission(MANAGE), async (_req, res, next) => {
  try {
    res.json({ data: await db.select().from(factoryWorkersTable).orderBy(asc(factoryWorkersTable.code)) });
  } catch (err) { next(err); }
});

router.post("/factory-workers", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const data = createFactoryWorkerSchema.parse(req.body);
    const [dup] = await db.select({ id: factoryWorkersTable.id }).from(factoryWorkersTable).where(eq(factoryWorkersTable.code, data.code)).limit(1);
    if (dup) throw fail(409, "كود العامل موجود قبل كده", "WORKER_CODE_DUPLICATE");
    if (data.userId) {
      const [linked] = await db.select({ id: factoryWorkersTable.id }).from(factoryWorkersTable).where(eq(factoryWorkersTable.userId, data.userId)).limit(1);
      if (linked) throw fail(409, "المستخدم ده مربوط بعامل تاني", "WORKER_USER_LINKED");
    }
    const [row] = await db.insert(factoryWorkersTable).values({ code: data.code, name: data.name, userId: data.userId ?? null, notes: data.notes?.trim() || null }).returning();
    await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "factory_worker.create", resourceType: "factory_worker", resourceId: row!.id, afterData: { code: row!.code, name: row!.name, userId: row!.userId }, ipAddress: req.ip, userAgent: req.get("user-agent") });
    res.status(201).json({ data: row });
  } catch (err) { next(err); }
});

router.patch("/factory-workers/:id", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const data = updateFactoryWorkerSchema.parse(req.body);
    const [before] = await db.select().from(factoryWorkersTable).where(eq(factoryWorkersTable.id, id)).limit(1);
    if (!before) throw fail(404, "العامل غير موجود");
    if (data.userId) {
      const [linked] = await db.select({ id: factoryWorkersTable.id }).from(factoryWorkersTable).where(eq(factoryWorkersTable.userId, data.userId)).limit(1);
      if (linked && linked.id !== id) throw fail(409, "المستخدم ده مربوط بعامل تاني", "WORKER_USER_LINKED");
    }
    if (data.active === false) {
      const [busy] = await db.select({ id: productionJobCardsTable.id }).from(productionJobCardsTable).where(and(eq(productionJobCardsTable.workerId, id), inArray(productionJobCardsTable.status, ["assigned", "running"]))).limit(1);
      if (busy) throw fail(409, "العامل عليه كروت مفتوحة — اقفلها أو الغيها الأول", "WORKER_HAS_OPEN_CARDS");
    }
    const [row] = await db.update(factoryWorkersTable).set(data).where(eq(factoryWorkersTable.id, id)).returning();
    await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "factory_worker.update", resourceType: "factory_worker", resourceId: id, beforeData: { name: before.name, active: before.active, userId: before.userId }, afterData: data, ipAddress: req.ip, userAgent: req.get("user-agent") });
    res.json({ data: row });
  } catch (err) { next(err); }
});

// ───────── بيانات الاختيار لتوزيع الشغل على أمر ─────────
router.get("/job-cards/lookups", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const orderId = z.coerce.number().int().positive().parse(req.query.orderId);
    const [order] = await db.select({ id: productionWorkflowOrdersTable.id, routing: productionWorkflowOrdersTable.routingSnapshot }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, orderId)).limit(1);
    if (!order) throw fail(404, "الأمر غير موجود");
    const [machines, workers, batches] = await Promise.all([
      db.select({ id: foundationMachinesTable.id, code: foundationMachinesTable.code, name: foundationMachinesTable.name, workCenterId: foundationMachinesTable.workCenterId, status: foundationMachinesTable.status, calibrationDueDate: foundationMachinesTable.calibrationDueDate, maintenanceDueDate: foundationMachinesTable.maintenanceDueDate }).from(foundationMachinesTable).where(eq(foundationMachinesTable.active, true)).orderBy(asc(foundationMachinesTable.code)),
      db.select({ id: factoryWorkersTable.id, code: factoryWorkersTable.code, name: factoryWorkersTable.name }).from(factoryWorkersTable).where(eq(factoryWorkersTable.active, true)).orderBy(asc(factoryWorkersTable.code)),
      db.select({ id: productionBatchesTable.id, batchNumber: productionBatchesTable.batchNumber, status: productionBatchesTable.status, plannedQty: productionBatchesTable.plannedQty }).from(productionBatchesTable).where(eq(productionBatchesTable.workflowOrderId, orderId)).orderBy(asc(productionBatchesTable.id)),
    ]);
    res.json({ machines, workers, batches: batches.filter((b) => b.status !== "completed"), operations: parseRoutingOps(order.routing), today: todayCairo(new Date()) });
  } catch (err) { next(err); }
});

// ───────── الكروت ─────────
router.get("/job-cards/me", requireAuth, async (req, res, next) => {
  try {
    const mode = await actorMode(req);
    // ADR 0088: صفحة «شغلي» بتفرّق بين «مفيش شغل» و«حسابك مش مربوط بعامل»
    const [w] = await db.select({ id: factoryWorkersTable.id }).from(factoryWorkersTable).where(and(eq(factoryWorkersTable.userId, req.user!.userId), eq(factoryWorkersTable.active, true))).limit(1);
    res.json({ ...mode, workerLinked: !!w });
  } catch (err) { next(err); }
});

// ADR 0088: العامل بحسابه ما عندوش productionWorkflow.view، فيقرا أسباب الهالك الفعّالة من هنا (قراءة بس).
router.get("/job-cards/scrap-reasons", requireAuth, requirePermission(OWN), async (_req, res, next) => {
  try {
    res.json({ data: await db.select().from(productionScrapReasonsTable).where(eq(productionScrapReasonsTable.active, true)).orderBy(asc(productionScrapReasonsTable.sortOrder), asc(productionScrapReasonsTable.id)) });
  } catch (err) { next(err); }
});

const listQuery = z.object({
  orderId: z.coerce.number().int().positive().optional(),
  status: z.enum(["assigned", "running", "done", "cancelled"]).optional(),
  mine: z.enum(["1"]).optional(),
});
router.get("/job-cards", requireAuth, async (req, res, next) => {
  try {
    const { canManage } = await actorMode(req);
    const q = listQuery.parse(req.query);
    const conds = [
      ...(q.orderId ? [eq(productionJobCardsTable.workflowOrderId, q.orderId)] : []),
      ...(q.status ? [eq(productionJobCardsTable.status, q.status)] : []),
      // العامل بحسابه بيشوف كروته بس، والمشرف يقدر يفلتر «كروتي» برضه
      ...(!canManage || q.mine ? [eq(factoryWorkersTable.userId, req.user!.userId)] : []),
    ];
    const rows = await db
      .select({
        card: productionJobCardsTable,
        workerName: factoryWorkersTable.name,
        workerCode: factoryWorkersTable.code,
        machineName: foundationMachinesTable.name,
        machineCode: foundationMachinesTable.code,
        batchNumber: productionBatchesTable.batchNumber,
        orderNumber: productionWorkflowOrdersTable.orderNumber,
      })
      .from(productionJobCardsTable)
      .innerJoin(factoryWorkersTable, eq(factoryWorkersTable.id, productionJobCardsTable.workerId))
      .innerJoin(foundationMachinesTable, eq(foundationMachinesTable.id, productionJobCardsTable.machineId))
      .innerJoin(productionBatchesTable, eq(productionBatchesTable.id, productionJobCardsTable.batchId))
      .innerJoin(productionWorkflowOrdersTable, eq(productionWorkflowOrdersTable.id, productionJobCardsTable.workflowOrderId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(productionJobCardsTable.id))
      .limit(300);
    const ids = rows.map((r) => r.card.id);
    const stops = ids.length
      ? await db
          .select({ jobCardId: productionDowntimesTable.jobCardId, minutes: sql<number>`coalesce(sum(${productionDowntimesTable.minutes}) filter (where ${productionDowntimesTable.endedAt} is not null), 0)::int`, openId: sql<number | null>`max(${productionDowntimesTable.id}) filter (where ${productionDowntimesTable.endedAt} is null)` })
          .from(productionDowntimesTable)
          .where(and(isNotNull(productionDowntimesTable.jobCardId), inArray(productionDowntimesTable.jobCardId, ids)))
          .groupBy(productionDowntimesTable.jobCardId)
      : [];
    const handed = ids.length
      ? await db
          .select({ jobCardId: productionOutputHandoversTable.jobCardId, qty: sql<string>`coalesce(sum(${productionOutputHandoversTable.qty}), 0)::text` })
          .from(productionOutputHandoversTable)
          .where(and(inArray(productionOutputHandoversTable.jobCardId, ids), isNull(productionOutputHandoversTable.voidedAt)))
          .groupBy(productionOutputHandoversTable.jobCardId)
      : [];
    const handedBy = new Map(handed.map((x) => [x.jobCardId, x.qty]));
    const stopBy = new Map(stops.map((x) => [x.jobCardId, x]));
    res.json({ data: rows.map((r) => ({ ...r.card, handedQty: handedBy.get(r.card.id) ?? "0.000", stoppageMinutes: stopBy.get(r.card.id)?.minutes ?? 0, openStoppageId: stopBy.get(r.card.id)?.openId ?? null, workerName: r.workerName, workerCode: r.workerCode, machineName: r.machineName, machineCode: r.machineCode, batchNumber: r.batchNumber, orderNumber: r.orderNumber })) });
  } catch (err) { next(err); }
});

router.post("/job-cards", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const data = createJobCardSchema.parse(req.body);
    const card = await db.transaction(async (tx) => {
      const [batch] = await tx.select().from(productionBatchesTable).where(eq(productionBatchesTable.id, data.batchId)).limit(1).for("update");
      if (!batch) throw fail(404, "دفعة الإنتاج غير موجودة");
      if (batch.status === "completed") throw fail(409, "الدفعة مقفولة");
      const [order] = await tx.select({ id: productionWorkflowOrdersTable.id, routing: productionWorkflowOrdersTable.routingSnapshot }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, batch.workflowOrderId)).limit(1);
      const ops = parseRoutingOps(order?.routing);
      const op = ops.find((o) => o.operationNo === data.operationNo);
      // لو الأمر عليه مسار، العملية لازم تكون منه؛ ومن غير مسار الاسم إجباري
      if (ops.length && !op) throw fail(422, "العملية دي مش في مسار الأمر", "OPERATION_NOT_IN_ROUTING");
      const operationName = op?.name || data.operationName;
      if (!operationName) throw fail(422, "اكتب اسم العملية", "OPERATION_NAME_REQUIRED");
      const [machine] = await tx.select().from(foundationMachinesTable).where(eq(foundationMachinesTable.id, data.machineId)).limit(1);
      if (!machine || !machine.active) throw fail(422, "الماكينة غير موجودة أو موقوفة", "MACHINE_INVALID");
      const [worker] = await tx.select().from(factoryWorkersTable).where(eq(factoryWorkersTable.id, data.workerId)).limit(1);
      if (!worker || !worker.active) throw fail(422, "العامل غير موجود أو موقوف", "WORKER_INVALID");
      const number = await nextPhase0Number(tx, "job_card");
      const [row] = await tx.insert(productionJobCardsTable).values({
        cardNumber: number, workflowOrderId: batch.workflowOrderId, batchId: batch.id, operationNo: data.operationNo, operationName,
        workCenterId: machine.workCenterId, machineId: machine.id, workerId: worker.id, shiftCode: data.shiftCode?.trim() || null,
        plannedQty: data.plannedQty, notes: data.notes?.trim() || null, createdBy: req.user!.userId,
      }).returning();
      await audit(req, "job_card.create", row!.id, null, { cardNumber: number, operationNo: data.operationNo, machineId: machine.id, workerId: worker.id, plannedQty: data.plannedQty }, tx);
      return row!;
    });
    res.status(201).json({ data: card });
  } catch (err) { next(err); }
});

async function openStoppageOf(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], cardId: number) {
  const [row] = await tx.select().from(productionDowntimesTable).where(and(eq(productionDowntimesTable.jobCardId, cardId), isNull(productionDowntimesTable.endedAt))).limit(1).for("update");
  return row ?? null;
}

async function loadForAction(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: number) {
  const [row] = await tx
    .select({ card: productionJobCardsTable, workerUserId: factoryWorkersTable.userId })
    .from(productionJobCardsTable)
    .innerJoin(factoryWorkersTable, eq(factoryWorkersTable.id, productionJobCardsTable.workerId))
    .where(eq(productionJobCardsTable.id, id))
    .limit(1)
    .for("update", { of: productionJobCardsTable });
  if (!row) throw fail(404, "الكارت غير موجود");
  return row;
}

const startStoppageBody = z.object({ reasonCode: z.string().trim().min(1).max(80), notes: z.string().trim().max(1000).optional().nullable() });

// T4-B (ADR 0087): توقف الماكينة على الكارت — بيكتب في production_downtimes (أساس OEE) مربوط بالكارت والماكينة والدفعة.
router.post("/job-cards/:id/stoppage", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = startStoppageBody.parse(req.body);
    if (!isStoppageReason(body.reasonCode)) throw fail(400, "سبب التوقف غير معروف", "STOPPAGE_REASON_INVALID");
    const mode = await actorMode(req);
    const row = await db.transaction(async (tx) => {
      const { card, workerUserId } = await loadForAction(tx, id);
      if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
      const gate = stoppageStartError(card.status as JobCardStatus, !!(await openStoppageOf(tx, id)));
      if (gate) throw fail(409, gate.message, gate.code);
      const [open] = await tx.select({ id: productionDowntimesTable.id }).from(productionDowntimesTable).where(and(eq(productionDowntimesTable.machineId, card.machineId), isNull(productionDowntimesTable.endedAt))).limit(1);
      if (open) throw fail(409, "الماكينة دي عليها توقف مفتوح بالفعل", "MACHINE_STOPPAGE_OPEN");
      const [created] = await tx.insert(productionDowntimesTable).values({ jobCardId: id, machineId: card.machineId, batchId: card.batchId, workflowOrderId: card.workflowOrderId, reasonCode: body.reasonCode, minutes: 0, notes: body.notes?.trim() || null, startedAt: new Date(), recordedBy: req.user!.userId }).returning();
      await audit(req, "job_card.stoppage.start", id, null, { stoppageId: created!.id, reasonCode: body.reasonCode }, tx);
      return created!;
    });
    res.status(201).json({ data: row });
  } catch (err) { next(err); }
});

router.post("/job-cards/:id/stoppage/end", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const mode = await actorMode(req);
    const row = await db.transaction(async (tx) => {
      const { workerUserId } = await loadForAction(tx, id);
      if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
      const open = await openStoppageOf(tx, id);
      if (!open || !open.startedAt) throw fail(409, "مفيش توقف مفتوح على الكارت ده", "NO_OPEN_STOPPAGE");
      const now = new Date();
      const minutes = stoppageMinutes(open.startedAt, now);
      const [updated] = await tx.update(productionDowntimesTable).set({ endedAt: now, minutes }).where(eq(productionDowntimesTable.id, open.id)).returning();
      await audit(req, "job_card.stoppage.end", id, { stoppageId: open.id, endedAt: null }, { stoppageId: open.id, minutes }, tx);
      return updated!;
    });
    res.json({ data: row });
  } catch (err) { next(err); }
});

router.patch("/job-cards/:id/start", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = startJobCardSchema.parse(req.body);
    const mode = await actorMode(req);
    const card = await db.transaction(async (tx) => {
      const { card, workerUserId } = await loadForAction(tx, id);
      if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
      if (!canTransition(card.status as JobCardStatus, "running")) throw fail(409, "الكارت مش جاهز للبدء (حالته الحالية مش «متوزّع»)", "JOB_CARD_STATE");
      const [machine] = await tx.select().from(foundationMachinesTable).where(eq(foundationMachinesTable.id, card.machineId)).limit(1).for("share");
      const gate = machine ? startGateError(machine, body.toolsChecked, todayCairo(new Date())) : { code: "MACHINE_INACTIVE", message: "الماكينة غير موجودة" };
      if (gate) throw fail(409, gate.message, gate.code);
      const [batch] = await tx.select({ status: productionBatchesTable.status }).from(productionBatchesTable).where(eq(productionBatchesTable.id, card.batchId)).limit(1);
      if (batch?.status === "completed") throw fail(409, "الدفعة اتقفلت", "BATCH_CLOSED");
      const [updated] = await tx.update(productionJobCardsTable).set({ status: "running", toolsChecked: true, startedAt: new Date(), startedBy: req.user!.userId }).where(eq(productionJobCardsTable.id, id)).returning();
      await audit(req, "job_card.start", id, { status: card.status }, { status: "running", toolsChecked: true }, tx);
      return updated!;
    }).catch((e: any) => {
      // الفهرس الفريد الجزئي: ماكينة/عامل عليهم كارت شغّال تاني (سباق أو قبل الفحص)
      if (e?.code === "23505" || e?.cause?.code === "23505") {
        const c = String(e?.constraint ?? e?.cause?.constraint ?? "");
        throw fail(409, c.includes("worker") ? "العامل عنده كارت شغّال لسه — خلّصه الأول" : "الماكينة عليها كارت شغّال لسه — خلّصه الأول", c.includes("worker") ? "WORKER_BUSY" : "MACHINE_BUSY");
      }
      throw e;
    });
    res.json({ data: card });
  } catch (err) { next(err); }
});

router.patch("/job-cards/:id/finish", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = finishJobCardSchema.parse(req.body);
    const mode = await actorMode(req);
    const err0 = finishQtyError(body);
    if (err0) throw fail(422, err0 === "QTY_EMPTY" ? "سجّل كمية واحدة على الأقل (سليم أو هالك أو إعادة تشغيل)" : err0 === "SCRAP_REASON_REQUIRED" ? "اختار سبب الهالك" : "كميات غير صالحة", err0);
    const result = await db.transaction(async (tx) => {
      const { card, workerUserId } = await loadForAction(tx, id);
      if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
      if (!canTransition(card.status as JobCardStatus, "done")) throw fail(409, "الكارت لازم يكون «شغّال» عشان يتنهّى", "JOB_CARD_STATE");
      const blocked = openStoppageBlocksClose(!!(await openStoppageOf(tx, id)));
      if (blocked) throw fail(409, blocked.message, blocked.code);
      const { confirmation } = await recordOperationConfirmation(
        tx, card.batchId,
        { operationNo: card.operationNo, machineId: card.machineId, shiftCode: card.shiftCode, goodQty: body.goodQty, scrapQty: body.scrapQty, reworkQty: body.reworkQty, notes: [`[${card.cardNumber}]`, body.notes?.trim()].filter(Boolean).join(" ") },
        body.scrapReasonCode, { userId: req.user!.userId, username: req.user!.username, ip: req.ip, userAgent: req.get("user-agent") },
      );
      const [updated] = await tx.update(productionJobCardsTable).set({ status: "done", endedAt: new Date(), goodQty: body.goodQty, scrapQty: body.scrapQty, reworkQty: body.reworkQty, scrapReasonCode: Number(body.scrapQty) > 0 ? body.scrapReasonCode!.trim() : null, confirmationId: confirmation.id, finishedBy: req.user!.userId }).where(eq(productionJobCardsTable.id, id)).returning();
      await audit(req, "job_card.finish", id, { status: card.status }, { status: "done", goodQty: body.goodQty, scrapQty: body.scrapQty, reworkQty: body.reworkQty, confirmationId: confirmation.id }, tx);
      return updated!;
    });
    res.json({ data: result });
  } catch (err) { next(err); }
});

router.patch("/job-cards/:id/cancel", requireAuth, requirePermission(MANAGE), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = cancelJobCardSchema.parse(req.body);
    const result = await db.transaction(async (tx) => {
      const { card } = await loadForAction(tx, id);
      if (!canTransition(card.status as JobCardStatus, "cancelled")) throw fail(409, "الكارت ده خلص أو اتلغى قبل كده", "JOB_CARD_STATE");
      const blocked = openStoppageBlocksClose(!!(await openStoppageOf(tx, id)));
      if (blocked) throw fail(409, blocked.message, blocked.code);
      const [updated] = await tx.update(productionJobCardsTable).set({ status: "cancelled", cancelReason: body.reason }).where(eq(productionJobCardsTable.id, id)).returning();
      await audit(req, "job_card.cancel", id, { status: card.status }, { status: "cancelled", reason: body.reason }, tx);
      return updated!;
    });
    res.json({ data: result });
  } catch (err) { next(err); }
});

// ───────── تسليم ناتج الكارت لمخزن (ADR 0089) ─────────
router.get("/job-cards/handover-warehouses", requireAuth, async (req, res, next) => {
  try {
    await actorMode(req);
    res.json({ data: await db.select({ id: warehousesTable.id, name: warehousesTable.name, kind: warehousesTable.kind }).from(warehousesTable).where(and(eq(warehousesTable.active, true), inArray(warehousesTable.kind, ["wip", "finished"]))).orderBy(asc(warehousesTable.kind), asc(warehousesTable.name)) });
  } catch (err) { next(err); }
});

const activeHandedMilli = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], cardId: number) => {
  const [r] = await tx.select({ n: sql<string>`coalesce(sum(${productionOutputHandoversTable.qty}), 0)::text` }).from(productionOutputHandoversTable).where(and(eq(productionOutputHandoversTable.jobCardId, cardId), isNull(productionOutputHandoversTable.voidedAt)));
  return parseMilli(r?.n ?? "0") ?? 0;
};

router.get("/job-cards/:id/handovers", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const mode = await actorMode(req);
    const [row] = await db.select({ workerUserId: factoryWorkersTable.userId }).from(productionJobCardsTable).innerJoin(factoryWorkersTable, eq(factoryWorkersTable.id, productionJobCardsTable.workerId)).where(eq(productionJobCardsTable.id, id)).limit(1);
    if (!row) throw fail(404, "الكارت غير موجود");
    if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, row.workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
    res.json({ data: await db.select({ h: productionOutputHandoversTable, warehouseName: warehousesTable.name }).from(productionOutputHandoversTable).innerJoin(warehousesTable, eq(warehousesTable.id, productionOutputHandoversTable.warehouseId)).where(eq(productionOutputHandoversTable.jobCardId, id)).orderBy(desc(productionOutputHandoversTable.id)).then((r) => r.map((x) => ({ ...x.h, warehouseName: x.warehouseName }))) });
  } catch (err) { next(err); }
});

router.post("/job-cards/:id/handover", requireAuth, async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = handoverSchema.parse(req.body);
    const mode = await actorMode(req);
    const row = await db.transaction(async (tx) => {
      const { card, workerUserId } = await loadForAction(tx, id);
      if (!canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)) throw fail(403, "الكارت ده مش بتاعك", "FORBIDDEN");
      const handedMilli = await activeHandedMilli(tx, id);
      const e1 = handoverError({ status: card.status, shiftClosureId: card.shiftClosureId, goodQty: card.goodQty, handedMilli, qty: body.qty });
      if (e1) throw fail(e1.code === "CARD_NOT_DONE" || e1.code === "CARD_CLOSED" ? 409 : 422, e1.message, e1.code);
      const [wh] = await tx.select({ active: warehousesTable.active, kind: warehousesTable.kind }).from(warehousesTable).where(eq(warehousesTable.id, body.warehouseId)).limit(1);
      const e2 = handoverWarehouseError(wh);
      if (e2) throw fail(e2.code === "WAREHOUSE_NOT_FOUND" ? 404 : 422, e2.message, e2.code);
      const [ins] = await tx.insert(productionOutputHandoversTable).values({ jobCardId: id, warehouseId: body.warehouseId, qty: milliToStr(parseMilli(body.qty)!), notes: body.notes?.trim() || null, handedBy: req.user!.userId }).returning();
      await audit(req, "job_card.handover", id, { handedQty: milliToStr(handedMilli) }, { handoverId: ins!.id, warehouseId: body.warehouseId, qty: ins!.qty }, tx);
      return ins!;
    });
    res.status(201).json({ data: row });
  } catch (err) { next(err); }
});

router.patch("/job-cards/handovers/:hid/void", requireAuth, requirePermission("shiftClosure.manage"), async (req, res, next) => {
  try {
    const hid = parseIdParam(req.params.hid, res);
    if (hid === null) return;
    const body = voidHandoverSchema.parse(req.body);
    const out = await db.transaction(async (tx) => {
      const [h] = await tx.select().from(productionOutputHandoversTable).where(eq(productionOutputHandoversTable.id, hid)).limit(1).for("update");
      if (!h) throw fail(404, "التسليم غير موجود");
      const { card } = await loadForAction(tx, h.jobCardId);
      if (h.voidedAt) throw fail(409, "التسليم ده اتلغى قبل كده", "HANDOVER_VOIDED");
      if (card.shiftClosureId !== null) throw fail(409, "وردية الكارت ده اتقفلت — التسليم اتقفل معاها", "CARD_CLOSED");
      const [u] = await tx.update(productionOutputHandoversTable).set({ voidedAt: new Date(), voidedBy: req.user!.userId, voidReason: body.reason }).where(eq(productionOutputHandoversTable.id, hid)).returning();
      await audit(req, "job_card.handover_void", card.id, { handoverId: hid, qty: h.qty }, { reason: body.reason }, tx);
      return u!;
    });
    res.json({ data: out });
  } catch (err) { next(err); }
});

export default router;
