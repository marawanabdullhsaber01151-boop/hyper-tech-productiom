import { describe, expect, it } from "vitest";
import { MATERIALS_DECIDE_ROLES, PREPARE_ONLY_ROLES, chosenSource, decisionBody, defaultMode, defaultQty, materialsError, shortageOf, sourceError, sourcesOf, wipCovered, wipOrderQty, wipShortage, type CheckedMaterial } from "./materialsRules";

const cu: CheckedMaterial = { inventoryItemId: 1, materialName: "نحاس", requestedQty: "10.000", availableQty: "20.000", unit: "كجم", sufficient: true };
const pl: CheckedMaterial = { inventoryItemId: 2, materialName: "بلاستيك", requestedQty: "5.000", availableQty: "3.000", unit: "كجم", sufficient: false };

describe("قواعد قرار الخامات", () => {
  it("الكمية المقترحة هي الأقل بين المطلوب والمتاح، والنقص يتحسب", () => {
    expect(defaultQty(cu)).toBe("10.000");
    expect(defaultQty(pl)).toBe("3.000");
    expect(shortageOf(pl)).toBe(2);
    expect(shortageOf(cu)).toBe(0);
  });
  it("القرار الافتراضي: اعتماد كامل لو متوفر، وجزئي لو فيه نقص", () => {
    expect(defaultMode([cu])).toBe("approve");
    expect(defaultMode([cu, pl])).toBe("partial");
  });
  it("الرفض لازم له سبب 3 أحرف", () => {
    expect(materialsError({ mode: "reject", comment: " ab", list: [cu], qtys: {} }).code).toBe("reason");
    expect(materialsError({ mode: "reject", comment: "تالف", list: [cu], qtys: {} }).code).toBeNull();
  });
  it("الاعتماد الكامل يتمنع مع نقص ويسمّي المادة", () => {
    expect(materialsError({ mode: "approve", comment: "", list: [cu, pl], qtys: {} })).toEqual({ code: "shortage", names: ["بلاستيك"] });
    expect(materialsError({ mode: "approve", comment: "", list: [cu], qtys: {} }).code).toBeNull();
  });
  it("الجزئي: كمية غلط، أكبر من المطلوب، أكبر من المتاح، كله أصفار", () => {
    const e = (q1: string, q2: string) => materialsError({ mode: "partial", comment: "", list: [cu, pl], qtys: { 1: q1, 2: q2 } });
    expect(e("x", "1").code).toBe("qtyBad");
    expect(e("-1", "1").code).toBe("qtyBad");
    expect(e("11", "1")).toEqual({ code: "qtyOverReq", names: ["نحاس"] });
    expect(e("5", "4")).toEqual({ code: "qtyOverAvail", names: ["بلاستيك"] });
    expect(e("0", "0.000").code).toBe("allZero");
    expect(e("10", "3").code).toBeNull();
  });
  it("جسم الطلب: الكامل والرفض بدون كميات، والجزئي بكمية لكل مادة", () => {
    expect(decisionBody({ mode: "approve", comment: " ", list: [cu], qtys: {} })).toEqual({ action: "approve", comment: undefined });
    expect(decisionBody({ mode: "reject", comment: " تالف ", list: [cu], qtys: {} })).toEqual({ action: "reject", comment: "تالف" });
    expect(decisionBody({ mode: "partial", comment: "", list: [cu, pl], qtys: { 1: "10", 2: " 3 " } })).toEqual({
      action: "partial",
      comment: undefined,
      materialDecisions: [
        { materialName: "نحاس", inventoryItemId: 1, approvedQty: "10", unit: "كجم" },
        { materialName: "بلاستيك", inventoryItemId: 2, approvedQty: "3", unit: "كجم" },
      ],
    });
  });
  it("الأدوار", () => {
    expect(MATERIALS_DECIDE_ROLES).toContain("storekeeper");
    expect(MATERIALS_DECIDE_ROLES).not.toContain("production_manager");
    expect(PREPARE_ONLY_ROLES).toEqual(["warehouse_manager", "storekeeper"]);
  });
});

