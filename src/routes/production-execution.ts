/** @format */

import { Router } from "express";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import {
  createDowntimeSchema,
  createScrapReasonSchema,
  updateScrapReasonSchema,
  productionScrapEntriesTable,
  productionScrapReasonsTable,
  createNcrSchema,
  createOperationConfirmationSchema,
  createTraceabilitySchema,
  productionBatchesTable,
  productionDowntimesTable,
  productionNcrsTable,
  productionOperationConfirmationsTable,
  productionReworkResolutionsTable,
  productionTraceabilityTable,
  resolveReworkSchema,
  productionWorkflowOrdersTable,
} from "../db/schema";
import {
  requireAuth,
  requirePermission,
  requireRole,
} from "../middleware/auth";
import { parseIdParam } from "../lib/validate";
import { validateBatchQuantities } from "../domain/production-execution";
import { nextPhase0Number } from "../lib/phase0";
import { writeAuditEvent } from "../lib/governance";
import { resolveRework } from "../lib/reworkCore";
import { buildPareto } from "../lib/scrapParetoCore";
import { assertNoOpenNcrOnBatch } from "../lib/orderBatchGate";
import { NCR_CLOSE_ROLES, NCR_DISPOSITIONS, checkNcrClose } from "../lib/productionQualityCore";

const router = Router();

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** T2-S5: كود سبب الهالك لازم يكون موجود ومفعّل في الكتالوج. */
async function requireScrapReason(tx: Tx, code: string | null | undefined) {
  const c = (code ?? "").trim();
  if (!c) throw Object.assign(new Error("اختار سبب الهالك"), { status: 422, code: "SCRAP_REASON_REQUIRED" });
  const [r] = await tx.select().from(productionScrapReasonsTable).where(eq(productionScrapReasonsTable.code, c)).limit(1);
  if (!r || !r.active) throw Object.assign(new Error("سبب الهالك غير موجود أو موقوف"), { status: 422, code: "SCRAP_REASON_INVALID" });
  return r;
}
const MANAGE_SCRAP_REASON_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager"] as const;
const closeNcrSchema = z.object({
  rootCause: z.string().trim().max(1000).default(""),
  correctiveAction: z.string().trim().max(1000).default(""),
  disposition: z.enum(NCR_DISPOSITIONS).optional(),
});
const productionRoles = [
  "chairman",
  "production_manager",
  "production_controller",
  "supervisor",
  "production_quality_controller",
];

router.patch(
  "/production-execution/batches/:id/confirm",
  requireAuth,
  requirePermission("productionWorkflow.execute"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const { scrapReasonCode, ...data } = createOperationConfirmationSchema.parse(req.body);
      const confirmation = await db.transaction(async (tx) => {
        // قفل صف الدفعة: تأكيدان متزامنان كانا بيقروا نفس الأرقام ويكتبوا فوق بعض (lost update).
        const [batch] = await tx
          .select()
          .from(productionBatchesTable)
          .where(eq(productionBatchesTable.id, id))
          .limit(1)
          .for("update");
        if (!batch) {
          throw Object.assign(new Error("دفعة الإنتاج غير موجودة"), { status: 404 });
        }
        if (batch.status === "completed") {
          throw Object.assign(new Error("الدفعة مقفولة ولا يمكن تأكيد عمليات عليها"), { status: 409 });
        }
        const scrapReason = Number(data.scrapQty) > 0 ? await requireScrapReason(tx, scrapReasonCode) : null;
        const [created] = await tx
          .insert(productionOperationConfirmationsTable)
          .values({
            ...data,
            batchId: batch.id,
            workflowOrderId: batch.workflowOrderId,
            recordedBy: req.user!.userId,
          })
          .returning();
        if (scrapReason) {
          await tx.insert(productionScrapEntriesTable).values({ batchId: batch.id, workflowOrderId: batch.workflowOrderId, source: "confirmation", qty: data.scrapQty, reasonCode: scrapReason.code, note: data.notes?.trim() || null, recordedBy: req.user!.userId });
        }
        const produced =
          Number(batch.producedQty) +
          Number(data.goodQty) +
          Number(data.scrapQty) +
          Number(data.reworkQty);
        const [updated] = await tx
          .update(productionBatchesTable)
          .set({
            producedQty: String(produced),
            acceptedQty: String(
              Number(batch.acceptedQty) + Number(data.goodQty),
            ),
            scrapQty: String(Number(batch.scrapQty) + Number(data.scrapQty)),
            reworkQty: String(Number(batch.reworkQty) + Number(data.reworkQty)),
            startedAt: batch.startedAt ?? new Date(),
            status: "in_progress",
          })
          .where(eq(productionBatchesTable.id, id))
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.operation.confirm", resourceType: "production_batch", resourceId: id, beforeData: { producedQty: batch.producedQty, acceptedQty: batch.acceptedQty, reworkQty: batch.reworkQty, scrapQty: batch.scrapQty }, afterData: { operationNo: data.operationNo, goodQty: data.goodQty, scrapQty: data.scrapQty, reworkQty: data.reworkQty, scrapReasonCode: scrapReason?.code ?? null }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return { confirmation: created, batch: updated };
      });
      res.json({ data: confirmation });
    } catch (err) {
      next(err);
    }
  },
);

