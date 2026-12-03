/** @format */
import { describe, expect, it } from "vitest";
import { pickSource, sourceKindOf, suggestSource, visibleCandidates, type SourceCandidate } from "./productionSourceCore";

const A: SourceCandidate = { warehouseId: 1, name: "خامات 1", isDefault: true, qty: "10.000" };
const B: SourceCandidate = { warehouseId: 2, name: "خامات 2", isDefault: false, qty: "50.000" };
const C: SourceCandidate = { warehouseId: 3, name: "خامات 3", isDefault: false, qty: "50.000" };

describe("productionSourceCore", () => {
  it("يقترح الافتراضي أولًا لو بيغطي الكمية", () => expect(suggestSource("5", [B, A])).toBe(1));
  it("لو الافتراضي مش كفاية ياخد الأقل رقمًا اللي يغطي", () => expect(suggestSource("20", [C, B, A])).toBe(2));
  it("مفيش مخزن واحد يغطي: null (مفيش تقسيم)", () => expect(suggestSource("60", [A, B, C])).toBeNull());
  it("أمين مقيّد بمخزن ماياخدش من غيره", () => {
    expect(visibleCandidates([A, B], [2]).map((c) => c.warehouseId)).toEqual([2]);
    expect(pickSource({ qty: "5", candidates: [A, B], scope: [2] })).toEqual({ ok: true, warehouseId: 2 });
  });
  it("أمين من غير تعيين مايختارش حاجة", () => expect(pickSource({ qty: "1", candidates: [A, B], scope: [] })).toEqual({ ok: false, code: "notAllowed" }));
  it("مفيش مخزن خامات للصنف", () => expect(pickSource({ qty: "1", candidates: [], scope: "all" })).toEqual({ ok: false, code: "noWarehouse" }));
  it("اختيار صريح خارج النطاق مرفوض", () => expect(pickSource({ qty: "1", candidates: [A, B], scope: [1], chosen: 2 })).toEqual({ ok: false, code: "notAllowed" }));
  it("اختيار صريح رصيده ناقص مرفوض", () => expect(pickSource({ qty: "11", candidates: [A, B], scope: "all", chosen: 1 })).toEqual({ ok: false, code: "notEnough" }));
  it("اختيار صريح سليم", () => expect(pickSource({ qty: "10", candidates: [A, B], scope: "all", chosen: 1 })).toEqual({ ok: true, warehouseId: 1 }));
  it("الكسور العشرية بدون أخطاء عائمة", () => expect(pickSource({ qty: "0.3", candidates: [{ ...A, qty: "0.300" }], scope: "all", chosen: 1 }).ok).toBe(true));
  it("نوع المصدر حسب الفئة: خامة ← خامات، وسيط ← تحت التشغيل، تام ← تام (Q1=أ)", () => {
    expect(sourceKindOf("raw_material")).toBe("raw");
    expect(sourceKindOf("wip")).toBe("wip");
    expect(sourceKindOf("finished_good")).toBe("finished");
    expect(sourceKindOf("???")).toBe("raw");
  });
});
