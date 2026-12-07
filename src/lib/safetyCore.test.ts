import { describe, expect, it } from "vitest";
import {
  ackDueAt, ackHoursFrom, classifyOrders, cleanNotice, followupTaskText, normalizeLot, portalNoticeText, progressOf, recipientState, taskPriority,
  SAFETY_MANAGE_ROLES, SAFETY_VIEW_ROLES, maskCompanies, maskManual, maskedCompany, type TraceOrder,
} from "./safetyCore";

const o = (orderId: number, orderNumber: string, status: string, portalCustomerId: number | null, extra: Partial<TraceOrder> = {}): TraceOrder => ({
  orderId, orderNumber, portalCustomerId, customerName: null, customerPhone: null, productName: "منتج", qty: "1", unit: "قطعة", status, ...extra,
});

describe("تنضيف إشعار السلامة", () => {
  const ok = { lot: " LOT-1 ", kind: "recall", title: "استدعاء دفعة", body: "نص الإشعار", actionRequired: " ", ackHours: "" };
  it("بيقبل ويشيل المسافات ويسيب المهلة والإجراء فاضيين", () => {
    expect(cleanNotice(ok)).toEqual({ ok: true, value: { lot: "LOT-1", kind: "recall", title: "استدعاء دفعة", body: "نص الإشعار", actionRequired: null, ackHours: null } });
  });
  it("بيرفض كل حقل غلط بسببه", () => {
    expect(cleanNotice({ ...ok, lot: "" })).toEqual({ ok: false, problem: "lot" });
    expect(cleanNotice({ ...ok, lot: "x".repeat(81) })).toEqual({ ok: false, problem: "lot" });
    expect(cleanNotice({ ...ok, kind: "boom" })).toEqual({ ok: false, problem: "kind" });
    expect(cleanNotice({ ...ok, title: "ab" })).toEqual({ ok: false, problem: "title" });
    expect(cleanNotice({ ...ok, body: "x".repeat(2001) })).toEqual({ ok: false, problem: "body" });
    expect(cleanNotice({ ...ok, actionRequired: "x".repeat(501) })).toEqual({ ok: false, problem: "action" });
    expect(cleanNotice({ ...ok, ackHours: 0 })).toEqual({ ok: false, problem: "hours" });
    expect(cleanNotice({ ...ok, ackHours: 169 })).toEqual({ ok: false, problem: "hours" });
    expect(cleanNotice({ ...ok, ackHours: 2.5 })).toEqual({ ok: false, problem: "hours" });
  });
  it("مهلة صحيحة بتتحفظ", () => {
    const r = cleanNotice({ ...ok, ackHours: "48" });
    expect(r.ok && r.value.ackHours).toBe(48);
  });
});

describe("المهلة والتطبيع", () => {
  it("مهلة الإعدادات 1..168 وإلا 24", () => {
    expect(ackHoursFrom("6")).toBe(6);
    expect(ackHoursFrom("0")).toBe(24);
    expect(ackHoursFrom("999")).toBe(24);
    expect(ackHoursFrom(undefined)).toBe(24);
    expect(ackDueAt(new Date("2026-01-01T00:00:00Z"), 24).toISOString()).toBe("2026-01-02T00:00:00.000Z");
  });
  it("رقم التشغيلة من غير حساسية لحالة الحروف والمسافات", () => {
    expect(normalizeLot("  lot-7a ")).toBe("LOT-7A");
  });
});

describe("تصنيف أوامر التشغيلة", () => {
  it("بوابة / يدوي / لسه في المصنع، والملغي بيتجاهل، والمكرر مرة واحدة", () => {
    const a = classifyOrders([
      o(1, "PO-2", "delivered_customer", 5),
      o(2, "PO-1", "closed", 5),
      o(2, "PO-1", "closed", 5),
      o(3, "PO-3", "delivery_pending_customer", 7),
      o(4, "PO-4", "delivered_customer", null, { customerName: "عميل مباشر", customerPhone: "010" }),
      o(5, "PO-5", "in_production", 5),
      o(6, "PO-6", "cancelled", 5),
    ]);
    expect(a.companies).toEqual([{ companyId: 5, orderNumbers: ["PO-1", "PO-2"] }, { companyId: 7, orderNumbers: ["PO-3"] }]);
    expect(a.manual).toEqual([{ orderNumber: "PO-4", customerName: "عميل مباشر", customerPhone: "010", productName: "منتج" }]);
    expect(a.held).toEqual(["PO-5"]);
    expect(a.totalOrders).toBe(5);
  });
  it("تشغيلة من غير أوامر = صفر", () => {
    expect(classifyOrders([]).totalOrders).toBe(0);
  });
});

