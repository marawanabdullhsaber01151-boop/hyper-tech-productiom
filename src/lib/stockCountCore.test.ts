/** @format */
import { describe, expect, it } from "vitest";
import { abcClassify, approvalLevel, cancelCountAllowed, countNumber, deciderAllowed, planCount, thresholdFrom } from "./stockCountCore";

const L = (id: number, sys: number, cost = 10) => ({ id, itemId: id * 10, systemQty: sys * 1000, unitCost: cost });

describe("تصنيف ABC", () => {
  it("80% / 95% بالقيمة التراكمية، والصنف الأول دايمًا A", () => {
    const m = abcClassify([{ itemId: 1, value: 700 }, { itemId: 2, value: 150 }, { itemId: 3, value: 100 }, { itemId: 4, value: 40 }, { itemId: 5, value: 10 }]);
    expect(m.get(1)).toBe("A"); // قبله 0%
    expect(m.get(2)).toBe("A"); // قبله 70% < 80%
    expect(m.get(3)).toBe("B"); // قبله 85%
    expect(m.get(4)).toBe("C"); // قبله 95% (مش أقل من 95%)
    expect(m.get(5)).toBe("C");
  });
  it("صنف قيمته صفر = C، ومفيش استهلاك خالص = الكل C", () => {
    expect(abcClassify([{ itemId: 1, value: 0 }, { itemId: 2, value: 5 }]).get(1)).toBe("C");
    expect([...abcClassify([{ itemId: 1, value: 0 }, { itemId: 2, value: 0 }]).values()]).toEqual(["C", "C"]);
    expect(abcClassify([]).size).toBe(0);
  });
  it("القيم الفاسدة (NaN/سالب) = صفر، والترتيب عند التعادل ثابت", () => {
    const m = abcClassify([{ itemId: 2, value: 10 }, { itemId: 1, value: 10 }, { itemId: 3, value: Number.NaN }, { itemId: 4, value: -5 }]);
    expect(m.get(1)).toBe("A");
    expect(m.get(2)).toBe("A"); // قبله 50%
    expect(m.get(3)).toBe("C");
    expect(m.get(4)).toBe("C");
  });
});

describe("خطة العدّ", () => {
  const lines = [L(1, 10), L(2, 5, 0)];
  it("كل الأصناف لازم تتعدّ", () => {
    const r = planCount(lines, [{ lineId: 1, countedQty: 10 }]);
    expect(r.ok).toBe(false);
  });
  it("مفيش فرق = من غير سبب، والقيمة صفر", () => {
    const r = planCount(lines, [{ lineId: 1, countedQty: "10" }, { lineId: 2, countedQty: 5 }]);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.totalValue).toBe(0); expect(r.items.map((i) => i.delta)).toEqual([0, 0]); }
  });
  it("الفرق (نقص أو زيادة) بيحتاج سبب 3 حروف", () => {
    expect(planCount(lines, [{ lineId: 1, countedQty: 9 }, { lineId: 2, countedQty: 5 }]).ok).toBe(false);
    expect(planCount(lines, [{ lineId: 1, countedQty: 11, diffReason: "ab" }, { lineId: 2, countedQty: 5 }]).ok).toBe(false);
    const r = planCount(lines, [{ lineId: 1, countedQty: 9.5, diffReason: "تالف" }, { lineId: 2, countedQty: 5 }]);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.items[0]!.delta).toBe(-500); expect(r.totalValue).toBe(5); expect(r.unknownCost).toBe(false); }
  });
  it("فرق على صنف تكلفته صفر = تكلفة غير معروفة", () => {
    const r = planCount(lines, [{ lineId: 1, countedQty: 10 }, { lineId: 2, countedQty: 4, diffReason: "عجز" }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.unknownCost).toBe(true);
  });
  it("كمية فاضية/سالبة/أكتر من 3 أرقام/سطر مكرر = مرفوض", () => {
    for (const bad of ["", -1, "abc", 1.0001, null, undefined]) expect(planCount([L(1, 1)], [{ lineId: 1, countedQty: bad, diffReason: "سبب" }]).ok).toBe(false);
    expect(planCount([L(1, 1)], [{ lineId: 1, countedQty: 1 }, { lineId: 1, countedQty: 1 }]).ok).toBe(false);
    expect(planCount([L(1, 1)], [{ lineId: 9, countedQty: 1 }]).ok).toBe(false);
  });
  it("صفر معدود مقبول بسبب (الصنف مش موجود فعلًا)", () => {
    const r = planCount([L(1, 3)], [{ lineId: 1, countedQty: 0, diffReason: "مش موجود" }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0]!.delta).toBe(-3000);
  });
});

describe("مستوى الاعتماد والصلاحيات", () => {
  it("مفيش فرق = none، تحت الحد = مدير، فوقه أو تكلفة مجهولة = إدارة", () => {
    expect(approvalLevel(0, false, false, 5000)).toBe("none");
    expect(approvalLevel(5000, false, true, 5000)).toBe("manager");
    expect(approvalLevel(5000.01, false, true, 5000)).toBe("top");
    expect(approvalLevel(10, true, true, 5000)).toBe("top");
  });
  it("الإدارة العليا تعتمد دايمًا (حتى لو هي اللي سلّمت)", () => {
    for (const lv of ["manager", "top"] as const) {
      expect(deciderAllowed("chairman", 1, 1, lv)).toBe(true);
      expect(deciderAllowed("executive_manager", 2, 2, lv)).toBe(true);
    }
  });
  it("مدير المخازن: مستوى مدير بس، ومش لو هو اللي سلّم", () => {
    expect(deciderAllowed("warehouse_manager", 5, 9, "manager")).toBe(true);
    expect(deciderAllowed("warehouse_manager", 5, 5, "manager")).toBe(false);
    expect(deciderAllowed("warehouse_manager", 5, 9, "top")).toBe(false);
    expect(deciderAllowed("warehouse_manager", 5, 9, "none")).toBe(false);
  });
  it("أمين المخزن وباقي الأدوار مايعتمدوش", () => {
    for (const r of ["storekeeper", "buyer", "sales_manager", "accountant"]) expect(deciderAllowed(r, 1, 2, "manager")).toBe(false);
  });
  it("الإلغاء: منشئ الجرد أو الإدارة/مدير المخازن، وفي الحالات المفتوحة بس", () => {
    expect(cancelCountAllowed("storekeeper", 7, 7, "open")).toBe(true);
    expect(cancelCountAllowed("storekeeper", 8, 7, "open")).toBe(false);
    expect(cancelCountAllowed("warehouse_manager", 8, 7, "submitted")).toBe(true);
    expect(cancelCountAllowed("chairman", 8, 7, "approved")).toBe(false);
  });
  it("الحد: رقم موجب أو الافتراضي", () => {
    expect(thresholdFrom("7500")).toBe(7500);
    expect(thresholdFrom("0")).toBe(0);
    expect(thresholdFrom("abc")).toBe(5000);
    expect(thresholdFrom("-1")).toBe(5000);
    expect(countNumber(42)).toBe("CNT-00042");
  });
});
