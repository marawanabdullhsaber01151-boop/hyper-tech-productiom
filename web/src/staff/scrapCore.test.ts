import { describe, expect, it } from "vitest";
import { barWidth, pct100, reasonFormError, reasonOptions, type ScrapReason } from "./scrapCore";
const r = (id: number, code: string, active = true, sortOrder = 100): ScrapReason => ({ id, code, label: code, active, sortOrder });
describe("scrapCore (web)", () => {
  it("pct100", () => {
    expect(pct100(2500)).toBe("25");
    expect(pct100(2550)).toBe("25.5");
    expect(pct100(1205)).toBe("12.05");
    expect(pct100(10000)).toBe("100");
  });
  it("barWidth بيتقيّد 0–100", () => {
    expect(barWidth(10000)).toBe(100);
    expect(barWidth(12000)).toBe(100);
    expect(barWidth(-5)).toBe(0);
    expect(barWidth(3333)).toBe(33);
  });
  it("reasonOptions: المفعّل بس بالترتيب، والمحدّد الموقوف يفضل ظاهر", () => {
    const all = [r(1, "b", true, 20), r(2, "a", true, 10), r(3, "old", false)];
    expect(reasonOptions(all).map((o) => o.value)).toEqual(["a", "b"]);
    expect(reasonOptions(all, "old").map((o) => o.value)).toContain("old");
  });
  it("reasonFormError", () => {
    const ex = [r(1, "flash")];
    expect(reasonFormError({ code: "Bad Code", label: "xx" }, ex)).toBe("code");
    expect(reasonFormError({ code: "ok_code", label: "x" }, ex)).toBe("label");
    expect(reasonFormError({ code: "flash", label: "زوائد" }, ex)).toBe("duplicate");
    expect(reasonFormError({ code: "ok_code", label: "سبب جديد" }, ex)).toBeNull();
  });
});
