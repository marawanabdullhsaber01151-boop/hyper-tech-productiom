import { describe, expect, it } from "vitest";
import { isAltUnit, parseEntryUnits, previewStockQty } from "./entryUnitCore";

describe("previewStockQty", () => {
  it("بكرتين × 500 = 1000، وكسور", () => {
    expect(previewStockQty("2", "500.000000")).toBe("1000");
    expect(previewStockQty("2.5", "33.000000")).toBe("82.5");
    expect(previewStockQty("0.333", "3.000000")).toBe("0.999");
  });
  it("تقريب نص لأعلى مرة واحدة زي السيرفر", () => {
    expect(previewStockQty("1", "0.000500")).toBe("0.001");
    expect(previewStockQty("1", "0.000499")).toBe("0");
  });
  it("مدخل غلط = null", () => {
    expect(previewStockQty("", "1.000000")).toBeNull();
    expect(previewStockQty("1.2345", "1.000000")).toBeNull();
    expect(previewStockQty("abc", "1.000000")).toBeNull();
  });
});

describe("parseEntryUnits / isAltUnit", () => {
  const raw = [{ unit: "متر", stockPerUnit: "1.000000" }, { unit: "كيلو", stockPerUnit: "33.000000" }];
  it("بيقبل الشكل الصحيح ويتجاهل أي شكل غريب", () => {
    expect(parseEntryUnits(raw)).toHaveLength(2);
    expect(parseEntryUnits({ data: [] })).toEqual([]);
    expect(parseEntryUnits([{ unit: "متر", stockPerUnit: "1.000000" }])).toEqual([]);
    expect(parseEntryUnits([{ unit: 1 }, null])).toEqual([]);
  });
  it("الوحدة الأولى هي وحدة المخزون", () => {
    const u = parseEntryUnits(raw);
    expect(isAltUnit(u, "")).toBe(false);
    expect(isAltUnit(u, "متر")).toBe(false);
    expect(isAltUnit(u, "كيلو")).toBe(true);
  });
});

import { effectivePrice, parseEntryCost, priceFromTotal, priceInUnit, qtyInUnit, stockPriceOf, totalFromPrice } from "./entryUnitCore";

describe("الأسعار بالوحدات (U7)", () => {
  it("بكرة بـ2000 (200 متر) = المتر بـ10، والكيلو (33 متر) = 330", () => {
    expect(stockPriceOf("2000", "200.000000")).toBe("10");
    expect(priceInUnit("10", "33.000000")).toBe("330");
    expect(priceInUnit("10", "200.000000")).toBe("2000");
    expect(priceInUnit("10", "1.000000")).toBe("10");
  });
  it("كسور: 2000 ÷ 497 = 4.0241، وبيرجع للبكرة تقريبًا", () => {
    expect(stockPriceOf("2000", "497.000000")).toBe("4.0241");
  });
  it("الإجمالي ↔ السعر", () => {
    expect(priceFromTotal("6000", "3")).toBe("2000");
    expect(priceFromTotal("1000", "3")).toBe("333.3333");
    expect(totalFromPrice("2000", "3")).toBe("6000");
    expect(totalFromPrice("333.3333", "3")).toBe("1000");
    expect(priceFromTotal("100", "0")).toBeNull();
  });
  it("الكمية بأي وحدة: 600 متر = 3 بكرة", () => {
    expect(qtyInUnit("600", "200.000000")).toBe("3");
    expect(qtyInUnit("100", "33.000000")).toBe("3.03");
  });
  it("effectivePrice: من السعر أو من الإجمالي، والصفر/الغلط null", () => {
    expect(effectivePrice({ src: "price", price: "2000", total: "" }, "3")).toBe("2000");
    expect(effectivePrice({ src: "total", price: "", total: "6000" }, "3")).toBe("2000");
    expect(effectivePrice({ src: "price", price: "0", total: "" }, "3")).toBeNull();
    expect(effectivePrice({ src: "price", price: "1.23456", total: "" }, "3")).toBeNull();
    expect(effectivePrice({ src: "total", price: "", total: "6000" }, "")).toBeNull();
  });
  it("parseEntryCost + شكل الرد الجديد {units,cost}", () => {
    expect(parseEntryCost({ units: [], cost: "10.0000" })).toBe("10.0000");
    expect(parseEntryCost({ cost: null })).toBeNull();
    expect(parseEntryCost([])).toBeNull();
    expect(parseEntryUnits({ units: [{ unit: "متر", stockPerUnit: "1.000000" }, { unit: "كيلو", stockPerUnit: "33.000000" }], cost: null })).toHaveLength(2);
  });
});
