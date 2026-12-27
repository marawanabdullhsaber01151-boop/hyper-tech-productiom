// lesson:L31
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "./lib/actionRegistry";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("تسليم الناتج وإقفال الوردية (L31، ADR 0089)", () => {
  const jc = read("./routes/job-cards.ts");
  const sc = read("./routes/shift-closures.ts");
  const mig = read("../migrations/0138_shift_closures.sql");

  it("التسليم سجل عهدة بس: مفيش حركة مخزون (منع العدّ المزدوج مع تأكيد تسليم الأمر)", () => {
    expect(jc).not.toContain("applyStockMovement");
    expect(sc).not.toContain("applyStockMovement");
    expect(read("./routes/production-workflow.ts")).toContain("applyStockMovement(tx");
  });
  it("التسليم تحت قفل صف الكارت وبنفس فحص الملكية، والتجاوز والإقفال بيتفحصوا بالمنطق الصافي", () => {
    expect(jc).toContain("handoverError({ status: card.status, shiftClosureId: card.shiftClosureId");
    expect(jc).toContain("handoverWarehouseError(wh)");
    expect(jc).toMatch(/router\.post\("\/job-cards\/:id\/handover"[\s\S]{0,900}canActOnCard\(/);
  });
  it("إلغاء التسليم بصلاحية الإقفال، ومش بعد الإقفال، وبسبب (مفيش حذف)", () => {
    expect(jc).toContain('router.patch("/job-cards/handovers/:hid/void", requireAuth, requirePermission("shiftClosure.manage")');
    expect(jc).toContain('"CARD_CLOSED"');
    expect(jc).not.toMatch(/delete\(productionOutputHandoversTable\)/);
  });
  it("الإقفال: بوابة واحدة تحت قفل الكروت، ولكل وردية كودها (is not distinct from)", () => {
    expect(sc).toContain("closureGate({ running, cards })");
    expect(sc).toContain('.for("update", { of: productionJobCardsTable })');
    expect(sc).toContain("is not distinct from");
    expect(sc).toContain("shiftClosureId: closure!.id");
    expect(sc).toContain('requirePermission(MANAGE)');
    expect(sc).not.toMatch(/delete\(/);
  });
  it("الهجرة: قيود الكمية والإلغاء، وعمود الربط، والترقيم", () => {
    for (const s of ["production_output_handovers_qty_check", "production_output_handovers_void_check", "shift_closure_id", "'shift_closure', 'SC-'", "IF NOT EXISTS"]) expect(mig).toContain(s);
  });
  it("الإجراء shiftClosure.manage مش للعامل بحسابه", () => {
    const a = ACTION_REGISTRY.find((x) => x.key === "shiftClosure.manage")!;
    expect(a.defaultRoles).not.toContain("production_operator");
    expect(a.defaultRoles).toContain("supervisor");
  });
});
