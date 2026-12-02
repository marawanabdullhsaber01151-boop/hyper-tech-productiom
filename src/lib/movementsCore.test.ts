import { describe, expect, it } from "vitest";
import { DEFAULT_LIMIT, MAX_LIMIT, clampLimit, kindOfCategory, oppositeType, parseBefore, reasonOk, reversalProblem, reversible, warehouseRequired } from "./movementsCore";

const adj = { movementType: "in", referenceType: "adjustment", warehouseId: 2 };

describe("clampLimit / parseBefore", () => {
  it("الحد الافتراضي والأقصى", () => {
    expect(clampLimit(undefined)).toBe(DEFAULT_LIMIT);
    expect(clampLimit("abc")).toBe(DEFAULT_LIMIT);
    expect(clampLimit(0)).toBe(DEFAULT_LIMIT);
    expect(clampLimit(-5)).toBe(DEFAULT_LIMIT);
    expect(clampLimit("50")).toBe(50);
    expect(clampLimit(10_000)).toBe(MAX_LIMIT);
    expect(clampLimit(7.9)).toBe(7);
  });
  it("المؤشر رقم صحيح موجب بس", () => {
    expect(parseBefore("120")).toBe(120);
    for (const v of [undefined, null, "", "0", "-1", "1.5", "x"]) expect(parseBefore(v)).toBeNull();
  });
});

describe("reversalProblem", () => {
  it("الحركة اليدوية السليمة تنفع", () => {
    expect(reversalProblem(adj, null)).toBeNull();
    expect(reversible({ ...adj, movementType: "out" }, null)).toBe(true);
  });
  it("العكسية مابتتعكسش، والمتعكسة قبل كده مرفوضة", () => {
    expect(reversalProblem({ ...adj, referenceType: "reversal" }, null)).toContain("عكسية");
    expect(reversalProblem(adj, 55)).toContain("اتعكست");
  });
  it("أي حركة تابعة لمستند مرفوضة ومعاها توجيه للمستند الأصلي", () => {
    for (const ref of ["purchase_receipt", "warehouse_transfer", "stock_count", "sales_return", "supplier_return", "production_workflow", "sale", "purchase", "production", null])
      expect(reversalProblem({ ...adj, referenceType: ref }, null), String(ref)).toContain("مستند");
  });
  it("حركة قديمة من غير مخزن مرفوضة", () => {
    expect(reversalProblem({ ...adj, warehouseId: null }, null)).toContain("من غير مخزن");
  });
});

describe("باقي الأدوات", () => {
  it("المعاكس والسبب", () => {
    expect(oppositeType("in")).toBe("out");
    expect(oppositeType("out")).toBe("in");
    expect(reasonOk("ab ")).toBe(false);
    expect(reasonOk("عدّ غلط")).toBe(true);
    expect(reasonOk(undefined)).toBe(false);
  });
  it("المخزن إجباري لما يبقى أكتر من مخزن نشط", () => {
    expect(warehouseRequired(1, null)).toBe(false);
    expect(warehouseRequired(0, null)).toBe(false);
    expect(warehouseRequired(2, null)).toBe(true);
    expect(warehouseRequired(2, 5)).toBe(false);
    expect(kindOfCategory("raw_material")).toBe("raw");
    expect(kindOfCategory("finished_good")).toBe("finished");
    expect(kindOfCategory("wip")).toBe("wip");
  });
});
