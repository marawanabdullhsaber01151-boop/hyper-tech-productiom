// lesson:L28
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ncrGateError } from "./lib/productionQualityCore";

const n = (ncrNumber: string, batchId: number | null, status = "open") => ({ ncrNumber, batchId, status });

describe("ncrGateError — عدم مطابقة مفتوحة تمنع القفل والاكتمال (L28)", () => {
  it("قفل دفعة: NCR مفتوحة على نفس الدفعة تمنع، وعلى دفعة تانية أو الأمر ككل لا", () => {
    expect(ncrGateError([n("NCR-1", 5)], { batchId: 5 })).toMatchObject({ code: "NCR_OPEN_ON_BATCH", ncrNumbers: ["NCR-1"] });
    expect(ncrGateError([n("NCR-1", 6), n("NCR-2", null)], { batchId: 5 })).toBeNull();
  });
  it("المقفولة ما بتمنعش", () => {
    expect(ncrGateError([n("NCR-1", 5, "closed")], { batchId: 5 })).toBeNull();
    expect(ncrGateError([n("NCR-1", null, "closed")], {})).toBeNull();
  });
  it("اكتمال الأمر: أي NCR مفتوحة (على دفعة أو على الأمر) تمنع", () => {
    expect(ncrGateError([n("NCR-1", 6)], {})?.code).toBe("NCR_OPEN_ON_ORDER");
    expect(ncrGateError([n("NCR-2", null)], {})?.code).toBe("NCR_OPEN_ON_ORDER");
    expect(ncrGateError([], {})).toBeNull();
  });
  it("الرسالة بتعرض أول 3 أرقام وعدد الباقي", () => {
    const r = ncrGateError([n("A", 1), n("B", 1), n("C", 1), n("D", 1), n("E", 1)], { batchId: 1 })!;
    expect(r.message).toContain("A، B، C و2 كمان");
    expect(r.ncrNumbers).toHaveLength(5);
  });
  it("حراسة الكود: قفل الدفعة واكتمال الأمر (مساران) بيعدّوا على نفس البوابة", () => {
    expect(readFileSync("src/routes/production-execution.ts", "utf8")).toContain("assertNoOpenNcrOnBatch(tx, batch.workflowOrderId, batch.id)");
    const gate = readFileSync("src/lib/orderBatchGate.ts", "utf8");
    expect(gate).toContain("ncrGateError(await openNcrsOfOrder(tx, orderId), {})");
    expect(gate).toContain('ne(productionNcrsTable.status, "closed")');
    expect(readFileSync("src/routes/production-workflow.ts", "utf8")).toContain("assertBatchesReadyForCompletion(tx, id)");
    expect(readFileSync("src/lib/production-lifecycle-transition.ts", "utf8")).toContain("assertBatchesReadyForCompletion(tx, input.orderId)");
  });
});
