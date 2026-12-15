// lesson:L9 — الإلغاء المتأخر لا يضرب الحالة النهائية، ومسار التسليم والفاتورة والهجرة متوافقين مع السياسة.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const portal = readFileSync("src/routes/portal.ts", "utf8");
const handler = portal.slice(portal.indexOf('"/portal/orders/:id/cancel"'));
const pw = readFileSync("src/routes/production-workflow.ts", "utf8");
const mig = readFileSync("migrations/0123_customer_late_cancel.sql", "utf8");
const health = readFileSync("src/lib/systemHealth.ts", "utf8");

describe("L9: معالج الإلغاء في البوابة", () => {
  it("الإلغاء المتأخر بيكتب علامة العميل مش workflowStatus", () => {
    expect(handler).toMatch(/late\s*\?\s*await tx[\s\S]*?customerCancelledAt: cancelledAt/);
    const lateBranch = handler.slice(handler.indexOf("customerCancelledAt: cancelledAt"), handler.indexOf('workflowStatus: "cancelled"'));
    expect(lateBranch).not.toMatch(/\bworkflowStatus\s*:/);
  });
  it("بيمنع تكرار الإلغاء وبيلغي الفاتورة في نفس المعاملة", () => {
    expect(handler).toMatch(/isCustomerCancelled\(order\)/);
    expect(handler).toMatch(/cancelInvoiceForSalesOrder\(tx, order\.salesOrderId/);
  });
  it("العميل بيشوف الصنف الملغي منه ملغي", () => {
    expect(portal).toMatch(/raw\.customerCancelledAt \? \{ \.\.\.raw, workflowStatus: "cancelled"/);
  });
});

describe("L9: التسليم", () => {
  it("deliver بيفحص قبل وجوه المعاملة", () => {
    expect((pw.match(/lateCancelDeliveryViolation\(/g) ?? []).length).toBe(2);
  });
  it("استلام المخزن بيكتب تفاصيل الأمر الملغي على حركة المخزون", () => {
    expect(pw).toMatch(/isCustomerCancelled\(locked\) \? lateCancelStockNote\(locked\)/);
  });
});

describe("L9: الهجرة والفحوص", () => {
  it("أعمدة وقيد المخزن بس وسجل فاتورة ثابت", () => {
    expect(mig).toMatch(/customer_cancelled_at/);
    expect(mig).toMatch(/pwo_customer_cancel_warehouse_only/);
    expect(mig).toMatch(/sic_immutable/);
    expect(mig).toMatch(/BEFORE UPDATE OR DELETE ON "sales_invoice_cancellations"/);
  });
  it("فحصا الصحة موجودان", () => {
    expect(health).toContain('id: "customer_cancelled_to_customer"');
    expect(health).toContain('id: "customer_cancelled_invoice_live"');
  });
});
