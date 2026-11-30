import { describe, expect, it } from "vitest";
import { cancellable, inspectProblem, newProblem, nextStepFor, qtyOk, receiveProblem, type OrderInfo, type ReturnLine } from "./salesReturnsCore";

const ITEMS: OrderInfo["items"] = [{ id: 1, description: "كرسي", qty: "10.000", unitPrice: "100.00", returnable: "4.000" }, { id: 2, description: "ترابيزة", qty: "2.000", unitPrice: "300.00", returnable: "2.000" }];
const line = (o: Partial<ReturnLine> = {}): ReturnLine => ({ id: 1, orderItemId: 1, itemId: 1, description: "كرسي", qtyRequested: "3.000", qtyReceived: "3.000", qtyGood: null, qtyScrap: null, unitPrice: "100.00", unitCost: null, creditAmount: null, note: null, ...o });
const F = { canRequest: false, canWarehouse: false, canDecide: false };

describe("qtyOk", () => {
  it("بيقبل أرقام لحد 3 خانات عشرية بس", () => {
    expect(qtyOk("3")).toBe(true);
    expect(qtyOk("0.125")).toBe(true);
    expect(qtyOk("0.1255")).toBe(false);
    expect(qtyOk("-1")).toBe(false);
    expect(qtyOk("1e3")).toBe(false);
    expect(qtyOk("")).toBe(false);
  });
});

describe("newProblem", () => {
  it("السبب الأول، وبعدين لازم صنف واحد على الأقل", () => {
    expect(newProblem("", { 1: "1" }, ITEMS)).toBe("reason");
    expect(newProblem("عيب تصنيع", {}, ITEMS)).toBe("no_lines");
    expect(newProblem("عيب تصنيع", { 1: "  " }, ITEMS)).toBe("no_lines");
  });
  it("كمية صفر أو غلط أو أكبر من المتاح بتترفض", () => {
    expect(newProblem("عيب تصنيع", { 1: "0" }, ITEMS)).toBe("bad_qty");
    expect(newProblem("عيب تصنيع", { 1: "1.2345" }, ITEMS)).toBe("bad_qty");
    expect(newProblem("عيب تصنيع", { 1: "4.001" }, ITEMS)).toBe("over");
  });
  it("الطلب السليم (بعض الأصناف بس) يعدّي", () => {
    expect(newProblem("عيب تصنيع", { 1: "4", 2: "" }, ITEMS)).toBeNull();
  });
});

describe("receiveProblem", () => {
  it("لازم مخزن، والمستلم صفر أو أكتر ومش أكبر من المطلوب", () => {
    expect(receiveProblem("", [line()], { 1: "3" })).toBe("no_wh");
    expect(receiveProblem("5", [line()], { 1: "x" })).toBe("bad_qty");
    expect(receiveProblem("5", [line()], { 1: "3.001" })).toBe("over");
    expect(receiveProblem("5", [line()], { 1: "0" })).toBeNull();
    expect(receiveProblem("5", [line()], { 1: "2.5" })).toBeNull();
  });
});

describe("inspectProblem", () => {
  it("الصالح + التالف لازم يساووا المستلم بالظبط (من غير أخطاء الفاصلة العائمة)", () => {
    expect(inspectProblem([line()], { 1: { good: "2", scrap: "1" } })).toBeNull();
    expect(inspectProblem([line()], { 1: { good: "2", scrap: "0.5" } })).toBe("mismatch");
    expect(inspectProblem([line({ qtyReceived: "0.3" })], { 1: { good: "0.1", scrap: "0.2" } })).toBeNull();
    expect(inspectProblem([line()], { 1: { good: "a", scrap: "0" } })).toBe("bad_qty");
    expect(inspectProblem([line()], {})).toBe("bad_qty");
  });
});

describe("nextStepFor / cancellable", () => {
  it("كل دور يشوف خطوته بس", () => {
    expect(nextStepFor("requested", { ...F, canWarehouse: true })).toBe("receive");
    expect(nextStepFor("received", { ...F, canWarehouse: true })).toBe("inspect");
    expect(nextStepFor("inspected", { ...F, canWarehouse: true })).toBeNull();
    expect(nextStepFor("inspected", { ...F, canDecide: true })).toBe("decide");
    expect(nextStepFor("requested", { ...F, canRequest: true })).toBeNull();
    expect(nextStepFor("approved", { canRequest: true, canWarehouse: true, canDecide: true })).toBeNull();
  });
  it("الإلغاء قبل الفحص بس", () => {
    expect(cancellable("requested", { ...F, canRequest: true })).toBe(true);
    expect(cancellable("received", { ...F, canWarehouse: true })).toBe(true);
    expect(cancellable("inspected", { ...F, canDecide: true, canRequest: true })).toBe(false);
    expect(cancellable("approved", { ...F, canRequest: true })).toBe(false);
    expect(cancellable("requested", F)).toBe(false);
  });
});
