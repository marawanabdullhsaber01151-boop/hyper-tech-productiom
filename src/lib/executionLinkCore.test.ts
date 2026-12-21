import { describe, expect, it } from "vitest";
import { assessReceipt, batchGateError, beyondTolerance, toMilli } from "./executionLinkCore";

const base = { orderQty: "100", acceptedQty: null, unit: "piece", tolerancePct: 5 } as const;

describe("assessReceipt", () => {
  it("يقبل الكمية المطابقة من غير سبب", () => {
    const r = assessReceipt({ ...base, receivedQty: "100" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.exceedsTolerance).toBe(false);
      expect(r.varianceVsOrderMilli).toBe(0);
      expect(r.varianceVsAcceptedMilli).toBeNull();
    }
  });
  it("يرفض صفر وسالب وغير رقم", () => {
    for (const v of ["0", "-5", "abc", "", "NaN", "Infinity"]) {
      const r = assessReceipt({ ...base, receivedQty: v });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("RECEIVED_INVALID");
    }
  });
  it("وحدة العدّ لازم عدد صحيح", () => {
    const r = assessReceipt({ ...base, receivedQty: "99.5", reason: "كسر" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RECEIVED_NOT_WHOLE");
  });
  it("وحدة الوزن تقبل كسور", () => {
    const r = assessReceipt({ ...base, unit: "kg", receivedQty: "99.5" });
    expect(r.ok).toBe(true);
  });
  it("أكتر من ضعف الأمر = خطأ كتابة", () => {
    const r = assessReceipt({ ...base, receivedQty: "201", reason: "سبب طويل" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RECEIVED_TOO_LARGE");
  });
  it("فرق 5% بالظبط مسموح، أكتر يطلب سبب", () => {
    expect(assessReceipt({ ...base, receivedQty: "95" }).ok).toBe(true);
    expect(assessReceipt({ ...base, receivedQty: "105" }).ok).toBe(true);
    const r = assessReceipt({ ...base, receivedQty: "94" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RECEIPT_REASON_REQUIRED");
    const ok = assessReceipt({ ...base, receivedQty: "94", reason: "تالف في النقل" });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.exceedsTolerance).toBe(true);
      expect(ok.reason).toBe("تالف في النقل");
    }
  });
  it("السبب القصير أو الفاضي لا يكفي", () => {
    for (const reason of ["", "  ", "ab", null, undefined]) {
      const r = assessReceipt({ ...base, receivedQty: "80", reason });
      expect(r.ok).toBe(false);
    }
  });
  it("بيقارن بالمقبول من الدفعات كمان", () => {
    // الأمر 100، المقبول 80، المستلم 100 → مطابق للأمر لكن بعيد عن المقبول
    const r = assessReceipt({ ...base, acceptedQty: "80", receivedQty: "100" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RECEIPT_REASON_REQUIRED");
    const ok = assessReceipt({ ...base, acceptedQty: "80", receivedQty: "80", reason: "المقبول فقط" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.varianceVsAcceptedMilli).toBe(0);
  });
  it("مقبول صفر والمستلم موجب يطلب سبب", () => {
    const r = assessReceipt({ ...base, acceptedQty: "0", receivedQty: "100" });
    expect(r.ok).toBe(false);
  });
  it("نسبة 0% = أي فرق يطلب سبب", () => {
    expect(assessReceipt({ ...base, tolerancePct: 0, receivedQty: "99" }).ok).toBe(false);
    expect(assessReceipt({ ...base, tolerancePct: 0, receivedQty: "100" }).ok).toBe(true);
  });
  it("خاصية عشوائية: داخل السماح لا يحتاج سبب، وخارجه يحتاج", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 500; i++) {
      const order = 1 + Math.floor(rnd() * 5000);
      const pct = Math.floor(rnd() * 20);
      const received = 1 + Math.floor(rnd() * order * 2);
      const r = assessReceipt({ orderQty: String(order), acceptedQty: null, receivedQty: String(received), unit: "piece", tolerancePct: pct });
      const outside = Math.abs(received - order) * 100 > order * pct;
      if (received > order * 2) expect(r.ok).toBe(false);
      else if (outside) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code).toBe("RECEIPT_REASON_REQUIRED");
      } else expect(r.ok).toBe(true);
    }
  });
});

describe("beyondTolerance / toMilli", () => {
  it("حسابات صحيحة بدون خطأ عائم", () => {
    expect(toMilli("0.1")).toBe(100);
    expect(toMilli(null)).toBeNull();
    expect(beyondTolerance(1000, 1050, 5)).toBe(false);
    expect(beyondTolerance(1000, 1051, 5)).toBe(true);
    expect(beyondTolerance(0, 0, 5)).toBe(false);
    expect(beyondTolerance(0, 1, 5)).toBe(true);
  });
});

describe("batchGateError", () => {
  it("من غير دفعات = BATCH_REQUIRED", () => {
    expect(batchGateError([])?.code).toBe("BATCH_REQUIRED");
  });
  it("دفعة مفتوحة فيها إنتاج = BATCH_OPEN", () => {
    expect(batchGateError([{ status: "completed", producedQty: "10" }, { status: "open", producedQty: "5" }])?.code).toBe("BATCH_OPEN");
  });
  it("دفعة مفتوحة فاضية مع دفعة مقفولة = مسموح", () => {
    expect(batchGateError([{ status: "completed", producedQty: "10" }, { status: "open", producedQty: "0" }])).toBeNull();
  });
  it("دفعة مفتوحة فاضية فقط = مطلوب دفعة", () => {
    expect(batchGateError([{ status: "open", producedQty: "0" }])?.code).toBe("BATCH_REQUIRED");
  });
  it("دفعة مقفولة واحدة تكفي", () => {
    expect(batchGateError([{ status: "completed", producedQty: "10" }])).toBeNull();
  });
});
