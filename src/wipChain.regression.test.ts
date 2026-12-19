// lesson:L15 — ربط أمر الوسيط بالأمر الأصل + الخصم من اللي اتطلب فعلًا (ADR 0072)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L15 wip order chain", () => {
  const wf = read("./routes/production-workflow.ts");
  const internal = wf.slice(wf.indexOf('"/production-workflow/internal"'), wf.indexOf("// GET /production-workflow/:id\n"));
  const check = wf.slice(wf.indexOf('"/production-workflow/:id/materials-check"'), wf.indexOf("// PATCH /production-workflow/:id/warehouse-action"));

  it("الأمر الأصل بيتفحص جوه المعاملة بقفل مشاركة قبل الإدخال، وبيتخزن، وبيتسجّل في التدقيق", () => {
    expect(internal).toContain("data.forOrderId");
    expect(internal).toContain('.for("share")');
    expect(internal).toContain("parentLinkError(");
    expect(internal.indexOf("parentLinkError(")).toBeLessThan(internal.indexOf(".insert(productionWorkflowOrdersTable)"));
    expect(internal).toContain("parentOrderId: data.forOrderId ?? null");
    expect(internal).toContain("parentOrderId: inserted.parentOrderId");
  });

  it("فحص الخامات بيخصم أوامر الوسيط المفتوحة لنفس الأمر ونفس الوصفة ويرجّع الصافي", () => {
    expect(check).toContain("eq(productionWorkflowOrdersTable.parentOrderId, id)");
    expect(check).toContain("notInArray(productionWorkflowOrdersTable.workflowStatus, [...WIP_ORDER_DONE_STATUSES])");
    expect(check).toContain("netWipNeed(");
    expect(check).toContain("openOrders: kids");
  });

  it("الهجرة 0129: الابن وسيط داخلي بس، مش نفسه، فهرس جزئي، والأصل RESTRICT", () => {
    const m = read("../migrations/0129_production_order_parent_link.sql");
    expect(m).toContain("ON DELETE RESTRICT");
    expect(m).toContain(`"order_kind" = 'internal_wip'`);
    expect(m).toContain(`"parent_order_id" <> "id"`);
    expect(m).toContain("WHERE \"parent_order_id\" IS NOT NULL");
  });

  it("الواجهة بتبعت الرابط الحقيقي وبتعرض اللي جاري", () => {
    expect(read("../web/src/staff/ProductionInternalOrder.tsx")).toContain("forOrderId: initial?.forOrderId");
    const mat = read("../web/src/staff/ProductionMaterials.tsx");
    expect(mat).toContain("forOrderId: row.id");
    expect(mat).toContain("wipCovered(m)");
  });

  it("فحص الصحة موجود وبيستخدم نفس حالات الإقفال", () => {
    const h = read("./lib/systemHealth.ts");
    const block = h.slice(h.indexOf('id: "wip_child_parent_cancelled"'));
    expect(block).toContain("p.workflow_status = 'cancelled'");
    for (const s of ["delivered_warehouse", "delivered_customer", "cancelled", "closed", "corrected"]) expect(block.slice(0, 1200)).toContain(`'${s}'`);
  });
});
