import { describe, expect, it } from "vitest";
import {
  COMMENT_MAX, DEFAULT_LOW_STARS, DEFAULT_REPLY_HOURS, callbackTaskText, cleanFeedback, dueAtFrom, eligibility, followupState, isLow, lowStarsFrom,
  memberMayRate, replyHoursFrom, summarize, taskPriority,
} from "./feedbackCore";

describe("تنضيف وتحقق التقييم", () => {
  it("نجوم 1..5 صحيحة بس", () => {
    for (const s of [0, 6, 2.5, "x", null, undefined, NaN]) {
      const r = cleanFeedback({ stars: s, comment: "x" }, 3);
      expect(r.ok).toBe(false);
    }
    const ok = cleanFeedback({ stars: "5" }, 3);
    expect(ok.ok && ok.value.stars === 5).toBe(true);
  });
  it("التقييم المنخفض لازم سبب أو تعليق، والعالي لأ", () => {
    const low = cleanFeedback({ stars: 3 }, 3);
    expect(!low.ok && low.problem === "low_needs_detail").toBe(true);
    expect(cleanFeedback({ stars: 3, reasons: ["late"] }, 3).ok).toBe(true);
    expect(cleanFeedback({ stars: 2, comment: "  متأخر  " }, 3).ok).toBe(true);
    expect(cleanFeedback({ stars: 4 }, 3).ok).toBe(true);
  });
  it("الأسباب من القايمة المعروفة وبدون تكرار، والتعليق بيتقصّ وله حد", () => {
    const bad = cleanFeedback({ stars: 5, reasons: ["nope"] }, 3);
    expect(!bad.ok && bad.problem === "bad_reason").toBe(true);
    const notArr = cleanFeedback({ stars: 5, reasons: "late" }, 3);
    expect(notArr.ok).toBe(false);
    const dup = cleanFeedback({ stars: 1, reasons: ["late", "late", "damaged"], comment: "  " }, 3);
    expect(dup.ok && dup.value.reasons.length === 2 && dup.value.comment === null).toBe(true);
    const long = cleanFeedback({ stars: 5, comment: "ا".repeat(COMMENT_MAX + 1) }, 3);
    expect(!long.ok && long.problem === "comment_too_long").toBe(true);
    expect(cleanFeedback({ stars: 5, comment: "ا".repeat(COMMENT_MAX) }, 3).ok).toBe(true);
  });
});

describe("الحد والمهلة من الإعدادات", () => {
  it("حد التقييم المنخفض 1..4 وإلا الافتراضي", () => {
    expect(lowStarsFrom("2")).toBe(2);
    expect(lowStarsFrom(4)).toBe(4);
    for (const v of [0, 5, 3.5, "x", null, undefined]) expect(lowStarsFrom(v)).toBe(DEFAULT_LOW_STARS);
    expect(isLow(3, 3)).toBe(true);
    expect(isLow(4, 3)).toBe(false);
    expect(isLow(1, 1)).toBe(true);
    expect(isLow(2, 1)).toBe(false);
  });
  it("مهلة الاتصال 1..168 ساعة وإلا 24، والموعد = الآن + المهلة", () => {
    expect(replyHoursFrom("48")).toBe(48);
    for (const v of [0, 169, 1.5, "x", undefined]) expect(replyHoursFrom(v)).toBe(DEFAULT_REPLY_HOURS);
    const now = new Date("2026-12-05T10:00:00Z");
    expect(dueAtFrom(now, 24).toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });
  it("الأولوية: نجمة = عاجل، غيرها عالي", () => {
    expect(taskPriority(1)).toBe("urgent");
    expect(taskPriority(2)).toBe("high");
    expect(taskPriority(3)).toBe("high");
  });
});

describe("أهلية التقييم", () => {
  it("لازم كل غير الملغي يكون اتسلّم، والملغي مابيمنعش", () => {
    expect(eligibility(["delivered_customer", "closed"])).toBe("ok");
    expect(eligibility(["delivered_warehouse"])).toBe("not_delivered");
    expect(eligibility(["delivered_customer", "cancelled"])).toBe("ok");
    expect(eligibility(["delivered_customer", "in_production"])).toBe("not_delivered");
    expect(eligibility(["cancelled", "cancelled"])).toBe("no_items");
    expect(eligibility([])).toBe("no_items");
  });
  it("العضو: كل الشركة، أو اللي بعت الإرسالية، وإلا لأ", () => {
    const base = { memberId: 5, submitters: [5, null] };
    expect(memberMayRate({ ...base, canViewCompany: true, canViewOwn: false, submitters: [9] })).toBe(true);
    expect(memberMayRate({ ...base, canViewCompany: false, canViewOwn: true })).toBe(true);
    expect(memberMayRate({ ...base, canViewCompany: false, canViewOwn: true, submitters: [9, null] })).toBe(false);
    expect(memberMayRate({ ...base, canViewCompany: false, canViewOwn: false })).toBe(false);
  });
});

describe("متابعة الشكوى بتتحسب من المهمة", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const due = (h: number) => new Date(now.getTime() + h * 3_600_000);
  it("مش منخفض = none، ومنخفض من غير مهمة = waiting", () => {
    expect(followupState(false, null, now)).toBe("none");
    expect(followupState(true, null, now)).toBe("waiting");
  });
  it("حالات المهمة", () => {
    expect(followupState(true, { status: "open", dueAt: due(5) }, now)).toBe("waiting");
    expect(followupState(true, { status: "open", dueAt: due(-1) }, now)).toBe("overdue");
    expect(followupState(true, { status: "in_progress", dueAt: due(5) }, now)).toBe("in_progress");
    expect(followupState(true, { status: "in_progress", dueAt: due(-5) }, now)).toBe("overdue");
    expect(followupState(true, { status: "done", dueAt: due(-50) }, now)).toBe("done");
    expect(followupState(true, { status: "cancelled", dueAt: due(-50) }, now)).toBe("cancelled");
    expect(followupState(true, { status: "open", dueAt: null }, now)).toBe("waiting");
  });
});

describe("الملخص ونص المهمة", () => {
  it("متوسط وتوزيع وعدد منخفض، وبيتجاهل القيم الغلط", () => {
    const s = summarize([5, 4, 1, 3, 9, 0], 3);
    expect(s.count).toBe(4);
    expect(s.average).toBe(3.3);
    expect(s.low).toBe(2);
    expect(s.distribution[5]).toBe(1);
    expect(summarize([], 3).average).toBeNull();
  });
  it("نص المهمة فيه العميل والطلب والمدة والسبب", () => {
    const t = callbackTaskText({ batchRef: "SO-1", company: "شركة س", rater: "منى", phone: "0100", stars: 2, reasons: ["late"], comment: "متأخر", hours: 24 });
    expect(t.title).toContain("شركة س");
    expect(t.title).toContain("SO-1");
    expect(t.description).toContain("24 ساعة");
    expect(t.description).toContain("تأخير في التسليم");
    expect(t.description).toContain("0100");
  });
});

describe("جسم الطلب الناقص", () => {
  it("من غير نجوم بيترفض bad_stars مش بيقع", () => {
    expect(cleanFeedback({}, 3)).toEqual({ ok: false, problem: "bad_stars" });
  });
});
