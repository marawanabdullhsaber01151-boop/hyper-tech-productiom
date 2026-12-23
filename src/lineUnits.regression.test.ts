// lesson:L18 — وحدة سطر الوصفة ≠ وحدة المخزون: لازم تحويل قبل أي مقارنة/صرف/تكلفة (ADR 0075)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L18 line unit → stock unit", () => {
  it("حساب الخامات المطلوبة بيحوّل لوحدة المخزون ويمنع الصرف لو مفيش تحويل", () => {
    const m = read("./lib/materials.ts");
    expect(m).toContain("lineToStock(unitCtx, i.inventoryItemId, i.unit, need.gross)");
    expect(m).toContain("unitUnresolved: true");
    expect(m).toContain("stock.ok && availableQty >= requestedQty");
  });

  it("التخطيط وعمليات التشغيل والتكلفة كلهم بيحوّلوا (6 خانات للكميات الصغيرة)", () => {
    expect(read("./routes/planning.ts")).toContain("lineToStock(unitCtx, i.inventoryItemId, i.unit, i.qty, 6)");
    expect(read("./routes/operations-control.ts")).toContain('code: "LINE_UNIT_UNRESOLVED"');
    expect(read("./lib/bomGraph.ts")).toContain("stockPerLine(unitCtx, it.inventoryItemId, it.unit)");
  });

  it("حفظ سطر بوحدة مالهاش تحويل مرفوض 422 بقائمة الوحدات المتاحة", () => {
    const b = read("./routes/bom.ts");
    expect(b).toContain('code: "LINE_UNIT_UNRESOLVED"');
    expect(b).toContain("assertLineUnitsResolvable(tx, [{ inventoryItemId: data.inventoryItemId");
    expect(b).toContain("unitOptionsFor(ctxs.get(i.id))");
  });

  it("التحويلات الموقوفة ما بتدخلش الحساب، والنواة من غير فاصلة عائمة", () => {
    expect(read("./lib/lineUnits.ts")).toContain("eq(foundationUnitConversionsTable.active, true)");
    expect(read("./lib/unitConversionCore.ts")).not.toMatch(/parseFloat|Number\(/);
  });

  it("فحص صحة النظام بيكشف سطور وحداتها مالهاش تحويل", () => {
    const h = read("./lib/systemHealth.ts");
    expect(h).toContain('id: "recipe_line_unit_unresolved"');
    expect(h).toContain("lineToStock(ctxs, l.inventory_item_id, l.unit, \"1\").ok");
  });
});
