import { describe, expect, it } from "vitest";
import { applyUnitResolution, resolveUnitRatio, selectableUnits, type UnitLink } from "./unitConversionCore";

const links: UnitLink[] = [
  { fromUnit: "كرتونة", toUnit: "قطعة", factor: "12" },
  { fromUnit: "بكرة", toUnit: "متر", factor: "500" },
  { fromUnit: "شيكارة", toUnit: "قطعة", factor: "25" },
];

describe("resolveUnitRatio (U3)", () => {
  it("نفس الوحدة (حتى باختلاف الهمزة/المسافات) = same", () => {
    expect(resolveUnitRatio("كرتونه ", "كرتونة", links).kind).toBe("same");
  });
  it("مباشر: كرتونة ← قطعة ×12", () => {
    const r = resolveUnitRatio("كرتونة", "قطعة", links);
    expect(applyUnitResolution("2", r)).toBe("24.000");
  });
  it("معكوس: متر ← بكرة ÷500 (بدقة 6 خانات للكميات الصغيرة)", () => {
    const r = resolveUnitRatio("متر", "بكرة", links);
    expect(applyUnitResolution("0.3", r, 6)).toBe("0.000600");
    expect(applyUnitResolution("250", r)).toBe("0.500");
  });
  it("عبر وحدة وسيطة: شيكارة ← كرتونة (25 قطعة ÷ 12)", () => {
    const r = resolveUnitRatio("شيكارة", "كرتونة", links);
    expect(r.kind).toBe("ratio");
    expect(applyUnitResolution("12", r)).toBe("25.000");
  });
  it("مفيش طريق = none وكمية null (ما بنخمّنش)", () => {
    const r = resolveUnitRatio("متر", "قطعة", links);
    expect(r.kind).toBe("none");
    expect(applyUnitResolution("5", r)).toBeNull();
  });
  it("التقريب نص لأعلى مرة واحدة في الآخر", () => {
    const r = resolveUnitRatio("كرتونة", "قطعة", [{ fromUnit: "كرتونة", toUnit: "قطعة", factor: "0.3333" }]);
    expect(applyUnitResolution("1", r)).toBe("0.333");
  });
  it("selectableUnits: وحدة المخزون أولًا ثم اللي ليها طريق", () => {
    expect(selectableUnits("قطعة", links)).toEqual(["قطعة", "كرتونة", "شيكارة"]);
    expect(selectableUnits("متر", links)).toEqual(["متر", "بكرة"]);
  });
});

import { convertUnitPrice } from "./unitConversionCore";
describe("convertUnitPrice (ADR 0077)", () => {
  const l: UnitLink[] = [{ fromUnit: "كرتونة", toUnit: "قطعة", factor: "12" }, { fromUnit: "بكرة", toUnit: "متر", factor: "500" }];
  it("سعر الكرتونة ÷ 12 = سعر القطعة (4 خانات)", () => {
    expect(convertUnitPrice("120.00", resolveUnitRatio("كرتونة", "قطعة", l))).toBe("10.0000");
    expect(convertUnitPrice("100", resolveUnitRatio("كرتونة", "قطعة", l))).toBe("8.3333");
  });
  it("سعر البكرة ÷ 500 = سعر المتر، ومعكوس: سعر المتر × 500 = سعر البكرة", () => {
    expect(convertUnitPrice("250.50", resolveUnitRatio("بكرة", "متر", l))).toBe("0.5010");
    expect(convertUnitPrice("0.50", resolveUnitRatio("متر", "بكرة", l))).toBe("250.0000");
  });
  it("نفس الوحدة تفضل زي ما هي، ومفيش تحويل أو سعر غلط = null", () => {
    expect(convertUnitPrice("7.25", { kind: "same" })).toBe("7.2500");
    expect(convertUnitPrice("5", resolveUnitRatio("متر", "قطعة", l))).toBeNull();
    expect(convertUnitPrice("abc", { kind: "same" })).toBeNull();
  });
  it("القيمة محفوظة: كمية×سعر وحدة الشراء = كمية×سعر وحدة المخزون (لحد التقريب)", () => {
    const r = resolveUnitRatio("كرتونة", "قطعة", l);
    const stockQty = Number(applyUnitResolution("3", r));
    expect(stockQty * Number(convertUnitPrice("120", r))).toBeCloseTo(3 * 120, 6);
  });
});
