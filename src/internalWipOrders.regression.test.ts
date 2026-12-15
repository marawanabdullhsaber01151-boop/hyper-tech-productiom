// lesson:L1
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("W6: أوامر الإنتاج الداخلية للمنتجات الوسيطة", () => {
  const mig = read("migrations/0120_internal_wip_orders.sql");
  const wf = read("src/routes/production-workflow.ts");
  const portal = read("src/routes/portal.ts");
  const req = read("src/routes/production-requests.ts");
  const schema = read("src/db/schema/production-workflow.ts");

  it("الهجرة: عمود النوع وقيد الشكل (مالوش عميل ولا أمر بيع ولا تسليم للعميل) وفهرس وتراجع", () => {
    expect(mig).toContain("ADD COLUMN IF NOT EXISTS \"order_kind\" text NOT NULL DEFAULT 'customer'");
    expect(mig).toContain("CHECK (\"order_kind\" IN ('customer', 'internal_wip'))");
    expect(mig).toMatch(/production_wf_internal_wip_shape[\s\S]*portal_customer_id" IS NULL AND "sales_order_id" IS NULL AND "delivery_type" IS DISTINCT FROM 'customer'/);
    expect(mig).toContain("production_wf_order_kind_idx");
    expect(mig).toContain("Rollback");
    expect(schema).toContain('orderKind: text("order_kind").notNull().default("customer")');
  });
  it("كل مسار بوابة بيقرا وصفة أو بيكتبها بيستبعد الوسيط (كتالوج، تفاصيل، سلة، أمنيات، طلب)", () => {
    expect(portal.split("recipeSellableToCustomer()").length - 1).toBe(5);
  });
  it("أمر العميل مابيتعملش لوصفة وسيط، والأمر الداخلي لوصفة وسيط بس", () => {
    expect(wf).toContain("RECIPE_NOT_FOR_CUSTOMER");
    expect(wf).toContain("RECIPE_NOT_WIP");
    expect(wf).toMatch(/"\/production-workflow\/internal",\s*requireAuth,\s*requireRole\(\.\.\.WIP_ORDER_CREATE_ROLES\)/);
  });
  it("المسارات الثابتة قبل /:id", () => {
    const i = wf.indexOf('"/production-workflow/internal"');
    const r = wf.indexOf('"/production-workflow/recipes"');
    const first = wf.indexOf('router.get(\n  "/production-workflow/:id",');
    expect(i).toBeGreaterThan(0);
    expect(r).toBeGreaterThan(0);
    expect(i).toBeLessThan(first);
    expect(r).toBeLessThan(first);
  });
  it("التسليم: الأمر الداخلي للمخزن بس قبل أي انتقال", () => {
    const g = wf.indexOf("INTERNAL_ORDER_WAREHOUSE_ONLY");
    const t = wf.indexOf('"delivery_pending_customer"\n        : "delivery_pending_warehouse"');
    expect(g).toBeGreaterThan(0);
    expect(g).toBeLessThan(t);
  });
  it("طلب الإنتاج لوصفة وسيط بيتحوّل لأمر داخلي", () => {
    expect(req).toContain('kindRow?.itemType === WIP_ITEM_TYPE ? "internal_wip" : "customer"');
    expect(req).toMatch(/workflowStatus: "awaiting_operations_claim",\s*orderKind,/);
  });
  it("W7: ترقيم WPO- منفصل، والتسليم بيدخّل الناتج مخزن الوسيط تلقائي", () => {
    const mig = read("migrations/0121_wip_numbering.sql");
    expect(mig).toContain("'wip_production_order'");
    expect(mig).toContain("'WPO-'");
    expect(wf).toContain('nextPhase0Number(tx, "wip_production_order")');
    expect(wf).toContain("on conflict (sequence_key) do nothing");
    expect(read("src/lib/wipItems.ts")).toContain("WIP_ITEM_CODE_TAKEN");
    expect(req).toContain('orderKind === "internal_wip" ? await generateInternalOrderNumber(tx)');
    expect(wf).toContain('locked.orderKind === "internal_wip" ? await wipInventoryItemForRecipe(tx, locked.bomRecipeId)');
    expect(wf).toContain("internalItemId !== null ? true");
  });
  it("W7: نوع مصدر الأمر لازم يكون من القيد المسموح في القاعدة (أمر داخلي بنوع مصدر جديد كان بيقع وقت الإدخال)", () => {
    const allowed = [...read("migrations/0056_phase2_lifecycle_controls.sql").matchAll(/'([a-z_]+)',?\s*(?=\n|\))/g)].map((m) => m[1]);
    expect(allowed).toContain("direct_workflow");
    const used = new Set<string>();
    for (const f of ["src/routes/production-workflow.ts", "src/routes/production-requests.ts", "src/routes/portal.ts", "src/routes/production-lifecycle.ts"]) {
      for (const m of read(f).matchAll(/canonicalSourceType: "([a-z_]+)"/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThan(0);
    for (const u of used) expect(allowed, `نوع المصدر ${u}`).toContain(u);
  });
});