describe("حالة المستلم والتقدّم", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  it("أقرّ / منتظر / متأخر", () => {
    expect(recipientState("acknowledged", new Date("2020-01-01"), now)).toBe("acknowledged");
    expect(recipientState("pending", new Date("2026-06-02T00:00:00Z"), now)).toBe("pending");
    expect(recipientState("pending", new Date("2026-06-01T11:00:00Z"), now)).toBe("overdue");
  });
  it("النسبة والأعداد", () => {
    const p = progressOf([
      { status: "acknowledged", dueAt: null },
      { status: "pending", dueAt: new Date("2026-06-02T00:00:00Z") },
      { status: "pending", dueAt: new Date("2026-05-31T00:00:00Z") },
      { status: "acknowledged", dueAt: null },
    ], now);
    expect(p).toEqual({ total: 4, acknowledged: 2, pending: 1, overdue: 1, pct: 50 });
    expect(progressOf([], now).pct).toBe(0);
  });
});

describe("النصوص والأولوية والأدوار", () => {
  it("نص العميل فيه التشغيلة والطلبات والمطلوب والمهلة", () => {
    const t = portalNoticeText({ kind: "recall", title: "دفعة ملوثة", body: "تفاصيل", actionRequired: "أوقف البيع", lot: "L1", orderNumbers: ["PO-1", "PO-2"], hours: 24 });
    expect(t.title).toBe("استدعاء منتج: دفعة ملوثة");
    expect(t.body).toContain("L1");
    expect(t.body).toContain("PO-1، PO-2");
    expect(t.body).toContain("المطلوب منك: أوقف البيع");
    expect(t.body).toContain("24 ساعة");
    expect(portalNoticeText({ kind: "info", title: "x y z", body: "تفاصيل", actionRequired: null, lot: "L", orderNumbers: ["A"], hours: 6 }).body).not.toContain("المطلوب منك");
  });
  it("مهمة المتابعة باسم الشركة والتشغيلة", () => {
    const t = followupTaskText({ kind: "safety", title: "تنبيه", lot: "L9", company: "شركة س", orderNumbers: ["PO-9"], hours: 12 });
    expect(t.title).toContain("شركة س");
    expect(t.title).toContain("L9");
    expect(t.description).toContain("12 ساعة");
  });
  it("الاستدعاء عاجل والتنبيه عالي والمعلومات عادي", () => {
    expect(taskPriority("recall")).toBe("urgent");
    expect(taskPriority("safety")).toBe("high");
    expect(taskPriority("info")).toBe("normal");
  });
  it("المشاهدة = الإدارة + مدير المبيعات", () => {
    for (const r of SAFETY_MANAGE_ROLES) expect(SAFETY_VIEW_ROLES).toContain(r);
    expect(SAFETY_VIEW_ROLES).toContain("sales_manager");
    expect(SAFETY_MANAGE_ROLES).not.toContain("sales_manager");
  });
});

describe("إخفاء هوية العملاء عن أدوار الأرضية", () => {
  it("بيبدّل الاسم بترقيم ويشيل الاسم والتليفون، ومن غير إخفاء الحاجة زي ما هي", () => {
    const cs = [{ company: "شركة س", n: 1 }, { company: "شركة ص", n: 2 }];
    expect(maskCompanies(cs, true)).toEqual([{ company: maskedCompany(0), n: 1 }, { company: maskedCompany(1), n: 2 }]);
    expect(maskCompanies(cs, false)).toEqual(cs);
    const ms = [{ orderNumber: "PO-1", customerName: "عميل", customerPhone: "010" }];
    expect(maskManual(ms, true)).toEqual([{ orderNumber: "PO-1", customerName: null, customerPhone: null }]);
    expect(maskManual(ms, false)).toEqual(ms);
  });
});
