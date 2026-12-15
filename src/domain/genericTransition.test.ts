// lesson:L4 — المسار العام /transition ممنوع يعدّي انتقال ليه أثر مخزون/جودة.
import { describe, expect, it } from "vitest";
import {
  CANONICAL_PRODUCTION_STATUSES,
  CANONICAL_PRODUCTION_TRANSITIONS,
  GENERIC_TRANSITION_TARGETS,
  DEDICATED_ENDPOINT_HINT,
  assertGenericTransitionAllowed,
  canTransitionCanonicalProduction,
  genericTransitionAllowed,
} from "./production-lifecycle";

describe("L4: قائمة بيضاء للمسار العام", () => {
  it("كل انتقال عام مسموح لازم يكون أصلًا انتقال قانوني وهدفه في القائمة البيضاء", () => {
    for (const from of CANONICAL_PRODUCTION_STATUSES) {
      for (const to of CANONICAL_PRODUCTION_STATUSES) {
        if (genericTransitionAllowed(from, to)) {
          expect(canTransitionCanonicalProduction(from, to)).toBe(true);
          expect((GENERIC_TRANSITION_TARGETS as readonly string[]).includes(to)).toBe(true);
        }
      }
    }
  });

  it("الأهداف اللي ليها أثر مخزون أو جودة مرفوضة من العام مهما كان المصدر", () => {
    const withEffects = [
      "materials_approved",
      "materials_partial",
      "materials_rejected",
      "quality_check",
      "completed",
      "delivery_pending_customer",
      "delivery_pending_warehouse",
      "delivered_customer",
      "delivered_warehouse",
      "partially_completed",
      "cancelled",
    ];
    for (const from of CANONICAL_PRODUCTION_STATUSES) {
      for (const to of withEffects) expect(genericTransitionAllowed(from, to)).toBe(false);
    }
  });

  it("الحالات الأربع الشرعية للمسار العام شغالة (إيقاف، استئناف، إعادة تشغيل، تصحيح، إغلاق)", () => {
    expect(genericTransitionAllowed("in_production", "held")).toBe(true);
    expect(genericTransitionAllowed("held", "in_production")).toBe(true);
    expect(genericTransitionAllowed("in_production", "rework")).toBe(true);
    expect(genericTransitionAllowed("completed", "corrected")).toBe(true);
    expect(genericTransitionAllowed("delivered_customer", "closed")).toBe(true);
  });

  it("in_production من العام استئناف بس: مش من materials_approved (ده بيعدّي بـ dispatch)", () => {
    expect(genericTransitionAllowed("materials_approved", "in_production")).toBe(false);
    expect(genericTransitionAllowed("materials_partial", "in_production")).toBe(false);
  });

  it("الرفض بيرمي 409 بكود واضح", () => {
    try {
      assertGenericTransitionAllowed("materials_requested", "materials_approved");
      throw new Error("لازم يرفض");
    } catch (e) {
      expect((e as { status?: number }).status).toBe(409);
      expect((e as { code?: string }).code).toBe("USE_DEDICATED_ENDPOINT");
    }
  });

  it("مفيش هدف في القائمة البيضاء خارج الحالات القانونية", () => {
    const all = new Set<string>(CANONICAL_PRODUCTION_STATUSES);
    for (const t of GENERIC_TRANSITION_TARGETS) expect(all.has(t)).toBe(true);
    expect(Object.keys(CANONICAL_PRODUCTION_TRANSITIONS).length).toBe(all.size);
  });

  it("كل هدف ليه أثر محظور في العام عنده تلميح بالمسار المخصص", () => {
    const blocked = CANONICAL_PRODUCTION_STATUSES.filter(
      (t) => !(GENERIC_TRANSITION_TARGETS as readonly string[]).includes(t) && CANONICAL_PRODUCTION_STATUSES.some((f) => canTransitionCanonicalProduction(f, t)),
    );
    const noHint = blocked.filter((t) => !DEDICATED_ENDPOINT_HINT[t]);
    expect(noHint).toEqual([]);
  });

  it("رسالة الرفض بتسمّي المسار المخصص", () => {
    expect(() => assertGenericTransitionAllowed("quality_check", "completed")).toThrow(/quality-done/);
  });
});
