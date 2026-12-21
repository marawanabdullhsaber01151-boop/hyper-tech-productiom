// lesson:L16 — ربط التنفيذ بالتسليم: كمية فعلية عند الاستلام + دفعة مقفولة قبل الاكتمال (ADR 0073)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L16 execution link", () => {
  const wf = read("./routes/production-workflow.ts");
  const confirm = wf.slice(wf.indexOf('"/production-workflow/:id/confirm-delivery"'));
  const quality = wf.slice(wf.indexOf('"/production-workflow/:id/quality-done"'), wf.indexOf('"/production-workflow/:id/quality-done"') + 6000);

  it("المخزون بيدخل بالكمية المستلمة فعلًا مش كمية الأمر، وبتتسجّل مع السبب", () => {
    const stockIn = confirm.slice(confirm.indexOf("applyStockMovement(tx"), confirm.indexOf("applyStockMovement(tx") + 400);
    expect(stockIn).toContain("qty: receivedQtyStr!");
    expect(stockIn).not.toContain("qty: locked.qty");
    expect(confirm).toContain("assessReceipt(");
    expect(confirm).toContain("deliveredQty: receivedQtyStr");
    expect(confirm).toContain("deliveryVarianceReason: receipt.reason");
    expect(confirm.indexOf("assessReceipt(")).toBeLessThan(confirm.indexOf("applyStockMovement(tx"));
  });

  it("الكمية المستلمة مطلوبة لمسار المخزن، ونسبة السماح من الإعدادات", () => {
    expect(confirm).toContain("RECEIVED_REQUIRED");
    expect(confirm).toContain("deliveryTolerancePct(await loadSettingValues(tx))");
    expect(read("./domain/settings-registry.ts")).toContain('key: "production.delivery_tolerance_pct"');
  });

  it("بوابة الدفعات موحّدة: quality-done والمسار العام بيستخدموا نفس الدالة", () => {
    expect(quality).toContain("assertBatchesReadyForCompletion(tx, id)");
    const tr = read("./lib/production-lifecycle-transition.ts");
    expect(tr).toContain('input.targetStatus === "completed"');
    expect(tr).toContain("assertBatchesReadyForCompletion(tx, input.orderId)");
    const gate = read("./lib/orderBatchGate.ts");
    expect(gate).toContain("batchGateError(");
    expect(gate).toContain("status: 409");
  });

  it("الهجرة 0130 والعمود في الـschema وفحص الصحة", () => {
    const m = read("../migrations/0130_delivery_received_qty.sql");
    expect(m).toContain('"delivered_qty" numeric(14,3)');
    expect(m).toContain('"delivery_variance_reason" text');
    expect(m).toContain("delivered_qty_pos");
    expect(read("./db/schema/production-workflow.ts")).toContain('numeric("delivered_qty"');
    expect(read("./lib/systemHealth.ts")).toContain('id: "completed_without_batch"');
  });
});
