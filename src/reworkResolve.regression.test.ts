// lesson:L25 — كمية إعادة التشغيل لازم تتحسم (مقبول/هالك) بسجل ثابت قبل قفل الدفعة (ADR 0082)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateBatchQuantities } from "./domain/production-execution";
import { resolveRework } from "./lib/reworkCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const batch = { acceptedQty: "80.000", reworkQty: "15.000", scrapQty: "5.000" };

describe("lesson:L25 resolveRework", () => {
  it("حسم جزئي: 10 مقبول + 2 هالك من 15 إعادة", () => {
    expect(resolveRework(batch, { acceptedQty: "10", scrapQty: "2", reason: "كسر في الوش" })).toEqual({ ok: true, accepted: "90.000", rework: "3.000", scrap: "7.000" });
  });

  it("حسم كامل بيصفّر الإعادة، والمنتج الكلي ثابت (المجموع قبل = بعد)", () => {
    const r = resolveRework(batch, { acceptedQty: "15", scrapQty: "0" });
    expect(r).toMatchObject({ ok: true, rework: "0.000", accepted: "95.000", scrap: "5.000" });
    if (r.ok) expect(Number(r.accepted) + Number(r.rework) + Number(r.scrap)).toBe(100);
  });

  it("كسور دقيقة من غير float (0.1 + 0.2)", () => {
    const r = resolveRework({ acceptedQty: "0.100", reworkQty: "0.300", scrapQty: "0" }, { acceptedQty: "0.200", scrapQty: "0.100", reason: "تالف" });
    expect(r).toEqual({ ok: true, accepted: "0.300", rework: "0.000", scrap: "0.100" });
  });

  it("أكتر من المتاح مرفوض، وصفر مرفوض، والكمية الغلط مرفوضة", () => {
    expect(resolveRework(batch, { acceptedQty: "10", scrapQty: "6", reason: "سبب" })).toMatchObject({ ok: false, code: "REWORK_EXCEEDS" });
    expect(resolveRework(batch, { acceptedQty: "0", scrapQty: "0" })).toMatchObject({ ok: false, code: "REWORK_NOTHING" });
    expect(resolveRework(batch, { acceptedQty: "1.2345", scrapQty: "0" })).toMatchObject({ ok: false, code: "REWORK_QTY_INVALID" });
    expect(resolveRework(batch, { acceptedQty: "-1", scrapQty: "0" })).toMatchObject({ ok: false, code: "REWORK_QTY_INVALID" });
  });

  it("الهالك لازم له سبب (3 حروف على الأقل)، والمقبول لا", () => {
    expect(resolveRework(batch, { acceptedQty: "0", scrapQty: "1" })).toMatchObject({ ok: false, code: "REWORK_REASON_REQUIRED" });
    expect(resolveRework(batch, { acceptedQty: "0", scrapQty: "1", reason: "  ab " })).toMatchObject({ ok: false, code: "REWORK_REASON_REQUIRED" });
    expect(resolveRework(batch, { acceptedQty: "3", scrapQty: "0" }).ok).toBe(true);
  });
});

describe("lesson:L25 close gate", () => {
  const base = { producedQty: 100, acceptedQty: 90, reworkQty: 5, scrapQty: 5, plannedQty: 100, closing: true };
  it("القفل مع إعادة تشغيل معلّقة مرفوض بكود ثابت", () => {
    expect(() => validateBatchQuantities(base)).toThrow(/تحسم كمية إعادة التشغيل/);
    try { validateBatchQuantities(base); } catch (e) { expect((e as { code?: string }).code).toBe("REWORK_UNRESOLVED"); }
  });
  it("بعد الحسم (إعادة = 0) القفل يعدّي", () => {
    expect(() => validateBatchQuantities({ ...base, acceptedQty: 95, reworkQty: 0 })).not.toThrow();
  });
  it("من غير قفل، الإعادة المعلّقة عادي (الدفعة لسه شغالة)", () => {
    expect(() => validateBatchQuantities({ ...base, closing: false })).not.toThrow();
  });
});

describe("lesson:L25 wiring", () => {
  it("المسار: قفل صف الدفعة، النواة، سجل ثابت، تدقيق، ورفض الدفعة المقفولة", () => {
    const r = read("./routes/production-execution.ts");
    expect(r).toContain('"/production-execution/batches/:id/rework-resolve"');
    expect(r).toContain("resolveRework(batch, { acceptedQty: data.acceptedQty, scrapQty: data.scrapQty, reason: data.reason })");
    expect(r).toContain('actionKey: "production.rework.resolve"');
    expect(r).toContain("الدفعة مقفولة ولا يمكن حسم إعادة تشغيل عليها");
  });
  it("الهجرة: سجل بقيود (الكمية موجبة، والهالك له سبب)", () => {
    const m = read("../migrations/0134_rework_resolutions.sql");
    expect(m).toContain('"production_rework_resolutions_qty_ck"');
    expect(m).toContain('"production_rework_resolutions_scrap_reason_ck"');
  });
});
