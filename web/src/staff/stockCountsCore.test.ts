import { describe, expect, it } from "vitest";
import { diffOf, estimatedValue, reasonOk, submitProblem, tally, type CountLine, type Draft } from "./stockCountsCore";

const L = (id: number, sys: string, over: Partial<CountLine> = {}): CountLine => ({ id, itemId: id, itemName: "x", unit: null, abcClass: "A", systemQty: sys, countedQty: null, unitCost: "10", diffReason: null, ...over });
const D = (m: Record<number, Draft>) => new Map(Object.entries(m).map(([k, v]) => [Number(k), v] as const));

describe("الفرق", () => {
  it("المعدود − رصيد النظام، وnull لو لسه مش معدود أو غلط", () => {
    expect(diffOf(L(1, "10"), undefined)).toBeNull();
    expect(diffOf(L(1, "10"), { counted: "", reason: "" })).toBeNull();
    expect(diffOf(L(1, "10"), { counted: "abc", reason: "" })).toBeNull();
    expect(diffOf(L(1, "10"), { counted: "8.5", reason: "" })).toBe(-1.5);
    expect(diffOf(L(1, "10"), { counted: "12", reason: "" })).toBe(2);
    expect(diffOf(L(1, "10", { countedQty: "10.000" }), undefined)).toBe(0);
  });
});

describe("مشاكل التسليم", () => {
  const lines = [L(1, "10"), L(2, "5")];
  it("سطر مش معدود = uncounted", () => {
    expect(submitProblem(lines, D({ 1: { counted: "10", reason: "" } }))).toBe("uncounted");
  });
  it("كمية سالبة أو أكتر من 3 أرقام = bad", () => {
    expect(submitProblem(lines, D({ 1: { counted: "-1", reason: "سبب" }, 2: { counted: "5", reason: "" } }))).toBe("bad");
    expect(submitProblem(lines, D({ 1: { counted: "10.0001", reason: "سبب" }, 2: { counted: "5", reason: "" } }))).toBe("bad");
  });
  it("فرق من غير سبب = reason، ومعاه سبب سليم", () => {
    expect(submitProblem(lines, D({ 1: { counted: "9", reason: "" }, 2: { counted: "5", reason: "" } }))).toBe("reason");
    expect(submitProblem(lines, D({ 1: { counted: "9", reason: "ab" }, 2: { counted: "5", reason: "" } }))).toBe("reason");
    expect(submitProblem(lines, D({ 1: { counted: "9", reason: "تالف" }, 2: { counted: "5", reason: "" } }))).toBeNull();
  });
  it("مطابق بالكامل من غير أسباب = سليم، وصفر معدود مقبول بسبب", () => {
    expect(submitProblem(lines, D({ 1: { counted: "10", reason: "" }, 2: { counted: "5", reason: "" } }))).toBeNull();
    expect(submitProblem([L(1, "3")], D({ 1: { counted: "0", reason: "مش موجود" } }))).toBeNull();
  });
});

describe("العدّاد وقيمة الفرق", () => {
  it("عدّاد المعدود والفروق، وقيمة تقديرية بالتكلفة", () => {
    const lines = [L(1, "10"), L(2, "5", { unitCost: "20" }), L(3, "1")];
    const d = D({ 1: { counted: "9", reason: "x" }, 2: { counted: "7", reason: "y" } });
    expect(tally(lines, d)).toEqual({ counted: 2, total: 3, diffs: 2 });
    expect(estimatedValue(lines, d)).toBe(1 * 10 + 2 * 20);
  });
  it("reasonOk", () => {
    expect(reasonOk(" ab ")).toBe(false);
    expect(reasonOk("abc")).toBe(true);
  });
});
