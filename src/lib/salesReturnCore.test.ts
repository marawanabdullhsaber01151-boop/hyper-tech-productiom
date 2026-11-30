import { describe, expect, it } from "vitest";
import { checkEntry } from "./ledgerCore";
import {
  canTransition, cancelAllowed, creditCentsForLine, creditNoteLines, deciderAllowed, goodCostCents, inspectProblem, isClosed, orderReturnable, reasonOk, receiveProblem,
  requestProblem, returnableMilli, returnNumber, warehouseStepAllowed, withinInvoice,
} from "./salesReturnCore";

describe("المرتجعات: الحالات والصلاحيات", () => {
  it("المسار الوحيد: طلب ← استلام ← فحص ← اعتماد/رفض، والإلغاء قبل الفحص", () => {
    expect(canTransition("requested", "received")).toBe(true);
    expect(canTransition("received", "inspected")).toBe(true);
    expect(canTransition("inspected", "approved")).toBe(true);
    expect(canTransition("inspected", "rejected")).toBe(true);
    expect(canTransition("requested", "approved")).toBe(false);
    expect(canTransition("received", "approved")).toBe(false);
    expect(canTransition("inspected", "cancelled")).toBe(false);
    expect(canTransition("approved", "requested")).toBe(false);
    expect(["approved", "rejected", "cancelled"].every(isClosed)).toBe(true);
    expect(isClosed("inspected")).toBe(false);
  });
  it("الأمر لازم يكون مشحون أو مسدد", () => {
    expect(orderReturnable("shipped")).toBe(true);
    expect(orderReturnable("paid")).toBe(true);
    for (const s of ["draft", "confirmed", "cancelled", "pending_approval"]) expect(orderReturnable(s)).toBe(false);
  });
  it("الاعتماد للإدارة العليا بس", () => {
    expect(deciderAllowed("chairman")).toBe(true);
    expect(deciderAllowed("executive_manager")).toBe(true);
    for (const r of ["sales_manager", "warehouse_manager", "storekeeper", "offline_seller"]) expect(deciderAllowed(r)).toBe(false);
  });
  it("فصل المهام: اللي طلب المرتجع مايستلمهوش، والإدارة العليا معفية", () => {
    expect(warehouseStepAllowed("storekeeper", 5, 9)).toBe(true);
    expect(warehouseStepAllowed("warehouse_manager", 9, 9)).toBe(false);
    expect(warehouseStepAllowed("executive_manager", 9, 9)).toBe(true);
    expect(warehouseStepAllowed("sales_manager", 1, 2)).toBe(false);
  });
  it("الإلغاء: صاحب الطلب أو الإدارة العليا وقبل الفحص بس", () => {
    expect(cancelAllowed("sales_manager", 3, 3, "requested")).toBe(true);
    expect(cancelAllowed("sales_manager", 4, 3, "requested")).toBe(false);
    expect(cancelAllowed("chairman", 4, 3, "received")).toBe(true);
    expect(cancelAllowed("chairman", 4, 3, "inspected")).toBe(false);
  });
  it("الترقيم والسبب", () => {
    expect(returnNumber(7)).toBe("RET-000007");
    expect(reasonOk("  ab ")).toBe(false);
    expect(reasonOk("تالف")).toBe(true);
  });
});

describe("طلب المرتجع", () => {
  it("بيرفض: سبب قصير، من غير أصناف، صنف مكرر، كمية صفر أو بأكتر من 3 خانات", () => {
    expect(requestProblem("x", [{ orderItemId: 1, qty: "1" }])).toBe("bad_reason");
    expect(requestProblem("عيب تصنيع", [])).toBe("no_lines");
    expect(requestProblem("عيب تصنيع", [{ orderItemId: 1, qty: "1" }, { orderItemId: 1, qty: "2" }])).toBe("dup");
    expect(requestProblem("عيب تصنيع", [{ orderItemId: 1, qty: "0" }])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", [{ orderItemId: 1, qty: "1.2345" }])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", [{ orderItemId: 1, qty: "-1" }])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", [{ orderItemId: 1, qty: "2.5" }])).toBeNull();
  });
  it("الكمية المتاحة للإرجاع بتخصم المفتوح بالمطلوب والمعتمد بالمستلم، وتتجاهل الملغي والمرفوض", () => {
    expect(returnableMilli("10", [])).toBe(10000);
    expect(returnableMilli("10", [
      { status: "requested", requested: "3", received: null },
      { status: "approved", requested: "5", received: "4" },
      { status: "cancelled", requested: "9", received: null },
      { status: "rejected", requested: "9", received: "9" },
    ])).toBe(3000);
    expect(returnableMilli("2", [{ status: "inspected", requested: "5", received: "5" }])).toBe(0);
  });
});

describe("الاستلام والفحص", () => {
  it("الاستلام: مايزيدش عن المطلوب، وسطر واحد على الأقل", () => {
    const l = (q: string, r = "5") => ({ lineId: 1, qtyReceived: q, requested: r });
    expect(receiveProblem([l("5")])).toBeNull();
    expect(receiveProblem([l("4.5"), l("0")])).toBeNull();
    expect(receiveProblem([l("5.001")])).toBe("over");
    expect(receiveProblem([l("0"), l("0")])).toBe("none_received");
    expect(receiveProblem([l("x")])).toBe("bad_qty");
  });
  it("الفحص: سليم + تالف = المستلم، والتالف له سبب", () => {
    const l = (g: string, s: string, note: string | null = null) => ({ lineId: 1, qtyReceived: "5", qtyGood: g, qtyScrap: s, note });
    expect(inspectProblem([l("5", "0")])).toBeNull();
    expect(inspectProblem([l("3", "2", "اتكسر في النقل")])).toBeNull();
    expect(inspectProblem([l("3", "1")])).toBe("split_mismatch");
    expect(inspectProblem([l("3", "2")])).toBe("scrap_note");
    expect(inspectProblem([l("3", "2", "x")])).toBe("scrap_note");
    expect(inspectProblem([l("a", "2")])).toBe("bad_qty");
  });
});

