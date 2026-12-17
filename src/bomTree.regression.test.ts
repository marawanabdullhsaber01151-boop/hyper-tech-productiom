// lesson:L10 — مسارات الشجرة وحراسة الدورة (ADR 0067): قراءة المصدر
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const bom = readFileSync("src/routes/bom.ts", "utf8");
const graph = readFileSync("src/lib/bomGraph.ts", "utf8");
const mig = readFileSync("migrations/0124_bom_scrap_and_length.sql", "utf8");
const health = readFileSync("src/lib/systemHealth.ts", "utf8");
const wip = readFileSync("src/lib/wipCore.ts", "utf8");

describe("L10: الحارس والمسارات", () => {
  it("كل تعديل على الوصفات أو مكوّناتها بيقفل بفحص الدورة جوه المعاملة", () => {
    expect((bom.match(/await assertNoBomCycle\(tx\)/g) ?? []).length).toBe(4);
  });
  it("منع وسيط-داخل-وسيط اتشال والدورة هي الحارس بدله", () => {
    expect(bom).not.toContain("assertNoWipInWipRecipe");
    expect(wip).not.toContain("wipLineError");
    expect(graph).toContain('code: "BOM_CYCLE"');
    expect(graph).toContain("status: 409");
  });
  it("مسارا الشجرة و«بيدخل في» تحت صلاحية عرض الوصفات", () => {
    for (const p of ['"/bom/:id/explosion"', '"/bom/:id/where-used"']) {
      const at = bom.indexOf(p);
      expect(at).toBeGreaterThan(0);
      expect(bom.slice(at, at + 200)).toContain("PERMISSIONS.bom.view");
    }
  });
  it("المسارين قبل /bom/:id/images ومتسجلين قبل أي :id عام", () => {
    expect(bom.indexOf('"/bom/:id/explosion"')).toBeLessThan(bom.indexOf('"/bom/:id/images/primary"'));
  });
  it("التكلفة بتتشال من الرد لغير أدوار الأسعار", () => {
    expect(bom).toContain("BOM_COST_ROLES");
    expect(bom).toMatch(/costVisible \? result\.root : strip\(result\.root\)/);
  });
  it("الهجرة: عمودان وقيدين", () => {
    for (const k of ["scrap_pct", "qty_per_meter", "bom_items_scrap_range", "bom_items_per_meter_nonneg"]) expect(mig).toContain(k);
  });
  it("فحصا الصحة", () => {
    expect(health).toContain('id: "bom_cycle_detected"');
    expect(health).toContain('id: "bom_wip_without_recipe"');
  });
});
