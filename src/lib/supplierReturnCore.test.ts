import { describe, expect, it } from "vitest";
import {
  RTV_VIEW_ROLES, canTransition, cancelAllowed, debitNoteEntryLines, deciderAllowed, dispatcherAllowed, isClosed, lineCents, poReturnable, reasonOk, requestProblem,
  requesterAllowed, returnableMilli, rtvNumber, totalCents,
} from "./supplierReturnCore";

describe("مسار حالات مرتجع المورد", () => {
  it("المسموح بس: requested→approved→dispatched، والرفض/الإلغاء بشروط", () => {
    expect(canTransition("requested", "approved")).toBe(true);
    expect(canTransition("approved", "dispatched")).toBe(true);
    expect(canTransition("requested", "dispatched")).toBe(false);
    expect(canTransition("approved", "rejected")).toBe(false);
    expect(canTransition("approved", "cancelled")).toBe(true);
    for (const s of ["dispatched", "rejected", "cancelled"]) {
      expect(isClosed(s)).toBe(true);
      expect(canTransition(s, "requested")).toBe(false);
    }
  });
});

describe("الأدوار وفصل الواجبات (COSO)", () => {
  it("الطلب للمشتريات والإدارة العليا بس", () => {
    for (const r of ["buyer", "purchasing_manager", "chairman", "executive_manager"]) expect(requesterAllowed(r), r).toBe(true);
    for (const r of ["storekeeper", "sales_manager", "accountant", "hr"]) expect(requesterAllowed(r), r).toBe(false);
  });
  it("الاعتماد: مدير المشتريات أو الإدارة، ومش لطلبه (الإدارة العليا معفية)، والـbuyer لأ", () => {
    expect(deciderAllowed("purchasing_manager", 5, 9)).toBe(true);
    expect(deciderAllowed("purchasing_manager", 9, 9)).toBe(false);
    expect(deciderAllowed("chairman", 9, 9)).toBe(true);
    expect(deciderAllowed("executive_manager", 9, 9)).toBe(true);
    expect(deciderAllowed("buyer", 5, 9)).toBe(false);
    expect(deciderAllowed("storekeeper", 5, 9)).toBe(false);
  });
  it("الصرف: المخازن بس، واللي طلب المرتجع مايصرفوش (الإدارة العليا معفية)", () => {
    expect(dispatcherAllowed("storekeeper", 5, 9)).toBe(true);
    expect(dispatcherAllowed("warehouse_manager", 9, 9)).toBe(false);
    expect(dispatcherAllowed("chairman", 9, 9)).toBe(true);
    expect(dispatcherAllowed("purchasing_manager", 5, 9)).toBe(false);
    expect(dispatcherAllowed("buyer", 5, 9)).toBe(false);
  });
  it("الإلغاء قبل الصرف بس، لصاحب الطلب أو مدير المشتريات أو الإدارة", () => {
    expect(cancelAllowed("buyer", 9, 9, "requested")).toBe(true);
    expect(cancelAllowed("buyer", 5, 9, "requested")).toBe(false);
    expect(cancelAllowed("purchasing_manager", 5, 9, "approved")).toBe(true);
    expect(cancelAllowed("chairman", 5, 9, "dispatched")).toBe(false);
    expect(cancelAllowed("chairman", 5, 9, "rejected")).toBe(false);
  });
  it("مين يشوف الشاشة", () => {
    for (const r of ["buyer", "purchasing_manager", "storekeeper", "warehouse_manager", "chairman", "executive_manager"]) expect(RTV_VIEW_ROLES).toContain(r);
    for (const r of ["sales_manager", "hr", "accountant", "online_seller"]) expect(RTV_VIEW_ROLES).not.toContain(r);
  });
});

describe("المتاح للإرجاع", () => {
  it("المقبول − (طلب + معتمد + مصروف)، والمرفوض والملغي مايتحسبوش", () => {
    expect(returnableMilli("10.000", [])).toBe(10000);
    expect(returnableMilli("10.000", [{ status: "requested", qty: "3.000" }, { status: "dispatched", qty: "2.500" }])).toBe(4500);
    expect(returnableMilli("10.000", [{ status: "rejected", qty: "9" }, { status: "cancelled", qty: "9" }])).toBe(10000);
    expect(returnableMilli("1.000", [{ status: "approved", qty: "5" }])).toBe(0);
    expect(returnableMilli(null, [])).toBe(0);
  });
  it("مفيش أخطاء فاصلة عائمة (0.1 + 0.2)", () => {
    expect(returnableMilli("0.300", [{ status: "requested", qty: "0.100" }, { status: "approved", qty: "0.200" }])).toBe(0);
  });
});

describe("التحقق من الطلب", () => {
  const L = (id: number, qty: string) => ({ receiptLineId: id, qty });
  it("السبب والأصناف والكميات", () => {
    expect(requestProblem("", [L(1, "1")])).toBe("bad_reason");
    expect(reasonOk("ab")).toBe(false);
    expect(requestProblem("عيب تصنيع", [])).toBe("no_lines");
    expect(requestProblem("عيب تصنيع", [L(1, "1"), L(1, "2")])).toBe("dup");
    expect(requestProblem("عيب تصنيع", [L(1, "0")])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", [L(1, "1.2345")])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", [L(1, "-1")])).toBe("bad_qty");
    expect(requestProblem("عيب تصنيع", Array.from({ length: 101 }, (_, i) => L(i + 1, "1")))).toBe("too_many");
    expect(requestProblem("عيب تصنيع", [L(1, "2.5"), L(2, "1")])).toBeNull();
  });
});

describe("أمر الشراء والترقيم", () => {
  it("المرتجع على أمر اتستلم منه بس", () => {
    expect(poReturnable("received")).toBe(true);
    expect(poReturnable("partially_received")).toBe(true);
    for (const s of ["draft", "approved", "sent", "cancelled", "pending_approval"]) expect(poReturnable(s), s).toBe(false);
  });
  it("RTV بـ6 خانات", () => {
    expect(rtvNumber(7)).toBe("RTV-000007");
  });
});

describe("القيمة والقيد العكسي", () => {
  it("بسعر أمر الشراء بالقروش من غير تقريب عائم", () => {
    expect(lineCents("3", "10.00")).toBe(3000n);
    expect(lineCents("0.333", "3.00")).toBe(100n);
    expect(totalCents([{ qty: "2", unitPrice: "5.50" }, { qty: "1.5", unitPrice: "10.00" }])).toBe(2600n);
  });
  it("القيد: مدين الموردين بالإجمالي ودائن حساب المخزون لكل نوع، ومتوازن", () => {
    const ids = new Map([["2110", 1], ["1150", 2]]);
    const lines = debitNoteEntryLines(ids, new Map([["1150", 12345n]]), "m", (c) => `${c / 100n}.${String(c % 100n).padStart(2, "0")}`);
    expect(lines).toEqual([{ accountId: 1, debit: "123.45", memo: "m" }, { accountId: 2, credit: "123.45", memo: "m" }]);
    const two = debitNoteEntryLines(new Map([["2110", 1], ["1150", 2], ["1160", 3]]), new Map([["1150", 100n], ["1160", 250n]]), "m", (c) => String(c));
    const d = two.reduce((s, l) => s + BigInt(l.debit ?? 0), 0n);
    const c = two.reduce((s, l) => s + BigInt(l.credit ?? 0), 0n);
    expect(d).toBe(350n);
    expect(c).toBe(350n);
  });
});
