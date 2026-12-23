// lesson:L23 — الإدخال/الصرف بوحدة بديلة بيتحوّل لوحدة المخزون في السيرفر، والقيمة ثابتة، والمُدخل الأصلي بيتسجّل (ADR 0080)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { convertEntry, entryUnitsFor, type UnitContexts } from "./lib/lineUnits";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// شعر نحاس: وحدة المخزون متر. 1 كيلو = 33 متر، 1 بكرة = 500 متر
const ctx = { stockUnit: "متر", links: [{ fromUnit: "كيلو", toUnit: "متر", factor: "33" }, { fromUnit: "بكرة", toUnit: "متر", factor: "500" }] };
const ctxs: UnitContexts = new Map([[1, ctx], [2, { stockUnit: null, links: [] }]]);

describe("lesson:L23 convertEntry", () => {
  it("بكرتين = 1000 متر، والمُدخل الأصلي في الملاحظة", () => {
    const r = convertEntry(ctxs, 1, "بكرة", "2", null);
    expect(r).toEqual({ ok: true, qty: "1000.000", unitPrice: null, note: "المُدخل: 2 بكرة" });
  });

  it("كيلو بكسر: 2.5 كيلو = 82.5 متر", () => {
    const r = convertEntry(ctxs, 1, "كيلو", "2.5", null);
    expect(r.ok && r.qty).toBe("82.500");
  });

  it("السعر بيتحوّل بحيث القيمة الإجمالية ثابتة (بكرة بـ500 جنيه = 1 جنيه للمتر)", () => {
    const r = convertEntry(ctxs, 1, "بكرة", "2", "500.00");
    expect(r.ok && r.unitPrice).toBe("1.0000");
  });

  it("وحدة المخزون نفسها (حتى بإملاء مختلف) أو من غير وحدة: ولا حاجة بتتغيّر", () => {
    expect(convertEntry(ctxs, 1, "متر", "10", "3.00")).toEqual({ ok: true, qty: "10", unitPrice: "3.00", note: null });
    expect(convertEntry(ctxs, 1, undefined, "10", null)).toEqual({ ok: true, qty: "10", unitPrice: null, note: null });
    expect(convertEntry(ctxs, 2, "كيلو", "10", null).ok).toBe(true);
  });

  it("وحدة مالهاش تحويل مرفوضة بكود ثابت (مفيش تخمين)", () => {
    const r = convertEntry(ctxs, 1, "لتر", "5", null);
    expect(r).toMatchObject({ ok: false, code: "ENTRY_UNIT_UNRESOLVED" });
  });

  it("كمية غلط أو بتتقرّب لصفر مرفوضة", () => {
    expect(convertEntry(ctxs, 1, "كيلو", "abc", null)).toMatchObject({ ok: false, code: "ENTRY_QTY_INVALID" });
    const tiny: UnitContexts = new Map([[1, { stockUnit: "كيلو", links: [{ fromUnit: "جرام", toUnit: "كيلو", factor: "0.001" }] }]]);
    expect(convertEntry(tiny, 1, "جرام", "0.001", null)).toMatchObject({ ok: false, code: "ENTRY_QTY_TOO_SMALL" });
  });

  it("entryUnitsFor: وحدة المخزون أولًا ومعاملات بـ6 خانات، وفاضية لو مفيش بديل", () => {
    const u = entryUnitsFor(ctx);
    expect(u[0]).toEqual({ unit: "متر", stockPerUnit: "1.000000" });
    expect(u).toContainEqual({ unit: "كيلو", stockPerUnit: "33.000000" });
    expect(entryUnitsFor({ stockUnit: "متر", links: [] })).toEqual([]);
    expect(entryUnitsFor(undefined)).toEqual([]);
  });
});

describe("lesson:L23 wiring", () => {
  it("مسار الحركات بيحوّل قبل التسجيل ويرجّع 422 بكود", () => {
    const m = read("./routes/movements.ts");
    expect(m).toContain("convertEntry(ctxs, data.inventoryItemId, data.unit, data.qty, data.unitPrice)");
    expect(m).toContain("Object.assign(fail(422, conv.message), { code: conv.code })");
    expect(m).toContain("qty: entry.qty,");
  });

  it("وحدات الإدخال بتتقدّم للشاشة: لصنف المخزون ولخيارات الربط (الرصيد الافتتاحي)", () => {
    const i = read("./routes/inventory.ts");
    expect(i).toContain('"/inventory/:id/entry-units"');
    expect(i).toContain("units: entryUnitsFor({");
  });
});
