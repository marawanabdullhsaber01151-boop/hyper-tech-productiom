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
