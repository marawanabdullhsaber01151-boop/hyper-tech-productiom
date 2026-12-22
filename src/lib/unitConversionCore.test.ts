import { describe, expect, it } from "vitest";
import {
  blockingIssues, canHardDelete, convertQty, convertQtyInverse, needsChangeReason, normalizeUnitName,
  parseFactor, unitKey, validateConversion, warningIssues, type ExistingConversion,
} from "./unitConversionCore";

describe("أسماء الوحدات", () => {
  it("بتتنضّف: مسافات وتطويل وتشكيل", () => {
    expect(normalizeUnitName("  متر  ")).toBe("متر");
    expect(normalizeUnitName("كَرتونـــة")).toBe("كرتونة");
    expect(normalizeUnitName("بكرة   سلك")).toBe("بكرة سلك");
  });
  it("المفتاح بيوحّد الهمزات والياء والتاء المربوطة وحالة الحروف", () => {
    expect(unitKey("أمبير")).toBe(unitKey("امبير"));
    expect(unitKey("ساعة")).toBe(unitKey("ساعه"));
    expect(unitKey("KG")).toBe(unitKey("kg"));
    expect(unitKey("متر ")).toBe(unitKey("متر"));
    expect(unitKey("متر")).not.toBe(unitKey("كرتونة"));
  });
});

describe("parseFactor / convertQty", () => {
  it("بيقبل أرقام صالحة بس", () => {
    expect(parseFactor("12")).toBe(1_200_000_000n);
    expect(parseFactor("0.5")).toBe(50_000_000n);
    for (const bad of ["0", "0.0", "-1", "abc", "", "1e3", "1,5", "1.123456789", "١٢"]) expect(parseFactor(bad)).toBeNull();
  });
  it("كرتونة = 12 قطعة", () => {
    expect(convertQty("3", "12")).toBe("36.000");
    expect(convertQty("0.5", "12")).toBe("6.000");
  });
  it("بكرة = 500 متر، ومن متر لبكرة بالعكس", () => {
    expect(convertQty("2", "500")).toBe("1000.000");
    expect(convertQtyInverse("1620", "500")).toBe("3.240");
  });
  it("مفيش خطأ فاصلة عائمة: 0.1 × 3 بالظبط", () => {
    expect(convertQty("3", "0.1")).toBe("0.300");
    expect(convertQty("0.07", "100")).toBe("7.000");
  });
  it("التقريب نص لأعلى مرة واحدة", () => {
    expect(convertQty("1", "0.0005")).toBe("0.001");
    expect(convertQty("1", "0.0004")).toBe("0.000");
  });
  it("مدخل غلط = null", () => {
    expect(convertQty("x", "12")).toBeNull();
    expect(convertQty("1", "0")).toBeNull();
    expect(convertQtyInverse("1.2345", "2")).toBeNull();
  });
  it("خاصية عشوائية: صحيح × صحيح بالظبط، والعكس بيرجّع الأصل", () => {
    let seed = 987654;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 400; i++) {
      const q = 1 + Math.floor(rnd() * 100000);
      const k = 1 + Math.floor(rnd() * 5000);
      expect(convertQty(String(q), String(k))).toBe(`${q * k}.000`);
      expect(convertQtyInverse(`${q * k}`, String(k))).toBe(`${q}.000`);
    }
  });
});

const ex = (id: number, from: string, to: string, factor: string, active = true): ExistingConversion => ({ id, fromUnit: from, toUnit: to, factor, active });
const codes = (l: ReturnType<typeof validateConversion>) => l.map((x) => x.code);

describe("validateConversion", () => {
  it("تحويل سليم من غير ملاحظات", () => {
    expect(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "12" }, [], "قطعة")).toEqual([]);
  });
  it("بيمسك الأخطاء المانعة", () => {
    expect(codes(validateConversion({ fromUnit: "", toUnit: "قطعة", factor: "12" }, [], "قطعة"))).toContain("FROM_EMPTY");
    expect(codes(validateConversion({ fromUnit: "قطعة ", toUnit: "قطعة", factor: "12" }, [], "قطعة"))).toContain("SAME_UNIT");
    expect(codes(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "0" }, [], "قطعة"))).toContain("FACTOR_INVALID");
  });
  it("المكرر والعكسي ممنوعين، والمكرر الموقوف بيقترح التفعيل", () => {
    const list = [ex(1, "كرتونة", "قطعة", "12")];
    expect(codes(validateConversion({ fromUnit: "كرتونه", toUnit: "قطعة", factor: "10" }, list, "قطعة"))).toContain("DUPLICATE_PAIR");
    expect(codes(validateConversion({ fromUnit: "قطعة", toUnit: "كرتونة", factor: "0.0833" }, list, "قطعة"))).toContain("REVERSE_EXISTS");
    expect(codes(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "12" }, [ex(2, "كرتونة", "قطعة", "12", false)], "قطعة"))).toContain("DUPLICATE_INACTIVE");
  });
  it("تعديل نفس الصف مش بيتعارض مع نفسه", () => {
    const list = [ex(1, "كرتونة", "قطعة", "12")];
    expect(blockingIssues(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "24" }, list, "قطعة", 1))).toEqual([]);
  });
  it("تحذيرات: عامل 1 أو ضخم أو صغير جدًا، وهدف مش الأساسية، ومصدر هو الأساسية", () => {
    expect(codes(warningIssues(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "1" }, [], "قطعة")))).toContain("FACTOR_ONE");
    expect(codes(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "1000000" }, [], "قطعة"))).toContain("FACTOR_HUGE");
    expect(codes(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "0.000001" }, [], "قطعة"))).toContain("FACTOR_TINY");
    expect(codes(validateConversion({ fromUnit: "علبة", toUnit: "كرتونة", factor: "6" }, [], "قطعة"))).toContain("TO_NOT_BASE");
    expect(codes(validateConversion({ fromUnit: "قطعة", toUnit: "علبة", factor: "6" }, [], "قطعة"))).toContain("FROM_IS_BASE");
  });
  it("التحذير مش بيمنع الحفظ", () => {
    expect(blockingIssues(validateConversion({ fromUnit: "كرتونة", toUnit: "قطعة", factor: "1" }, [], "قطعة"))).toEqual([]);
  });
});

describe("قواعد الاستخدام", () => {
  it("المسح النهائي بس لو مفيش سطور وصفات", () => {
    expect(canHardDelete({ recipeLines: 0, portalRecipes: 2 })).toBe(true);
    expect(canHardDelete({ recipeLines: 1, portalRecipes: 0 })).toBe(false);
  });
  it("تعديل المستخدم محتاج سبب", () => {
    expect(needsChangeReason({ recipeLines: 0, portalRecipes: 0 })).toBe(false);
    expect(needsChangeReason({ recipeLines: 0, portalRecipes: 1 })).toBe(true);
  });
});