describe("القيمة المالية", () => {
  it("بدون خصم: كمية × سعر. وبخصم الأمر: متناسبة بتقريب مرة واحدة", () => {
    expect(creditCentsForLine("2", "50", 10000n, 10000n)).toBe(10000n);
    // أمر مجموعه 1000 بعد خصم لـ900: سطر 400 → 360
    expect(creditCentsForLine("4", "100", 100000n, 90000n)).toBe(36000n);
    expect(creditCentsForLine("0", "100", 100000n, 90000n)).toBe(0n);
    expect(creditCentsForLine("1", "100", 0n, 0n)).toBe(10000n);
  });
  it("مجموع كل المرتجعات ماينفعش يعدّي إجمالي الفاتورة", () => {
    expect(withinInvoice(5000n, 5000n, 10000n)).toBe(true);
    expect(withinInvoice(5000n, 5001n, 10000n)).toBe(false);
    // كل السطور مرتجعة بالكامل ≤ الإجمالي حتى مع تقريب السطور
    const sub = 30000n, tot = 28999n;
    const sum = ["1", "1", "1"].map(() => creditCentsForLine("1", "100", sub, tot)).reduce((a, b) => a + b, 0n);
    expect(sum <= tot + 2n).toBe(true);
  });
  it("تكلفة السليم بس، والغير مقيَّم مايتقيّدش بصفر", () => {
    expect(goodCostCents([{ qtyGood: "2", unitCost: "12.5" }, { qtyGood: "0", unitCost: "99" }, { qtyGood: "3", unitCost: "0" }, { qtyGood: "1", unitCost: null }])).toEqual({ cents: 2500n, unvalued: 2 });
  });
});


describe("قيد إشعار الدائن", () => {
  const IDS = new Map<string, number>([["4110", 1], ["1130", 2], ["5150", 3], ["1170", 4], ["1160", 5]]);
  const ACC = new Map([
    [1, { id: 1, code: "4110", name: "مردودات", type: "revenue" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
    [2, { id: 2, code: "1130", name: "عملاء", type: "asset" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
    [3, { id: 3, code: "5150", name: "تكلفة", type: "expense" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
    [4, { id: 4, code: "1170", name: "تام", type: "asset" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
  ]);
  it("إيراد وتكلفة: 4 أسطر متوازنة وصالحة", () => {
    const lines = creditNoteLines(IDS, { totalCents: 12000n, revenuePosted: true, goodCostCents: 7000n, cogsPosted: true, stockKind: "finished" }, "CN-1");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toEqual({ accountId: 1, debit: "120.00", memo: "CN-1" });
    expect(lines[1]).toEqual({ accountId: 2, credit: "120.00", memo: "CN-1" });
    expect(lines[2]).toEqual({ accountId: 4, debit: "70.00", memo: "CN-1" });
    expect(lines[3]).toEqual({ accountId: 3, credit: "70.00", memo: "CN-1" });
    expect(checkEntry({ entryDate: "2026-11-30", description: "إشعار دائن", lines }, ACC).issues).toEqual([]);
  });
  it("الإيراد مش متقيّد = من غير قيد إيراد، والتكلفة مش متقيّدة أو صفر = من غير قيد تكلفة", () => {
    expect(creditNoteLines(IDS, { totalCents: 500n, revenuePosted: false, goodCostCents: 0n, cogsPosted: false, stockKind: "finished" }, "m")).toEqual([]);
    expect(creditNoteLines(IDS, { totalCents: 500n, revenuePosted: true, goodCostCents: 0n, cogsPosted: true, stockKind: "finished" }, "m")).toHaveLength(2);
    expect(creditNoteLines(IDS, { totalCents: 500n, revenuePosted: true, goodCostCents: 100n, cogsPosted: false, stockKind: "finished" }, "m")).toHaveLength(2);
  });
});

describe("كشف الحساب مع إشعار الدائن", () => {
  it("إشعار الدائن بيخصم من الرصيد زي التحصيل، وبيتحط بعد الفاتورة وقبل التحصيل في نفس اليوم", async () => {
    const { buildStatement } = await import("./receivablesCore");
    const s = buildStatement([
      { kind: "payment", id: 1, date: "2026-11-30", number: "PAY-1", cents: 3000n, note: null },
      { kind: "credit_note", id: 1, date: "2026-11-30", number: "CN-000001", cents: 2000n, note: null },
      { kind: "invoice", id: 1, date: "2026-11-30", number: "SO-1", cents: 10000n, note: null },
    ], null, null);
    expect(s.lines.map((l) => l.kind)).toEqual(["invoice", "credit_note", "payment"]);
    expect(s.lines.map((l) => l.balanceCents)).toEqual([10000n, 8000n, 5000n]);
    expect(s.closingCents).toBe(5000n);
    expect(s.creditCents).toBe(5000n);
  });
});
