import { describe, expect, it } from "vitest";
import { barPct, mergeFeedback, type FeedbackRow } from "./orderFeedbackCore";

const row = (id: number): FeedbackRow => ({
  id, batchRef: `B-${id}`, companyId: 1, company: "ش", ratedBy: "م", stars: 3, reasons: [], comment: null,
  isLow: true, createdAt: "2026-12-01T00:00:00Z", taskId: null, followup: "none", dueAt: null, resultNote: null,
});

describe("orderFeedbackCore", () => {
  it("الدمج من غير تكرار والأولى لها الأولوية", () => {
    const a = { ...row(1), stars: 1 };
    const merged = mergeFeedback([a, row(2)], [row(2), row(3)]);
    expect(merged.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(merged[0]!.stars).toBe(1);
  });
  it("نسبة العمود: صفر يفضل صفر وأقل حد 4", () => {
    expect(barPct(0, 10)).toBe(0);
    expect(barPct(5, 0)).toBe(0);
    expect(barPct(1, 100)).toBe(4);
    expect(barPct(10, 10)).toBe(100);
  });
});
