import { describe, expect, it } from "vitest";
import { draftProblem, n3, reasonOk, recvProblem, routeOk, type TrLine } from "./transfersWhCore";

const AV = new Map([[1, 100], [2, 5]]);
const line = (id: number, sent: string): TrLine => ({ id, itemId: id, itemName: "x", unit: null, qtySent: sent, qtyReceived: null, diffReason: null });

describe("المسارات", () => {
  it("نفس النوع، خام→تحت التشغيل، تحت التشغيل→تام، تحت التشغيل→خام مسموح، والباقي لأ", () => {
    expect(routeOk("raw", "raw")).toBe(true);
    expect(routeOk("raw", "wip")).toBe(true);
    expect(routeOk("wip", "finished")).toBe(true);
    expect(routeOk("wip", "raw")).toBe(true);
    expect(routeOk("raw", "finished")).toBe(false);
    expect(routeOk("finished", "wip")).toBe(false);
    expect(routeOk("finished", "raw")).toBe(false);
  });
});

describe("مسودة التحويل", () => {
  it("بترجّع أول مشكلة بالترتيب", () => {
    expect(draftProblem(null, 2, [], AV)).toBe("from");
    expect(draftProblem(1, null, [], AV)).toBe("to");
    expect(draftProblem(1, 1, [{ itemId: "1", qty: "1" }], AV)).toBe("same");
    expect(draftProblem(1, 2, [{ itemId: "", qty: "" }], AV)).toBe("empty");
    expect(draftProblem(1, 2, [{ itemId: "1", qty: "0" }], AV)).toBe("qty");
    expect(draftProblem(1, 2, [{ itemId: "", qty: "3" }], AV)).toBe("qty");
    expect(draftProblem(1, 2, [{ itemId: "1", qty: "1" }, { itemId: "1", qty: "2" }], AV)).toBe("dup");
    expect(draftProblem(1, 2, [{ itemId: "2", qty: "5.001" }], AV)).toBe("over");
    expect(draftProblem(1, 2, [{ itemId: "2", qty: "5" }, { itemId: "1", qty: "99.5" }], AV)).toBeNull();
  });
  it("صنف مش في المخزن المرسل (متاح صفر) = over", () => {
    expect(draftProblem(1, 2, [{ itemId: "9", qty: "1" }], AV)).toBe("over");
  });
});

describe("الاستلام", () => {
  const L = [line(1, "10"), line(2, "4")];
  it("الاستلام الكامل من غير سبب سليم", () => {
    expect(recvProblem(L, [{ lineId: 1, received: "10", reason: "" }, { lineId: 2, received: "4", reason: "" }])).toBeNull();
  });
  it("النقص بيحتاج سبب 3 حروف، والزيادة مرفوضة، والفاضي/السالب غلط", () => {
    expect(recvProblem(L, [{ lineId: 1, received: "9", reason: "" }, { lineId: 2, received: "4", reason: "" }])).toBe("reason");
    expect(recvProblem(L, [{ lineId: 1, received: "9", reason: "تلف" }, { lineId: 2, received: "4", reason: "" }])).toBeNull();
    expect(recvProblem(L, [{ lineId: 1, received: "10.001", reason: "" }, { lineId: 2, received: "4", reason: "" }])).toBe("over");
    expect(recvProblem(L, [{ lineId: 1, received: "", reason: "" }, { lineId: 2, received: "4", reason: "" }])).toBe("bad");
    expect(recvProblem(L, [{ lineId: 1, received: "-1", reason: "xxx" }, { lineId: 2, received: "4", reason: "" }])).toBe("bad");
  });
  it("استلام صفر بسبب مقبول (الصنف كله ناقص)", () => {
    expect(recvProblem([line(1, "3")], [{ lineId: 1, received: "0", reason: "ماوصلش" }])).toBeNull();
  });
  it("n3 وreasonOk", () => {
    expect(n3("1.00049")).toBe(1);
    expect(n3("abc")).toBe(0);
    expect(reasonOk("  ab ")).toBe(false);
    expect(reasonOk("abc")).toBe(true);
  });
});
