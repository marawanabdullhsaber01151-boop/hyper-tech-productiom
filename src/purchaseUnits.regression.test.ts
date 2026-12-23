// lesson:L20 — الشراء بوحدة بديلة: تحويل الكمية والسعر لوحدة المخزون (ADR 0077)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L20 purchase unit → stock unit", () => {
  it("الفحص بيحوّل الكمية المقبولة والسعر لوحدة المخزون قبل المتوسط والحركة", () => {
    const p = read("./routes/purchases.ts");
    expect(p).toContain("lineToStock(unitCtx, line.inventoryItemId, buyUnit, String(l.accepted))");
    expect(p).toContain("convertUnitPrice(priceOf.get(line.poItemId)");
    expect(p).toContain("let finalQty = stock.qty;");
    expect(p).toContain("let finalPrice = stockPrice;");
  });

  it("وحدة شراء من غير تحويل بتترفض وقت الحفظ", () => {
    expect(read("./routes/purchases.ts")).toContain('lineToStock(unitCtx, i.inventoryItemId, i.unit, "1").ok');
  });

  it("التخطيط بيحسب المتبقي على أوامر الشراء بوحدة المخزون", () => {
    expect(read("./routes/planning.ts")).toContain('lineToStock(poUnitCtx, r.itemId, r.unit ?? "", remaining)');
  });
});
