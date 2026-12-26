import { and, eq, ne } from "drizzle-orm";
import { productionBatchesTable, productionNcrsTable } from "../db/schema";
import { batchGateError } from "./executionLinkCore";
import { ncrGateError } from "./productionQualityCore";

type Tx = { select: (...args: any[]) => any };

/** حالات عدم المطابقة المفتوحة على أمر (كلها) — بتتقرا تحت نفس معاملة القفل. */
async function openNcrsOfOrder(tx: Tx, orderId: number) {
  return (await tx
    .select({ ncrNumber: productionNcrsTable.ncrNumber, batchId: productionNcrsTable.batchId, status: productionNcrsTable.status })
    .from(productionNcrsTable)
    .where(and(eq(productionNcrsTable.workflowOrderId, orderId), ne(productionNcrsTable.status, "closed")))) as { ncrNumber: string; batchId: number | null; status: string }[];
}

/** T2-S6 (ADR 0085): NCR مفتوحة على الدفعة تمنع قفلها. */
export async function assertNoOpenNcrOnBatch(tx: Tx, orderId: number, batchId: number): Promise<void> {
  const err = ncrGateError(await openNcrsOfOrder(tx, orderId), { batchId });
  if (err) throw Object.assign(new Error(err.message), { status: 409, code: err.code });
}

/** بوابة موحّدة (ADR 0073 + 0085): نفس القاعدة لـ quality-done والمسار العام /transition. */
export async function assertBatchesReadyForCompletion(tx: Tx, orderId: number): Promise<void> {
  const rows = await tx
    .select({ status: productionBatchesTable.status, producedQty: productionBatchesTable.producedQty })
    .from(productionBatchesTable)
    .where(eq(productionBatchesTable.workflowOrderId, orderId));
  const err = batchGateError(rows);
  if (err) throw Object.assign(new Error(err.message), { status: 409, code: err.code });
  const ncr = ncrGateError(await openNcrsOfOrder(tx, orderId), {});
  if (ncr) throw Object.assign(new Error(ncr.message), { status: 409, code: ncr.code });
}
