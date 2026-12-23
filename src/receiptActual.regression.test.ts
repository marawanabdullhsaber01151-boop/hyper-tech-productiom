// lesson:L22 — وحدة شراء متغيرة (بكرة/شيكارة): الكمية الفعلية المقاسة بوحدة المخزون بتحل محل المعامل الاسمي (ADR 0079)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L22 variable purchase unit actual quantity", () => {
  const p = read("./routes/purchases.ts");

  it("الفحص بيستخدم الكمية الفعلية والسعر المحسوب بحيث القيمة تفضل ثابتة", () => {
    expect(p).toContain("assessActualStockQty(stock.qty, actualRaw, variableUnitTolerancePct(await loadSettingValues(tx)))");
    expect(p).toContain("valuePerActualStockUnit(String(l.accepted)");
    expect(p).toContain("await updateAverageCost(tx, line.inventoryItemId, finalQty, finalPrice)");
  });

  it("الكمية الفعلية ممنوعة لو وحدة الشراء = وحدة المخزون، والفرق الكبير لازم سبب", () => {
    expect(p).toContain('stock.resolution.kind !== "ratio"');
    expect(p).toContain("a.beyondTolerance && why.length < 3");
  });

  it("الكمية الفعلية وسببها بيتسجّلوا على سطر الإيصال (هجرة 0133)", () => {
    expect(p).toContain("set({ stockQtyActual: actualSaved, actualReason })");
    const m = read("../migrations/0133_receipt_actual_stock_qty.sql");
    expect(m).toContain("stock_qty_actual");
    expect(m).toContain("purchase_receipt_lines_actual_pos");
  });
});
