import { describe, expect, it } from "vitest";
import { hasAnySync, planSync, unitBlockMessage } from "./foundationSyncCore";

const base = { code: "RM-1", name: "سلك نحاس", baseUnit: "متر", minStock: "10" };

describe("planSync", () => {
  it("مفيش تغيير = مفيش مزامنة", () => {
    expect(hasAnySync(planSync(base, { ...base }))).toBe(false);
  });
  it("بيحدد كل حقل اتغيّر", () => {
    expect(planSync(base, { ...base, name: "سلك نحاس 2" })).toMatchObject({ nameChanged: true, codeChanged: false });
    expect(planSync(base, { ...base, code: "RM-9" }).codeChanged).toBe(true);
    expect(planSync(base, { ...base, minStock: "25.5" }).minChanged).toBe(true);
    expect(planSync(base, { ...base, baseUnit: "بكرة" }).unitChanged).toBe(true);
  });
  it("«10» و«10.000» نفس الحد الأدنى، والوحدة بمفتاح موحّد (ة/ه) مش تغيير", () => {
    expect(planSync(base, { ...base, minStock: "10.000" }).minChanged).toBe(false);
    expect(planSync({ ...base, baseUnit: "كرتونة" }, { ...base, baseUnit: "كرتونه" }).unitChanged).toBe(false);
  });
});

describe("unitBlockMessage", () => {
  it("بيجمّع الأسباب والأمثلة في رسالة واحدة", () => {
    const m = unitBlockMessage([
      { reason: "STOCK_ON_HAND", count: 1, examples: ["سلك"] },
      { reason: "OPEN_PRODUCTION", count: 2, examples: ["PO-1", "PO-2"] },
    ]);
    expect(m).toContain("رصيد");
    expect(m).toContain("PO-1، PO-2");
    expect(m).toContain("أضف تحويل");
  });
});
