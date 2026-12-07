import { describe, expect, it } from "vitest";
import { mergeNotices, needsManualCalls, noticeFormError, overdueCount, type NoticeSummary } from "./safetyNoticesCore";

const ok = { lot: "L-1", title: "استدعاء دفعة", body: "نص الإشعار", action: "", hours: "" };
const n = (id: number): NoticeSummary => ({ id, lot: "L", kind: "recall", title: "ت", status: "sent", createdAt: "2026-12-01T00:00:00Z", sentAt: null, ackHours: 24, total: 0, acknowledged: 0, pending: 0, overdue: 0, pct: 0 });

describe("نموذج إشعار السلامة (نفس حدود السيرفر)", () => {
  it("صحيح", () => expect(noticeFormError(ok)).toBeNull());
  it("كل حد بيرجّع سببه", () => {
    expect(noticeFormError({ ...ok, lot: " " })).toBe("lot");
    expect(noticeFormError({ ...ok, lot: "x".repeat(81) })).toBe("lot");
    expect(noticeFormError({ ...ok, title: "ab" })).toBe("title");
    expect(noticeFormError({ ...ok, title: "x".repeat(151) })).toBe("title");
    expect(noticeFormError({ ...ok, body: "ab" })).toBe("body");
    expect(noticeFormError({ ...ok, body: "x".repeat(2001) })).toBe("body");
    expect(noticeFormError({ ...ok, action: "x".repeat(501) })).toBe("action");
    expect(noticeFormError({ ...ok, hours: "0" })).toBe("hours");
    expect(noticeFormError({ ...ok, hours: "169" })).toBe("hours");
    expect(noticeFormError({ ...ok, hours: "1.5" })).toBe("hours");
    expect(noticeFormError({ ...ok, hours: "48" })).toBeNull();
  });
});

describe("دمج الصفحات وعدّادات التفاصيل", () => {
  it("من غير تكرار", () => {
    expect(mergeNotices([n(3), n(2)], [n(2), n(1)]).map((x) => x.id)).toEqual([3, 2, 1]);
  });
  it("الاتصال اليدوي والمتأخر (للمُرسل بس)", () => {
    expect(needsManualCalls({ manual: [] })).toBe(false);
    expect(needsManualCalls({ manual: [{ orderNumber: "PO-1", customerName: null, customerPhone: null, productName: "م" }] })).toBe(true);
    const rec = (state: "overdue" | "pending" | "acknowledged") => ({ state }) as never;
    expect(overdueCount({ status: "sent", recipients: [rec("overdue"), rec("pending"), rec("overdue")] })).toBe(2);
    expect(overdueCount({ status: "closed", recipients: [rec("overdue")] })).toBe(0);
  });
});
