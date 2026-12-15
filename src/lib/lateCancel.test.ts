// lesson:L9 — إلغاء العميل المتأخر: الإنتاج بيكمل والناتج للمخزن والفاتورة بتتلغي بسجل عكسي (ADR 0066)
import { describe, expect, it } from "vitest";
import { decideCompanyCancel, isCustomerCancelled, lateCancelDeliveryViolation, lateCancelStockNote } from "./cancellation";
import { invoiceCancelDecision } from "./invoiceCancellation";

describe("قرار الإلغاء", () => {
  it("مراحل الإنتاج = إلغاء متأخر مسموح", () => {
    for (const s of ["materials_approved", "materials_partial", "in_production", "held", "rework", "quality_check", "partially_completed"]) {
      expect(decideCompanyCancel(s, null)).toEqual({ allowed: true, late: true });
    }
  });
  it("بعد الاكتمال أو التسليم مفيش إلغاء (finished)", () => {
    for (const s of ["completed", "delivery_pending_customer", "delivery_pending_warehouse", "delivered_customer", "delivered_warehouse", "closed", "cancelled"]) {
      expect(decideCompanyCancel(s, null)).toEqual({ allowed: false, reason: "finished" });
    }
  });
});

describe("تسليم ناتج أمر ملغي من العميل", () => {
  const cancelled = { customerCancelledAt: new Date() };
  it("الأمر العادي ما بيتأثرش", () => {
    expect(lateCancelDeliveryViolation({ customerCancelledAt: null }, { deliveryType: "customer" })).toBeNull();
    expect(isCustomerCancelled({})).toBe(false);
  });
  it("مرفوض لعميل", () => {
    expect(lateCancelDeliveryViolation(cancelled, { deliveryType: "customer" })).toBe("WAREHOUSE_ONLY");
  });
  it("للمخزن لازم إضافة للمخزون وصنف", () => {
    expect(lateCancelDeliveryViolation(cancelled, { deliveryType: "warehouse", addToInventory: false, inventoryItemId: 3 })).toBe("STOCK_IN_REQUIRED");
    expect(lateCancelDeliveryViolation(cancelled, { deliveryType: "warehouse", addToInventory: true })).toBe("ITEM_REQUIRED");
    expect(lateCancelDeliveryViolation(cancelled, { deliveryType: "warehouse", addToInventory: true, inventoryItemId: 3 })).toBeNull();
  });
  it("وصف حركة المخزون فيه الأمر والعميل والكمية والمرحلة والسبب", () => {
    const n = lateCancelStockNote({ orderNumber: "PW-7", customerName: "شركة النور", productName: "مشترك 4 فيش", qty: "120", customerCancelStage: "in_production", customerCancelReason: "غيّر رأيه" });
    for (const part of ["PW-7", "شركة النور", "مشترك 4 فيش", "120", "in_production", "غيّر رأيه"]) expect(n).toContain(part);
  });
});

describe("قرار إلغاء الفاتورة", () => {
  it("من غير فاتورة", () => expect(invoiceCancelDecision({ hasInvoice: false, alreadyCancelled: false, liveSiblings: 0 })).toBe("no_invoice"));
  it("متلغية قبل كده (idempotent)", () => expect(invoiceCancelDecision({ hasInvoice: true, alreadyCancelled: true, liveSiblings: 0 })).toBe("already"));
  it("لسه فيه أسطر شغالة = جزئي (إشعار دائن)", () => expect(invoiceCancelDecision({ hasInvoice: true, alreadyCancelled: false, liveSiblings: 2 })).toBe("partial"));
  it("كل الأسطر ملغية = تتلغي", () => expect(invoiceCancelDecision({ hasInvoice: true, alreadyCancelled: false, liveSiblings: 0 })).toBe("cancelled"));
});
