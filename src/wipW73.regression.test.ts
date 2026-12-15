import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(p, "utf8");

describe("W7-3: الأوامر الداخلية بره بيانات العملاء والمبيعات", () => {
  it("الأمر الداخلي مالوش طلب بيع ولا عميل بوابة (قيد قاعدة بيانات)", () => {
    const m = src("migrations/0120_internal_wip_orders.sql");
    const shape = m.slice(m.indexOf("production_wf_internal_wip_shape\" CHECK"));
    expect(shape).toMatch(/sales_order_id" IS NULL/);
    expect(shape).toMatch(/portal_customer_id" IS NULL/);
  });
  it("تقرير المبيعات بيقرا من طلبات البيع بس، فالأوامر الداخلية مش داخلة فيه", () => {
    const r = src("src/routes/reports.ts");
    const sales = r.slice(r.indexOf('id === "sales"'), r.indexOf('id === "production"'));
    expect(sales).toMatch(/from\(salesOrdersTable\)/);
    expect(sales).not.toMatch(/productionWorkflowOrdersTable/);
  });
  it("تقييم الطلب في البوابة مربوط بعميل البوابة، فالأمر الداخلي مايتقيّمش", () => {
    expect(src("src/lib/orderFeedback.ts")).toMatch(/where portal_customer_id = \$\{ctx\.companyId\}/);
  });
});

describe("W7-3: فحوص صحة الوسيط", () => {
  const h = src("src/lib/systemHealth.ts");
  it("فحص فئة صنف المخزون ونوع الأمر موجودين في مجموعة المخزون", () => {
    for (const id of ["wip_category_mismatch", "wip_order_kind_mismatch"]) {
      expect(h).toMatch(new RegExp(`id: "${id}",\\s+group: "stock"`));
    }
  });
  it("الاستعلامات بتستخدم أعمدة موجودة فعلًا", () => {
    const wf = src("src/db/schema/production-workflow.ts");
    expect(wf).toMatch(/"order_kind"/);
    expect(wf).toMatch(/"bom_recipe_id"/);
    expect(wf).toMatch(/"workflow_status"/);
    expect(src("src/db/schema/inventory.ts")).toMatch(/"foundation_item_id"/);
  });
});