// T2-S3 (ADR 0082): حسم كمية إعادة التشغيل — مقبول أو هالك (والباقي يفضل إعادة). السجل ثابت، والقفل ممنوع طول ما فيه إعادة.
router.post(
  "/production-execution/batches/:id/rework-resolve",
  requireAuth,
  requirePermission("productionWorkflow.execute"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = resolveReworkSchema.parse(req.body);
      const result = await db.transaction(async (tx) => {
        const [batch] = await tx.select().from(productionBatchesTable).where(eq(productionBatchesTable.id, id)).limit(1).for("update");
        if (!batch) throw Object.assign(new Error("دفعة الإنتاج غير موجودة"), { status: 404 });
        if (batch.status === "completed") throw Object.assign(new Error("الدفعة مقفولة ولا يمكن حسم إعادة تشغيل عليها"), { status: 409 });
        const scrapReason = Number(data.scrapQty) > 0 ? await requireScrapReason(tx, data.reasonCode) : null;
        const reasonText = data.reason?.trim() || scrapReason?.label || null;
        const r = resolveRework(batch, { acceptedQty: data.acceptedQty, scrapQty: data.scrapQty, reason: reasonText });
        if (!r.ok) throw Object.assign(new Error(r.message), { status: r.code === "REWORK_EXCEEDS" ? 409 : 422, code: r.code });
        const [updated] = await tx
          .update(productionBatchesTable)
          .set({ acceptedQty: r.accepted, reworkQty: r.rework, scrapQty: r.scrap, ...(reasonText && Number(data.scrapQty) > 0 ? { scrapReason: reasonText } : {}) })
          .where(eq(productionBatchesTable.id, id))
          .returning();
        const [row] = await tx
          .insert(productionReworkResolutionsTable)
          .values({ batchId: id, acceptedQty: data.acceptedQty, scrapQty: data.scrapQty, reason: reasonText, resolvedBy: req.user!.userId })
          .returning();
        if (scrapReason) {
          await tx.insert(productionScrapEntriesTable).values({ batchId: id, workflowOrderId: batch.workflowOrderId, source: "rework", qty: data.scrapQty, reasonCode: scrapReason.code, note: data.reason?.trim() || null, recordedBy: req.user!.userId });
        }
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.rework.resolve", resourceType: "production_batch", resourceId: id, beforeData: { acceptedQty: batch.acceptedQty, reworkQty: batch.reworkQty, scrapQty: batch.scrapQty }, afterData: { acceptedQty: updated!.acceptedQty, reworkQty: updated!.reworkQty, scrapQty: updated!.scrapQty, resolvedAccepted: data.acceptedQty, resolvedScrap: data.scrapQty, scrapReasonCode: scrapReason?.code ?? null }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return { batch: updated, resolution: row };
      });
      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  },
);

