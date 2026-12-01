import { describe, expect, it } from "vitest";
import { cancellable, newProblem, nextStepFor, previewTotal, qtyOk, returnableReceipt, type ReceiptInfo } from "./supplierReturnsCore";

const LINES: ReceiptInfo["lines"] = [
  { id: 1, description: "خشب", unit: "م", accepted: "10.000", unitPrice: "50.00", committed: "0", returnable: "4.000" },
  { id: 2, description: "مسامير", unit: "كجم", accepted: "5.000", unitPrice: "20.00", committed: "0", returnable: "5.000" },
];
const F = { canRequest: false, canDecide: false, canWarehouse: false };

describe("qtyOk", () => {
  it("أرقام لحد 3 خانات عشرية بس", () => {
    expect(qtyOk("2")).toBe(true);
    expect(qtyOk("0.125")).toBe(true);
    expect(qtyOk("0.1255")).toBe(false);
    expect(qtyOk("-1")).toBe(false);
    expect(qtyOk("")).toBe(false);
    expect(qtyOk("1e2")).toBe(false);
  });
});

describe("newProblem", () => {
  it("السبب أول، وبعدين صنف واحد على الأقل", () => {
    expect(newProblem("", { 1: "1" }, LINES)).toBe("reason");
    expect(newProblem("عيب جودة", {}, LINES)).toBe("no_lines");
    expect(newProblem("عيب جودة", { 1: "  " }, LINES)).toBe("no_lines");
  });
  it("صفر أو غلط أو أكبر من المتاح مرفوض", () => {
    expect(newProblem("عيب جودة", { 1: "0" }, LINES)).toBe("bad_qty");
    expect(newProblem("عيب جودة", { 1: "1.2345" }, LINES)).toBe("bad_qty");
    expect(newProblem("عيب جودة", { 1: "4.001" }, LINES)).toBe("over");
  });
  it("الطلب السليم يعدّي (بعض البنود بس)", () => {
    expect(newProblem("عيب جودة", { 1: "4", 2: "" }, LINES)).toBeNull();
  });
});

describe("previewTotal", () => {
  it("مجموع الكمية × السعر للبنود الصحيحة بس", () => {
    expect(previewTotal({ 1: "2", 2: "1.5" }, LINES)).toBe(130);
    expect(previewTotal({ 1: "x", 2: "" }, LINES)).toBe(0);
  });
});

describe("nextStepFor / cancellable", () => {
  it("الاعتماد للمعتمد، والصرف للمخازن، وكل واحد خطوته بس", () => {
    expect(nextStepFor("requested", { ...F, canDecide: true })).toBe("decide");
    expect(nextStepFor("requested", { ...F, canWarehouse: true })).toBeNull();
    expect(nextStepFor("approved", { ...F, canWarehouse: true })).toBe("dispatch");
    expect(nextStepFor("approved", { ...F, canDecide: true })).toBeNull();
    expect(nextStepFor("dispatched", { canRequest: true, canDecide: true, canWarehouse: true })).toBeNull();
  });
  it("الإلغاء قبل الصرف بس", () => {
    expect(cancellable("requested", { ...F, canRequest: true })).toBe(true);
    expect(cancellable("approved", { ...F, canDecide: true })).toBe(true);
    expect(cancellable("dispatched", { ...F, canRequest: true })).toBe(false);
    expect(cancellable("rejected", { ...F, canDecide: true })).toBe(false);
    expect(cancellable("requested", F)).toBe(false);
  });
  it("الإيصال المقبول (كليًا أو جزئيًا) بس", () => {
    expect(returnableReceipt("accepted")).toBe(true);
    expect(returnableReceipt("partially_accepted")).toBe(true);
    expect(returnableReceipt("rejected")).toBe(false);
    expect(returnableReceipt("pending_inspection")).toBe(false);
  });
});
