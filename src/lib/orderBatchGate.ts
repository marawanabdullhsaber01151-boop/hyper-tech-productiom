import { eq } from "drizzle-orm";
import { productionBatchesTable } from "../db/schema";
import { batchGateError } from "./executionLinkCore";

type Tx = { select: (...args: any[]) => any };

/** بوابة موحّدة (ADR 0073): نفس القاعدة لـ quality-done والمسار العام /transition. */
export async function assertBatchesReadyForCompletion(tx: Tx, orderId: number): Promise<void> {
  const rows = await tx
    .select({ status: productionBatchesTable.status, producedQty: productionBatchesTable.producedQty })
    .from(productionBatchesTable)
    .where(eq(productionBatchesTable.workflowOrderId, orderId));
  const err = batchGateError(rows);
  if (err) throw Object.assign(new Error(err.message), { status: 409, code: err.code });
}
