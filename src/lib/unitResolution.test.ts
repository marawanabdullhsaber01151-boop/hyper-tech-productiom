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
