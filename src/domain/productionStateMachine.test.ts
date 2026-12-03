/** @format */
// W5 (Q12): خصائص آلة حالات دورة الإنتاج. مرجعها: أي تغيير في الحالات (زي اللي بيعمله ربط المخازن) لازم يفشل هنا لو كسر مسار.
import { describe, expect, it } from "vitest";
import { CANONICAL_PRODUCTION_STATUSES, CANONICAL_PRODUCTION_TRANSITIONS, canTransitionCanonicalProduction } from "./production-lifecycle";

type S = (typeof CANONICAL_PRODUCTION_STATUSES)[number];
const T = CANONICAL_PRODUCTION_TRANSITIONS;
const TERMINAL: readonly S[] = ["closed", "cancelled"];
/** حالة قديمة ماحدش بيدخلها في المسار الحالي. */
const LEGACY_ENTRY: readonly S[] = ["pending_supervisor"];

function reachable(from: S): Set<S> {
  const seen = new Set<S>([from]);
  const q: S[] = [from];
  while (q.length) {
    const s = q.pop()!;
    for (const n of T[s]) if (!seen.has(n)) { seen.add(n); q.push(n); }
  }
  return seen;
}

describe("آلة حالات الإنتاج", () => {
  it("كل حالة ليها صف، وكل هدف حالة معروفة", () => {
    for (const s of CANONICAL_PRODUCTION_STATUSES) {
      expect(T[s] !== undefined, s).toBe(true);
      for (const n of T[s]) expect(CANONICAL_PRODUCTION_STATUSES).toContain(n);
    }
  });
  it("الحالتان النهائيتان مقفولتان", () => {
    for (const s of TERMINAL) expect(T[s]).toEqual([]);
  });
  it("كل حالة ماعدا القديمة بتتوصل من «جديد»", () => {
    const r = reachable("new");
    for (const s of CANONICAL_PRODUCTION_STATUSES) if (!LEGACY_ENTRY.includes(s)) expect(r.has(s), s).toBe(true);
  });
  it("مفيش حالة بتتقفل في فخ: كل حالة توصل لإغلاق أو إلغاء", () => {
    for (const s of CANONICAL_PRODUCTION_STATUSES) {
      const r = reachable(s);
      expect(TERMINAL.some((t) => r.has(t)), s).toBe(true);
    }
  });
  it("قرار الخامات (اعتماد/جزئي/رفض) مسموح من «تم طلب المواد» بس", () => {
    for (const to of ["materials_approved", "materials_partial", "materials_rejected"] as const) {
      for (const from of CANONICAL_PRODUCTION_STATUSES) {
        expect(canTransitionCanonicalProduction(from, to), `${from}→${to}`).toBe(from === "materials_requested");
      }
    }
  });
  it("الإنتاج مايبدأش من غير اعتماد خامات (كامل أو جزئي)", () => {
    const into = CANONICAL_PRODUCTION_STATUSES.filter((s) => T[s].includes("in_production"));
    expect(new Set(into)).toEqual(new Set(["materials_approved", "materials_partial", "held", "rework", "partially_completed", "corrected"]));
  });
  it("المنتج التام مايدخلش مخزن إلا بعد الاكتمال وبداية التسليم للمخزن", () => {
    expect(T.completed).toContain("delivery_pending_warehouse");
    expect(CANONICAL_PRODUCTION_STATUSES.filter((s) => T[s].includes("delivered_warehouse"))).toEqual(["delivery_pending_warehouse"]);
  });
  it("المسار الكامل من الإنشاء للتسليم للمخزن والإغلاق مسموح", () => {
    const path: S[] = ["new", "awaiting_operations_claim", "claimed", "materials_requested", "materials_approved", "in_production", "quality_check", "completed", "delivery_pending_warehouse", "delivered_warehouse", "closed"];
    for (let i = 0; i < path.length - 1; i++) expect(canTransitionCanonicalProduction(path[i], path[i + 1]), `${path[i]}→${path[i + 1]}`).toBe(true);
  });
  it("الرجوع للخلف مرفوض (مفيش رجوع من التسليم لطلب الخامات)", () => {
    expect(canTransitionCanonicalProduction("delivered_warehouse", "materials_requested")).toBe(false);
    expect(canTransitionCanonicalProduction("in_production", "materials_requested")).toBe(false);
    expect(canTransitionCanonicalProduction("closed", "new")).toBe(false);
  });
});
