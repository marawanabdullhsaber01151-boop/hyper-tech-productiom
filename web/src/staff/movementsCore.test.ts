import { describe, expect, it } from "vitest";
import { buildQuery, filterRows, mergePages, reasonOk, showReverse, totalsOf, type MvRow } from "./movementsCore";

const row = (id: number, o: Partial<MvRow> = {}): MvRow => ({
  id, createdAt: "2026-11-01T10:00:00Z", itemId: 1, itemName: "خشب", unit: "م", warehouseId: 2, warehouseName: "خامات 1", warehouseKind: "raw",
  movementType: "in", qty: "5.000", balanceBefore: 0, balanceAfter: 5, referenceType: "adjustment", referenceId: 1, notes: "جرد", reversedBy: null, reversible: true, ...o,
});

describe("buildQuery", () => {
  it("من غير الفاضي، والنوع in/out بس", () => {
    expect(buildQuery({})).toEqual({});
    expect(buildQuery({ warehouseId: 3, kind: "raw", type: "in", from: "2026-11-01", to: "2026-11-30", before: 50 })).toEqual({ warehouse_id: "3", kind: "raw", type: "in", from: "2026-11-01", to: "2026-11-30", before: "50" });
    expect(buildQuery({ type: "x" })).toEqual({});
    expect(buildQuery({ before: null })).toEqual({});
  });
});

describe("reasonOk / showReverse", () => {
  it("السبب 3 حروف بعد التقليم", () => {
    expect(reasonOk("  ab ")).toBe(false);
    expect(reasonOk("غلط عد")).toBe(true);
  });
  it("زرار العكس لصاحب الصلاحية وللحركة اللي السيرفر قال إنها تنفع بس", () => {
    expect(showReverse(row(1), true)).toBe(true);
    expect(showReverse(row(1), false)).toBe(false);
    expect(showReverse(row(1, { reversible: false }), true)).toBe(false);
  });
});

describe("totalsOf / filterRows / mergePages", () => {
  it("إجماليات داخل وخارج", () => {
    expect(totalsOf([row(1), row(2, { movementType: "out", qty: "1.250" })])).toEqual({ count: 2, inQty: 5, outQty: 1.25 });
  });
  it("البحث بالصنف والملاحظة والمخزن", () => {
    const rows = [row(1), row(2, { itemName: "مسامير", notes: null, warehouseName: "خامات 2" })];
    expect(filterRows(rows, "مسام").map((r) => r.id)).toEqual([2]);
    expect(filterRows(rows, "جرد").map((r) => r.id)).toEqual([1]);
    expect(filterRows(rows, "خامات 2").map((r) => r.id)).toEqual([2]);
    expect(filterRows(rows, "  ")).toHaveLength(2);
  });
  it("دمج الصفحة التالية من غير تكرار", () => {
    expect(mergePages([row(3), row(2)], [row(2), row(1)]).map((r) => r.id)).toEqual([3, 2, 1]);
  });
});