describe("مخزن المصدر (W3)", () => {
  const wm = (over: Partial<CheckedMaterial> = {}): CheckedMaterial => ({ inventoryItemId: 1, materialName: "نحاس", requestedQty: "10.000", availableQty: "20.000", unit: "كجم", sufficient: true, warehouses: [{ warehouseId: 7, name: "خام 1", isDefault: true, qty: "20.000" }], suggestedWarehouseId: 7, ...over });
  it("المقترح بيتبعت ما لم يُختر غيره", () => {
    expect(chosenSource(wm(), {})).toBe(7);
    expect(chosenSource(wm(), { 1: 9 })).toBe(9);
    expect(sourcesOf("approve", [wm()], {}, {})).toEqual({ 1: 7 });
    expect(decisionBody({ mode: "approve", comment: "", list: [wm()], qtys: {}, sources: { 1: 7 } })).toEqual({ action: "approve", comment: undefined, sources: [{ inventoryItemId: 1, warehouseId: 7 }] });
  });
  it("الرفض مفيهوش مصادر، والجزئي بكمية صفر بيتجاهل الخامة", () => {
    expect(sourcesOf("reject", [wm()], {}, {})).toEqual({});
    expect(sourcesOf("partial", [wm()], { 1: "0" }, {})).toEqual({});
  });
  it("أدوار التجهيز لازم مخزن لكل خامة؛ مدير التشغيل يكمل بالتوزيع القديم", () => {
    const none = wm({ suggestedWarehouseId: null });
    expect(sourceError({ mode: "approve", list: [none], qtys: {}, chosen: {}, prepareOnly: true }).code).toBe("noSource");
    expect(sourceError({ mode: "approve", list: [none], qtys: {}, chosen: {}, prepareOnly: false }).code).toBeNull();
  });
  it("رصيد المخزن المختار لازم يغطي الكمية", () => {
    expect(sourceError({ mode: "approve", list: [wm({ requestedQty: "30.000" })], qtys: {}, chosen: { 1: 7 }, prepareOnly: true }).code).toBe("sourceShort");
  });
  it("سيرفر قديم من غير مخازن: مفيش أخطاء", () => {
    const old = wm(); delete old.warehouses;
    expect(sourceError({ mode: "approve", list: [old], qtys: {}, chosen: {}, prepareOnly: true }).code).toBeNull();
  });
});

describe("ربط الوسيط: النقص الصافي بعد الأوامر الجارية", () => {
  const wipBase: CheckedMaterial = { inventoryItemId: 9, materialName: "هاوسنج", requestedQty: "100.000", availableQty: "30.000", unit: "قطعة", sufficient: false };
  it("سيرفر قديم من غير أرقام صافية: الاقتراح = النقص", () => {
    const m = { ...wipBase, wip: { recipeId: 4, recipeName: "هاوسنج" } };
    expect(wipOrderQty(m)).toBe("70");
    expect(wipShortage(m)).toEqual({ recipeId: 4, qty: "70" });
    expect(wipCovered(m)).toBe(false);
  });
  it("أمر جاري بيغطي جزء: بيقترح الباقي بس ومعاه المعلومة", () => {
    const m = { ...wipBase, wip: { recipeId: 4, recipeName: "هاوسنج", openOrders: [{ id: 1, orderNumber: "WPO-0001", qty: "50", status: "in_production" }], toOrder: 20 } };
    expect(wipShortage(m)).toEqual({ recipeId: 4, qty: "20" });
    expect(wipCovered(m)).toBe(false);
  });
  it("أمر جاري بيغطي كل النقص: مفيش اقتراح جديد وبيظهر إنه مغطّى", () => {
    const m = { ...wipBase, wip: { recipeId: 4, recipeName: "هاوسنج", openOrders: [{ id: 1, orderNumber: "WPO-0001", qty: "70", status: "claimed" }], toOrder: 0 } };
    expect(wipShortage(m)).toBeNull();
    expect(wipCovered(m)).toBe(true);
  });
  it("خامة كفاية أو مش وسيط: مفيش اقتراح ولا تغطية", () => {
    expect(wipShortage({ ...wipBase, sufficient: true, wip: { recipeId: 4, recipeName: "x" } })).toBeNull();
    expect(wipShortage(wipBase)).toBeNull();
    expect(wipCovered(wipBase)).toBe(false);
  });
});
