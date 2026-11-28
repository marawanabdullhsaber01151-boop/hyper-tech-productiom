/** @format */
import { describe, expect, it } from "vitest";
import { cancelAllowed, MAX_TRANSFER_LINES, normalizeLines, planReceipt, reasonProblem, receiverAllowed, routeProblem, transferNumber } from "./transferCore";

describe("routeProblem", () => {
  it("نفس النوع مسموح، والمسارات الإنتاجية الثلاثة", () => {
    for (const k of ["raw", "wip", "finished"] as const) expect(routeProblem(k, k)).toBeNull();
    expect(routeProblem("raw", "wip")).toBeNull();
    expect(routeProblem("wip", "finished")).toBeNull();
    expect(routeProblem("wip", "raw")).toBeNull();
  });
  it("باقي المسارات مرفوضة (خام ← تام مباشرة، تام ← أي حاجة)", () => {
    expect(routeProblem("raw", "finished")).toMatch(/مش مسموح/);
    expect(routeProblem("finished", "raw")).toMatch(/مش مسموح/);
    expect(routeProblem("finished", "wip")).toMatch(/مش مسموح/);
  });
});

describe("normalizeLines", () => {
  it("سطور صحيحة بتتحوّل للألف", () => {
    const r = normalizeLines([{ itemId: 1, qty: "2.5" }, { itemId: 2, qty: 3 }]);
    expect(r).toEqual({ ok: true, lines: [{ itemId: 1, qty: 2500 }, { itemId: 2, qty: 3000 }] });
  });
  it("فاضي أو أكتر من الحد", () => {
    expect(normalizeLines([]).ok).toBe(false);
    expect(normalizeLines(undefined).ok).toBe(false);
    expect(normalizeLines(Array.from({ length: MAX_TRANSFER_LINES + 1 }, (_, i) => ({ itemId: i + 1, qty: 1 }))).ok).toBe(false);
    expect(normalizeLines(Array.from({ length: MAX_TRANSFER_LINES }, (_, i) => ({ itemId: i + 1, qty: 1 }))).ok).toBe(true);
  });
  it("صنف متكرر، كمية صفر/سالبة/نص/كسور زيادة/ضخمة", () => {
    const dup = normalizeLines([{ itemId: 1, qty: 1 }, { itemId: 1, qty: 2 }]);
    expect(dup.ok).toBe(false);
    expect(!dup.ok && dup.message).toContain("متكرر");
    for (const q of [0, -1, "abc", "", NaN, 0.0001, 1e12]) expect(normalizeLines([{ itemId: 1, qty: q }]).ok).toBe(false);
    for (const id of [0, -2, 1.5, "x", undefined]) expect(normalizeLines([{ itemId: id, qty: 1 }]).ok).toBe(false);
  });
});

describe("planReceipt", () => {
  const lines = [{ id: 10, itemId: 1, sent: 5000 }, { id: 11, itemId: 2, sent: 2000 }];
  it("استلام كامل: من غير فرق ومن غير سبب", () => {
    const r = planReceipt(lines, [{ lineId: 10, qtyReceived: 5 }, { lineId: 11, qtyReceived: "2" }]);
    expect(r).toMatchObject({ ok: true, hasDiff: false });
    if (r.ok) expect(r.items.map((i) => i.shortage)).toEqual([0, 0]);
  });
  it("نقص من غير سبب مرفوض، وبالسبب بيرجع للمرسل", () => {
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: 4 }, { lineId: 11, qtyReceived: 2 }]).ok).toBe(false);
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: 4, diffReason: "ab" }, { lineId: 11, qtyReceived: 2 }]).ok).toBe(false);
    const r = planReceipt(lines, [{ lineId: 10, qtyReceived: 4, diffReason: "كيس مقطوع" }, { lineId: 11, qtyReceived: 2 }]);
    expect(r.ok && r.hasDiff).toBe(true);
    if (r.ok) expect(r.items[0]).toMatchObject({ received: 4000, shortage: 1000, reason: "كيس مقطوع" });
  });
  it("صفر واصل مسموح بسبب (كله رجع)", () => {
    const r = planReceipt(lines, [{ lineId: 10, qtyReceived: 0, diffReason: "مش موجود" }, { lineId: 11, qtyReceived: 2 }]);
    expect(r.ok).toBe(true);
  });
  it("الواصل أكتر من المرسل مرفوض", () => {
    const over = planReceipt(lines, [{ lineId: 10, qtyReceived: 5.001 }, { lineId: 11, qtyReceived: 2 }]);
    expect(over.ok).toBe(false);
    expect(!over.ok && over.message).toContain("أكبر");
  });
  it("سطر ناقص/زيادة/متكرر/كمية غلط", () => {
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: 5 }]).ok).toBe(false);
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: 5 }, { lineId: 10, qtyReceived: 5 }]).ok).toBe(false);
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: 5 }, { lineId: 99, qtyReceived: 1 }]).ok).toBe(false);
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: -1 }, { lineId: 11, qtyReceived: 2 }]).ok).toBe(false);
    expect(planReceipt(lines, [{ lineId: 10, qtyReceived: "x" }, { lineId: 11, qtyReceived: 2 }]).ok).toBe(false);
    expect(planReceipt(lines, "x").ok).toBe(false);
  });
});

describe("الصلاحيات", () => {
  it("اللي سلّم مايستلمش إلا الرئيس والمدير التنفيذي", () => {
    expect(receiverAllowed("storekeeper", 5, 5)).toBe(false);
    expect(receiverAllowed("warehouse_manager", 5, 5)).toBe(false);
    expect(receiverAllowed("storekeeper", 6, 5)).toBe(true);
    expect(receiverAllowed("chairman", 5, 5)).toBe(true);
    expect(receiverAllowed("executive_manager", 5, 5)).toBe(true);
    expect(receiverAllowed("storekeeper", 5, null)).toBe(true);
  });
  it("الإلغاء: المنشئ أو الإدارة، ومُرسَل بس", () => {
    expect(cancelAllowed("storekeeper", 5, 5, "sent")).toBe(true);
    expect(cancelAllowed("storekeeper", 6, 5, "sent")).toBe(false);
    expect(cancelAllowed("warehouse_manager", 6, 5, "sent")).toBe(true);
    expect(cancelAllowed("chairman", 6, 5, "sent")).toBe(true);
    expect(cancelAllowed("chairman", 6, 5, "received")).toBe(false);
    expect(cancelAllowed("chairman", 6, 5, "cancelled")).toBe(false);
  });
  it("سبب الرفض والإلغاء", () => {
    expect(reasonProblem("")).not.toBeNull();
    expect(reasonProblem("ab")).not.toBeNull();
    expect(reasonProblem(undefined)).not.toBeNull();
    expect(reasonProblem("x".repeat(301))).not.toBeNull();
    expect(reasonProblem("غلط في الصنف")).toBeNull();
  });
  it("الترقيم", () => {
    expect(transferNumber(7)).toBe("TRF-00007");
    expect(transferNumber(123456)).toBe("TRF-123456");
  });
});
