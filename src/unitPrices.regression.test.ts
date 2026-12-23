// lesson:L24 — سعر الإدخال بأي وحدة بيتحوّل لسعر وحدة المخزون بدقة ويغذّي تكلفة الوصفة من غير إعادة كتابة (ADR 0081)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { convertEntry, stockPriceOf, type ItemUnitContext, type UnitContexts } from "./lib/lineUnits";
import { convertUnitPrice, resolveUnitRatio, roundPrice2, valueOfStock } from "./lib/unitConversionCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
// بكرة = 200 متر، كيلو = 33 متر
const ctx: ItemUnitContext = { stockUnit: "متر", links: [{ fromUnit: "بكرة", toUnit: "متر", factor: "200" }, { fromUnit: "كيلو", toUnit: "متر", factor: "33" }] };
const ctxs: UnitContexts = new Map([[1, ctx]]);

describe("lesson:L24 price math", () => {
  it("البكرة بـ2000 والبكرة 200 متر = المتر بـ10", () => {
    expect(stockPriceOf(ctx, "بكرة", "2000")).toBe("10.0000");
    expect(stockPriceOf(ctx, "متر", "10")).toBe("10.0000");
    expect(stockPriceOf(ctx, undefined, "10.5")).toBe("10.5000");
  });

  it("السعر بـ4 خانات ما بيتقرّبش قبل التحويل (إجمالي 1000 ÷ 3 بكرة = 333.3333)", () => {
    expect(convertUnitPrice("333.3333", resolveUnitRatio("بكرة", "متر", ctx.links))).toBe("1.6667");
    expect(convertUnitPrice("1.23456", { kind: "same" })).toBeNull();
  });

  it("وحدة من غير تحويل أو سعر غلط = null", () => {
    expect(stockPriceOf(ctx, "لتر", "5")).toBeNull();
    expect(stockPriceOf(ctx, "بكرة", "abc")).toBeNull();
  });

  it("roundPrice2: العمود المرجعي بخانتين نص لأعلى", () => {
    expect(roundPrice2("0.5128")).toBe("0.51");
    expect(roundPrice2("0.5150")).toBe("0.52");
    expect(roundPrice2("10.0000")).toBe("10.00");
    expect(roundPrice2("x")).toBeNull();
  });

  it("valueOfStock: 600 متر × 10 = 6000، وبكسور", () => {
    expect(valueOfStock("600.000", "10.0000")).toBe("6000.00");
    expect(valueOfStock("82.500", "0.5128")).toBe("42.31");
    expect(valueOfStock("1", "x")).toBeNull();
  });

  it("convertEntry بيحوّل السعر بـ4 خانات ويحفظ القيمة (3 بكرة بـ2000 = 600 متر بـ10)", () => {
    const r = convertEntry(ctxs, 1, "بكرة", "3", "2000");
    expect(r).toMatchObject({ ok: true, qty: "600.000", unitPrice: "10.0000" });
    expect(valueOfStock("600.000", "10.0000")).toBe("6000.00");
  });
});

describe("lesson:L24 wiring", () => {
  it("الإدخال اليدوي بسعر بيحدّث متوسط التكلفة للإدارة العليا بس، قبل الحركة", () => {
    const m = read("./routes/movements.ts");
    expect(m).toContain("(FIELD_VISIBILITY.inventory_items?.avgCost ?? []).includes(req.user!.role)");
    expect(m).toContain("if (feedsCost) await updateAverageCost(tx, data.inventoryItemId, entry.qty, priceRaw);");
  });

  it("إنشاء الصنف بيحوّل سعر وحدة الإدخال، وتكلفة الوصفة بترجع للسعر المرجعي لو المتوسط صفر", () => {
    expect(read("./routes/inventory.ts")).toContain("stockPriceOf(ctx, priceUnit, data.unitPrice)");
    expect(read("./lib/bomGraph.ts")).toContain("num(iv.unitPrice) > 0 ? num(iv.unitPrice) : 0");
  });

  it("خيارات الوصفة بتديّ السعر ومعاملات الوحدات لأدوار التكلفة بس", () => {
    const b = read("./routes/bom.ts");
    expect(b).toContain("(BOM_COST_ROLES as readonly string[]).includes(req.user!.role)");
    expect(b).toContain("unitRatios:");
  });
});
