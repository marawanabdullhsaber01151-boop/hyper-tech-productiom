import { describe, expect, it } from "vitest";
import { PARENT_LINK_MESSAGES, WIP_ORDER_DONE_STATUSES, isWipOrderOpen, netWipNeed, parentLinkError } from "./wipNettingCore";
import { CANONICAL_PRODUCTION_STATUSES } from "../domain/production-lifecycle";

describe("netWipNeed: الاحتياج الصافي بعد المتاح والاستلامات المجدولة", () => {
  it("من غير أوامر مفتوحة: الصافي = النقص", () => {
    expect(netWipNeed({ requested: 100, available: 30, open: [] })).toEqual({ shortage: 70, scheduled: 0, toOrder: 70 });
  });
  it("أمر مفتوح بيغطي جزء: الباقي بس يتطلب", () => {
    expect(netWipNeed({ requested: 100, available: 30, open: [{ qty: 50 }] })).toEqual({ shortage: 70, scheduled: 50, toOrder: 20 });
  });
  it("أمر مفتوح بيغطي كله أو أكتر: مفيش حاجة تتطلب (مش سالب)", () => {
    expect(netWipNeed({ requested: 100, available: 30, open: [{ qty: 70 }] }).toOrder).toBe(0);
    expect(netWipNeed({ requested: 100, available: 30, open: [{ qty: 200 }] }).toOrder).toBe(0);
  });
  it("المتاح أكبر من المطلوب: مفيش نقص", () => {
    expect(netWipNeed({ requested: 10, available: 50, open: [] })).toEqual({ shortage: 0, scheduled: 0, toOrder: 0 });
  });
  it("وحدة العدّ بتتقرّب لأعلى لعدد صحيح، والمستمرة لا", () => {
    expect(netWipNeed({ requested: 10.4, available: 0, unit: "قطعة", open: [] }).toOrder).toBe(11);
    expect(netWipNeed({ requested: 10.4, available: 0, unit: "كجم", open: [] }).toOrder).toBe(10.4);
    expect(netWipNeed({ requested: 10, available: 0, unit: "pcs", open: [{ qty: 3.0000001 }] }).toOrder).toBe(7);
  });
  it("قيم غير رقمية أو سالبة بتتعامل كصفر", () => {
    expect(netWipNeed({ requested: Number.NaN, available: 0, open: [] }).toOrder).toBe(0);
    expect(netWipNeed({ requested: 10, available: -5, open: [{ qty: -3 }] })).toEqual({ shortage: 10, scheduled: 0, toOrder: 10 });
  });
  it("خاصية: الصافي ≥ 0 ومش أكبر من النقص، وزيادة الاستلام المجدول ما بتزودش الطلب (500 حالة)", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 500; i++) {
      const requested = Math.round(rnd() * 1000) / 10;
      const available = Math.round(rnd() * 1000) / 10;
      const q1 = Math.round(rnd() * 500) / 10;
      const q2 = Math.round(rnd() * 500) / 10;
      const a = netWipNeed({ requested, available, open: [{ qty: q1 }] });
      const b = netWipNeed({ requested, available, open: [{ qty: q1 }, { qty: q2 }] });
      expect(a.toOrder).toBeGreaterThanOrEqual(0);
      expect(a.toOrder).toBeLessThanOrEqual(a.shortage + 1e-9);
      expect(b.toOrder).toBeLessThanOrEqual(a.toOrder + 1e-9);
      expect(Number.isNaN(a.toOrder)).toBe(false);
    }
  });
});

describe("حالات الأمر المفتوح والمقفول", () => {
  it("كل حالة منتهية موجودة فعلًا في حالات دورة الإنتاج (مفيش اسم غلط)", () => {
    for (const s of WIP_ORDER_DONE_STATUSES) expect((CANONICAL_PRODUCTION_STATUSES as readonly string[]).includes(s)).toBe(true);
  });
  it("«completed» لسه مفتوح (الناتج مادخلش المخزن)، والتسليم للمخزن والإلغاء مقفول", () => {
    expect(isWipOrderOpen("completed")).toBe(true);
    expect(isWipOrderOpen("in_production")).toBe(true);
    expect(isWipOrderOpen("delivered_warehouse")).toBe(false);
    expect(isWipOrderOpen("cancelled")).toBe(false);
    expect(isWipOrderOpen(undefined)).toBe(false);
  });
});

describe("parentLinkError: التحقق من الأمر الأصل", () => {
  it("مفتوح = سليم، غير موجود/مقفول/نفسه = رفض برسالة", () => {
    expect(parentLinkError({ id: 5, status: "claimed" })).toBeNull();
    expect(parentLinkError(null)).toBe("PARENT_NOT_FOUND");
    expect(parentLinkError({ id: 5, status: "cancelled" })).toBe("PARENT_DONE");
    expect(parentLinkError({ id: 5, status: "claimed" }, 5)).toBe("PARENT_SELF");
    for (const m of Object.values(PARENT_LINK_MESSAGES)) expect(m.length).toBeGreaterThan(10);
  });
});
