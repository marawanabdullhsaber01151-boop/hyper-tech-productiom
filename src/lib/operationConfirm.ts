import { eq } from "drizzle-orm";
import type { db } from "../db";
import {
  productionBatchesTable,
  productionOperationConfirmationsTable,
  productionScrapEntriesTable,
  productionScrapReasonsTable,
} from "../db/schema";
import { writeAuditEvent } from "./governance";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** T2-S5: كود سبب الهالك لازم يكون موجود ومفعّل في الكتالوج. */
export async function requireScrapReason(tx: Tx, code: string | null | undefined) {
  const c = (code ?? "").trim();
  if (!c) throw Object.assign(new Error("اختار سبب الهالك"), { status: 422, code: "SCRAP_REASON_REQUIRED" });
  const [r] = await tx.select().from(productionScrapReasonsTable).where(eq(productionScrapReasonsTable.code, c)).limit(1);
  if (!r || !r.active) throw Object.assign(new Error("سبب الهالك غير موجود أو موقوف"), { status: 422, code: "SCRAP_REASON_INVALID" });
  return r;
}

export interface ConfirmData {
  operationNo: number;
  machineId?: number | null;
  shiftCode?: string | null;
  goodQty: string;
  scrapQty: string;
  reworkQty: string;
  notes?: string | null;
}
export interface Actor { userId: number; username: string; ip?: string; userAgent?: string }

/**
 * تسجيل تأكيد عملية على دفعة (مصدر واحد للمسارين: تأكيد الدفعة المباشر وإنهاء كارت التشغيل — ADR 0086).
 * بيقفل صف الدفعة، يكتب التأكيد وسجل الهالك بسببه، ويحدّث أرقام الدفعة في نفس المعاملة.
 */
export async function recordOperationConfirmation(tx: Tx, batchId: number, data: ConfirmData, scrapReasonCode: string | null | undefined, actor: Actor) {
  // قفل صف الدفعة: تأكيدان متزامنان كانا بيقروا نفس الأرقام ويكتبوا فوق بعض (lost update).
  const [batch] = await tx.select().from(productionBatchesTable).where(eq(productionBatchesTable.id, batchId)).limit(1).for("update");
  if (!batch) throw Object.assign(new Error("دفعة الإنتاج غير موجودة"), { status: 404 });
  if (batch.status === "completed") throw Object.assign(new Error("الدفعة مقفولة ولا يمكن تأكيد عمليات عليها"), { status: 409 });
  const scrapReason = Number(data.scrapQty) > 0 ? await requireScrapReason(tx, scrapReasonCode) : null;
  const [created] = await tx
    .insert(productionOperationConfirmationsTable)
    .values({ ...data, batchId: batch.id, workflowOrderId: batch.workflowOrderId, recordedBy: actor.userId })
    .returning();
  if (scrapReason) {
    await tx.insert(productionScrapEntriesTable).values({ batchId: batch.id, workflowOrderId: batch.workflowOrderId, source: "confirmation", qty: data.scrapQty, reasonCode: scrapReason.code, note: data.notes?.trim() || null, recordedBy: actor.userId });
  }
  const produced = Number(batch.producedQty) + Number(data.goodQty) + Number(data.scrapQty) + Number(data.reworkQty);
  const [updated] = await tx
    .update(productionBatchesTable)
    .set({
      producedQty: String(produced),
      acceptedQty: String(Number(batch.acceptedQty) + Number(data.goodQty)),
      scrapQty: String(Number(batch.scrapQty) + Number(data.scrapQty)),
      reworkQty: String(Number(batch.reworkQty) + Number(data.reworkQty)),
      startedAt: batch.startedAt ?? new Date(),
      status: "in_progress",
    })
    .where(eq(productionBatchesTable.id, batchId))
    .returning();
  await writeAuditEvent({ actorUserId: actor.userId, actorName: actor.username, actionKey: "production.operation.confirm", resourceType: "production_batch", resourceId: batchId, beforeData: { producedQty: batch.producedQty, acceptedQty: batch.acceptedQty, reworkQty: batch.reworkQty, scrapQty: batch.scrapQty }, afterData: { operationNo: data.operationNo, goodQty: data.goodQty, scrapQty: data.scrapQty, reworkQty: data.reworkQty, scrapReasonCode: scrapReason?.code ?? null }, ipAddress: actor.ip, userAgent: actor.userAgent, executor: tx });
  return { confirmation: created!, batch: updated! };
}