// T2-S5 (ADR 0084): كتالوج أسباب الهالك (قابل للتعديل، بدون مسح: الإيقاف بس) + باريتو الهالك حسب السبب.
router.get(
  "/production-execution/scrap-reasons",
  requireAuth,
  requirePermission("productionWorkflow.view"),
  async (_req, res, next) => {
    try {
      res.json({ data: await db.select().from(productionScrapReasonsTable).orderBy(asc(productionScrapReasonsTable.sortOrder), asc(productionScrapReasonsTable.id)) });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/production-execution/scrap-reasons",
  requireAuth,
  requireRole(...MANAGE_SCRAP_REASON_ROLES),
  async (req, res, next) => {
    try {
      const data = createScrapReasonSchema.parse(req.body);
      const [dup] = await db.select({ id: productionScrapReasonsTable.id }).from(productionScrapReasonsTable).where(eq(productionScrapReasonsTable.code, data.code)).limit(1);
      if (dup) throw Object.assign(new Error("الكود ده موجود قبل كده"), { status: 409, code: "SCRAP_REASON_DUPLICATE" });
      const [row] = await db.insert(productionScrapReasonsTable).values({ code: data.code, label: data.label, sortOrder: data.sortOrder ?? 500 }).returning();
      await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.scrap_reason.create", resourceType: "production_scrap_reason", resourceId: row!.id, afterData: { code: row!.code, label: row!.label }, ipAddress: req.ip, userAgent: req.get("user-agent") });
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/production-execution/scrap-reasons/:id",
  requireAuth,
  requireRole(...MANAGE_SCRAP_REASON_ROLES),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = updateScrapReasonSchema.parse(req.body);
      const [before] = await db.select().from(productionScrapReasonsTable).where(eq(productionScrapReasonsTable.id, id)).limit(1);
      if (!before) throw Object.assign(new Error("السبب غير موجود"), { status: 404 });
      if (before.code === "other" && data.active === false) throw Object.assign(new Error("سبب «أخرى» لازم يفضل شغّال (ملاذ أخير)"), { status: 409, code: "SCRAP_REASON_OTHER_LOCKED" });
      const [row] = await db.update(productionScrapReasonsTable).set(data).where(eq(productionScrapReasonsTable.id, id)).returning();
      await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.scrap_reason.update", resourceType: "production_scrap_reason", resourceId: id, beforeData: { label: before.label, active: before.active, sortOrder: before.sortOrder }, afterData: data, ipAddress: req.ip, userAgent: req.get("user-agent") });
      res.json({ data: row });
    } catch (err) {
      next(err);
    }
  },
);

const paretoQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  orderId: z.coerce.number().int().positive().optional(),
});
router.get(
  "/production-execution/scrap-pareto",
  requireAuth,
  requirePermission("productionWorkflow.view"),
  async (req, res, next) => {
    try {
      const q = paretoQuerySchema.parse(req.query);
      const conds = [
        ...(q.from ? [gte(productionScrapEntriesTable.createdAt, new Date(`${q.from}T00:00:00+02:00`))] : []),
        ...(q.to ? [lte(productionScrapEntriesTable.createdAt, new Date(`${q.to}T23:59:59.999+02:00`))] : []),
        ...(q.orderId ? [eq(productionScrapEntriesTable.workflowOrderId, q.orderId)] : []),
      ];
      const [entries, reasons] = await Promise.all([
        db.select({ reasonCode: productionScrapEntriesTable.reasonCode, qty: productionScrapEntriesTable.qty }).from(productionScrapEntriesTable).where(conds.length ? and(...conds) : undefined),
        db.select({ code: productionScrapReasonsTable.code, label: productionScrapReasonsTable.label }).from(productionScrapReasonsTable),
      ]);
      res.json(buildPareto(entries, new Map(reasons.map((r) => [r.code, r.label]))));
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/production-execution/batches/:id/rework-resolutions",
  requireAuth,
  requirePermission("productionWorkflow.view"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const rows = await db.select().from(productionReworkResolutionsTable).where(eq(productionReworkResolutionsTable.batchId, id)).orderBy(desc(productionReworkResolutionsTable.createdAt));
      res.json({ data: rows });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/production-execution/batches/:id/close",
  requireAuth,
  requirePermission("productionWorkflow.execute"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const closed = await db.transaction(async (tx) => {
        const [batch] = await tx
          .select()
          .from(productionBatchesTable)
          .where(eq(productionBatchesTable.id, id))
          .limit(1)
          .for("update");
        if (!batch) {
          throw Object.assign(new Error("دفعة الإنتاج غير موجودة"), { status: 404 });
        }
        if (batch.status === "completed") {
          throw Object.assign(new Error("الدفعة مقفولة بالفعل"), { status: 409 });
        }
        if (Number(batch.producedQty) <= 0) {
          throw Object.assign(new Error("لا يمكن قفل دفعة لم يُسجَّل عليها إنتاج"), { status: 400 });
        }
        // T2-S6 (ADR 0085): عدم مطابقة مفتوحة على الدفعة تمنع القفل
        await assertNoOpenNcrOnBatch(tx, batch.workflowOrderId, batch.id);
        validateBatchQuantities({
          producedQty: Number(batch.producedQty),
          acceptedQty: Number(batch.acceptedQty),
          reworkQty: Number(batch.reworkQty),
          scrapQty: Number(batch.scrapQty),
          plannedQty: Number(batch.plannedQty),
          closing: true,
        });
        const [row] = await tx
          .update(productionBatchesTable)
          .set({ status: "completed", completedAt: new Date() })
          .where(eq(productionBatchesTable.id, id))
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.batch.close", resourceType: "production_batch", resourceId: id, beforeData: { status: batch.status, producedQty: batch.producedQty, acceptedQty: batch.acceptedQty, reworkQty: batch.reworkQty, scrapQty: batch.scrapQty }, afterData: { status: "completed" }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return row;
      });
      res.json({ data: closed });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/production-execution/batches/:id/downtimes",
  requireAuth,
  requireRole(...productionRoles),
  async (req, res, next) => {
    try {
      const batchId = parseIdParam(req.params.id, res);
      if (batchId === null) return;
      const data = createDowntimeSchema.parse(req.body);
      const [batch] = await db
        .select()
        .from(productionBatchesTable)
        .where(eq(productionBatchesTable.id, batchId))
        .limit(1);
      if (!batch) {
        res.status(404).json({ error: { message: "دفعة الإنتاج غير موجودة" } });
        return;
      }
      const [created] = await db
        .insert(productionDowntimesTable)
        .values({
          ...data,
          batchId,
          workflowOrderId: batch.workflowOrderId,
          recordedBy: req.user!.userId,
          startedAt: data.startedAt ? new Date(data.startedAt) : null,
          // التسجيل اليدوي دايمًا مقفول: لو اتحدد البداية بس، النهاية = البداية + الدقايق (مفيش توقف مفتوح بالغلط)
          endedAt: data.endedAt ? new Date(data.endedAt) : data.startedAt ? new Date(new Date(data.startedAt).getTime() + data.minutes * 60000) : null,
        })
        .returning();
      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/production-execution/batches/:id/downtimes",
  requireAuth,
  requireRole(...productionRoles),
  async (req, res, next) => {
    try {
      const batchId = parseIdParam(req.params.id, res);
      if (batchId === null) return;
      res.json({
        data: await db
          .select()
          .from(productionDowntimesTable)
          .where(eq(productionDowntimesTable.batchId, batchId))
          .orderBy(desc(productionDowntimesTable.createdAt)),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/production-execution/ncrs",
  requireAuth,
  requireRole(...productionRoles),
  async (req, res, next) => {
    try {
      const data = createNcrSchema.parse(req.body);
      const created = await db.transaction(async (tx) => {
        // أمر الإنتاج لازم يكون موجود؛ من غيره كان بيطلع خطأ قاعدة بيانات (500) بدل رسالة مفهومة.
        const [order] = await tx
          .select({ id: productionWorkflowOrdersTable.id })
          .from(productionWorkflowOrdersTable)
          .where(eq(productionWorkflowOrdersTable.id, data.workflowOrderId))
          .limit(1);
        if (!order) throw Object.assign(new Error("أمر الإنتاج غير موجود"), { status: 404, code: "WORKFLOW_ORDER_NOT_FOUND" });
        const ncrNumber = await nextPhase0Number(tx, "production_ncr");
        const [record] = await tx
          .insert(productionNcrsTable)
          .values({
            ...data,
            ncrNumber,
            createdBy: req.user!.userId,
          })
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.ncr.open", resourceType: "production_ncr", resourceId: record!.id, afterData: { ncrNumber, workflowOrderId: data.workflowOrderId, defectCode: data.defectCode, affectedQty: data.affectedQty, disposition: data.disposition ?? null }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return record;
      });
      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/production-execution/ncrs",
  requireAuth,
  requireRole(...productionRoles),
  async (_req, res, next) => {
    try {
      // رقم الأمر واسم المنتج جنب كل حالة، عشان المستخدم ما يدوّرش على رقم داخلي.
      const rows = await db
        .select({
          ncr: productionNcrsTable,
          orderNumber: productionWorkflowOrdersTable.orderNumber,
          productName: productionWorkflowOrdersTable.productName,
        })
        .from(productionNcrsTable)
        .leftJoin(productionWorkflowOrdersTable, eq(productionNcrsTable.workflowOrderId, productionWorkflowOrdersTable.id))
        .orderBy(desc(productionNcrsTable.createdAt));
      res.json({ data: rows.map(({ ncr, orderNumber, productName }) => ({ ...ncr, orderNumber, productName })) });
    } catch (err) {
      next(err);
    }
  },
);

// قفل حالة عدم مطابقة: لازم سبب جذري وإجراء تصحيحي، ومعاهم قيد تدقيق في نفس المعاملة.
router.patch(
  "/production-execution/ncrs/:id/close",
  requireAuth,
  requireRole(...NCR_CLOSE_ROLES),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const body = closeNcrSchema.parse(req.body);
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(productionNcrsTable).where(eq(productionNcrsTable.id, id)).for("update").limit(1);
        if (!row) throw Object.assign(new Error("حالة عدم المطابقة غير موجودة"), { status: 404, code: "NCR_NOT_FOUND" });
        const check = checkNcrClose({ status: row.status, rootCause: body.rootCause, correctiveAction: body.correctiveAction });
        if (!check.ok) throw Object.assign(new Error(check.message), { status: check.code === "ALREADY_CLOSED" ? 409 : 400, code: check.code });
        const [result] = await tx
          .update(productionNcrsTable)
          .set({ status: "closed", rootCause: check.rootCause, correctiveAction: check.correctiveAction, disposition: body.disposition ?? row.disposition, closedBy: req.user!.userId, closedAt: new Date() })
          .where(eq(productionNcrsTable.id, id))
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "production.ncr.close", resourceType: "production_ncr", resourceId: id, beforeData: { status: row.status, disposition: row.disposition }, afterData: { status: "closed", disposition: result!.disposition, rootCause: check.rootCause, correctiveAction: check.correctiveAction }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return result!;
      });
      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/production-execution/traceability",
  requireAuth,
  requireRole(...productionRoles),
  async (req, res, next) => {
    try {
      const data = createTraceabilitySchema.parse(req.body);
      const [created] = await db
        .insert(productionTraceabilityTable)
        .values({
          ...data,
          recordedBy: req.user!.userId,
        })
        .returning();
      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/production-execution/traceability/:lotNumber",
  requireAuth,
  requireRole(...productionRoles),
  async (req, res, next) => {
    try {
      // رقم أمر الإنتاج جنب كل سجل بدل رقم داخلي.
      const rows = await db
        .select({ trace: productionTraceabilityTable, orderNumber: productionWorkflowOrdersTable.orderNumber })
        .from(productionTraceabilityTable)
        .leftJoin(productionWorkflowOrdersTable, eq(productionTraceabilityTable.workflowOrderId, productionWorkflowOrdersTable.id))
        .where(eq(productionTraceabilityTable.lotNumber, String(req.params.lotNumber)))
        .orderBy(desc(productionTraceabilityTable.createdAt));
      res.json({ data: rows.map(({ trace, orderNumber }) => ({ ...trace, orderNumber })) });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
