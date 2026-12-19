// lesson:L14 — مسار تحديد الطول + فهرس المكوّنات + فحوص الصحة (ADR 0071)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L14 order length route", () => {
  const wf = read("./routes/production-workflow.ts");
  const route = wf.slice(wf.indexOf('"/production-workflow/:id/length"'), wf.indexOf('"/production-workflow/:id/receive"'));

  it("المسار متحصّن: دور + قفل صف + حالات مبكرة بس + تدقيق قبل/بعد", () => {
    expect(route).toContain("requireRole(");
    expect(route).toContain('.for("update")');
    expect(route).toContain("LENGTH_EDITABLE_STATUSES");
    expect(route).toContain("production.order.length_set");
    expect(route).toContain("beforeData");
    expect(route).toContain("afterData");
  });

  it("بيعيد تجميد التكلفة بالطول الجديد وما بيلمسش لقطة المنتج (hash)", () => {
    expect(route).toContain("freezeOrderExplosion(tx, order.bomRecipeId");
    expect(route).toContain("frozenCostPiasters: frozen.costPiasters");
    expect(route).not.toContain("bomSnapshot");
    expect(route).not.toContain("snapshotHash");
  });

  it("حالات التعديل في السيرفر = حالات الواجهة (نفس القايمة)", () => {
    const server = /LENGTH_EDITABLE_STATUSES = new Set\(\[([^\]]*)\]\)/.exec(wf)![1]!.match(/"[a-z_]+"/g)!.join(",");
    const web = /LENGTH_EDIT_STATUSES = \[([^\]]*)\]/.exec(read("../web/src/staff/orderRules.ts"))![1]!.match(/"[a-z_]+"/g)!.join(",");
    expect(web).toBe(server);
  });

  it("الاستلام بيشترط status = claimed وحالات التعديل تغطّيها", () => {
    expect(wf).toMatch(/LENGTH_EDITABLE_STATUSES = new Set\(\[[^\]]*"claimed"/);
  });

  it("الواجهة بتنادي المسار", () => {
    expect(read("../web/src/staff/ProductionOrders.tsx")).toContain("/length`, { lengthM");
  });

  it("فهرس مكوّنات الوصفة بالوصفة (الـFK كان من غير فهرس)", () => {
    const m = read("../migrations/0128_bom_items_recipe_index.sql");
    expect(m).toMatch(/CREATE INDEX IF NOT EXISTS "bom_recipe_items_recipe_idx" ON "bom_recipe_items" \("recipe_id"\)/);
  });

  it("فحصا صحة الأوامر من غير طول والتكلفة المجمّدة الناقصة متسجّلين", () => {
    const h = read("./lib/systemHealth.ts");
    expect(h).toContain('id: "orders_length_missing"');
    expect(h).toContain('id: "orders_frozen_cost_unavailable"');
    expect(h).toMatch(/length_m IS NULL/);
    expect(h).toMatch(/frozen_cost_piasters IS NULL/);
  });
});
