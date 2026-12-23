import { describe, expect, it } from "vitest";
import { assessActualStockQty, valuePerActualStockUnit } from "./actualStockQtyCore";

describe("assessActualStockQty", () => {
  it("قريب من الاسمي = داخل السماح", () => {
    const a = assessActualStockQty("500.000", "487.500", 10);
    expect(a).toMatchObject({ ok: true, beyondTolerance: false, deviationPctX100: -250 });
  });
  it("أكبر من السماح = لازم سبب (والاتجاه بالإشارة)", () => {
    expect(assessActualStockQty("500", "400", 10)).toMatchObject({ ok: true, beyondTolerance: true, deviationPctX100: -2000 });
    expect(assessActualStockQty("500", "560", 10)).toMatchObject({ ok: true, beyondTolerance: true, deviationPctX100: 1200 });
  });
  it("سماح صفر: أي فرق يحتاج سبب، وتساوي تام لا", () => {
    expect(assessActualStockQty("500", "500", 0)).toMatchObject({ ok: true, beyondTolerance: false });
    expect(assessActualStockQty("500", "500.001", 0)).toMatchObject({ ok: true, beyondTolerance: true });
  });
  it("الحدّ بالظبط مش بيتخطّى السماح", () => {
    expect(assessActualStockQty("100", "110", 10)).toMatchObject({ ok: true, beyondTolerance: false });
    expect(assessActualStockQty("100", "110.001", 10)).toMatchObject({ ok: true, beyondTolerance: true });
  });
  it("مدخلات غلط: نص/صفر/سالب/أكتر من 10 أضعاف", () => {
    expect(assessActualStockQty("500", "abc", 10)).toEqual({ ok: false, code: "ACTUAL_INVALID" });
    expect(assessActualStockQty("500", "-5", 10)).toEqual({ ok: false, code: "ACTUAL_INVALID" });
    expect(assessActualStockQty("500", "0", 10)).toEqual({ ok: false, code: "ACTUAL_NOT_POSITIVE" });
    expect(assessActualStockQty("500", "5001", 10)).toEqual({ ok: false, code: "ACTUAL_TOO_LARGE" });
    expect(assessActualStockQty("500", "5000", 10)).toMatchObject({ ok: true });
  });
});

describe("valuePerActualStockUnit", () => {
  it("القيمة الإجمالية محفوظة: 2 بكرة × 250 جنيه ÷ 975 متر", () => {
    const p = valuePerActualStockUnit("2", "250.00", "975");
    expect(p).toBe("0.5128");
    expect(Number(p) * 975).toBeCloseTo(500, 0);
  });
  it("لو الفعلي = الاسمي بيطلع نفس سعر التحويل العادي", () => {
    expect(valuePerActualStockUnit("1", "250", "500")).toBe("0.5000");
  });
  it("كمية صغيرة وفعلي بـ3 خانات", () => {
    expect(valuePerActualStockUnit("3", "100", "0.250")).toBe("1200.0000");
  });
  it("مدخل غلط = null", () => {
    expect(valuePerActualStockUnit("x", "1", "1")).toBeNull();
    expect(valuePerActualStockUnit("1", "1.234", "1")).toBeNull();
    expect(valuePerActualStockUnit("1", "1", "0")).toBeNull();
  });
});
