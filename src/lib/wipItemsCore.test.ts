import { describe, expect, it } from "vitest";
import { nextWipCode, toWipRow } from "./wipItemsCore";

const raw = (o: Partial<Parameters<typeof toWipRow>[0]> = {}) => ({ id: 1, code: "WIP-0001", name: "عجينة", baseUnit: "kg", active: true, minStock: "0", inventoryItemId: 5, qty: "10.000", recipes: "1", usedIn: "2", ...o });

describe("الكود التالي لسلسلة WIP-", () => {
  it("أول كود لما مفيش", () => expect(nextWipCode([])).toBe("WIP-0001"));
  it("أكبر رقم + 1 (مش عدد الأصناف)", () => expect(nextWipCode(["WIP-0001", "WIP-0007", "wip-0003"])).toBe("WIP-0008"));
  it("الأكواد خارج السلسلة والفاضي بتتجاهل", () => expect(nextWipCode(["FG-9", "WIP-x", "", null, undefined, " WIP-0002 "])).toBe("WIP-0003"));
  it("بيعدّي 4 خانات من غير ما يتلخبط", () => expect(nextWipCode(["WIP-9999"])).toBe("WIP-10000"));
});

describe("صف الوسيط", () => {
  it("الأعداد بتتحوّل لأرقام (count جاي نص من Postgres)", () => {
    const r = toWipRow(raw());
    expect(r.recipes).toBe(1);
    expect(r.usedIn).toBe(2);
    expect(r.noRecipe).toBe(false);
    expect(r.unused).toBe(false);
  });
  it("من غير وصفة فعّالة ومن غير استخدام: علامتين", () => {
    const r = toWipRow(raw({ recipes: 0, usedIn: 0 }));
    expect(r.noRecipe).toBe(true);
    expect(r.unused).toBe(true);
  });
  it("الصنف الموقوف مابيطلعش تحذيرات", () => {
    const r = toWipRow(raw({ active: false, recipes: 0, usedIn: 0, minStock: "5", qty: "0" }));
    expect(r.noRecipe || r.unused || r.belowMin).toBe(false);
  });
  it("تحت الحد الأدنى: بس لو الحد معرّف", () => {
    expect(toWipRow(raw({ minStock: "20", qty: "10" })).belowMin).toBe(true);
    expect(toWipRow(raw({ minStock: "0", qty: "0" })).belowMin).toBe(false);
    expect(toWipRow(raw({ minStock: "10", qty: "10" })).belowMin).toBe(false);
  });
  it("من غير صنف مخزون لسه: الرصيد صفر", () => {
    const r = toWipRow(raw({ inventoryItemId: null, qty: null, usedIn: 0 }));
    expect(r.qty).toBe("0");
    expect(r.inventoryItemId).toBeNull();
  });
});
