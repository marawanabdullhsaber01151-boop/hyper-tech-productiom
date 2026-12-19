// lesson:L13 — تصليب شجرة المواد بعد دورات البحث (ADR 0070): سباق الدورات، أمر من غير طول، كسور وحدات العدّ، تكلفة مقطوعة
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COST_BLOCKING_ISSUES, isCountUnit } from "./lib/bomExplosionCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L13 bom hardening", () => {
  it("فحص الدورة بيمسك قفل استشاري قبل تحميل الرسم (سباق أ←ب وب←أ)", () => {
    const g = read("./lib/bomGraph.ts");
    const fn = g.slice(g.indexOf("export async function assertNoBomCycle"));
    const lock = fn.indexOf("pg_advisory_xact_lock");
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(fn.indexOf("loadBomGraph(tx)"));
    expect(lock).toBeLessThan(fn.indexOf("findCycle("));
  });

  it("كل مواضع تعديل الوصفات لسه بتنادي حارس الدورة", () => {
    const b = read("./routes/bom.ts");
    expect((b.match(/await assertNoBomCycle\(tx\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("أمر من غير طول لوصفة بالمتر: الخامات بتتعلّم lengthMissing والاستلام بيترفض بـ409", () => {
    const m = read("./lib/materials.ts");
    expect(m).toContain("lengthMissing");
    expect(m).toMatch(/sufficient: !lengthMissing/);
    const wf = read("./routes/production-workflow.ts");
    expect(wf).toMatch(/requiredMaterials\.some\(\(m\) => m\.lengthMissing\)/);
    expect(wf).toMatch(/status\(409\)\.json\(\{ error: \{ code: "LENGTH_REQUIRED"/);
  });

  it("حساب الخامات بيمرّر الوحدة والهالك الثابت (التقريب لوحدات العدّ)", () => {
    const m = read("./lib/materials.ts");
    expect(m).toMatch(/fixedScrapQty: Number\(i\.scrapFixedQty/);
    expect(m).toMatch(/unit: i\.unit/);
    expect(isCountUnit("pcs")).toBe(true);
    expect(isCountUnit("kg")).toBe(false);
  });

  it("تقطيع الشجرة (عمق/عقد/ناتج صفر) بيمنع تجميد التكلفة", () => {
    for (const code of ["TOO_DEEP", "TOO_MANY_NODES", "BAD_OUTPUT_QTY", "CYCLE", "LENGTH_REQUIRED", "UNKNOWN_RECIPE"] as const) {
      expect(COST_BLOCKING_ISSUES.has(code)).toBe(true);
    }
    expect(COST_BLOCKING_ISSUES.has("NO_COST")).toBe(false);
  });

  it("الهجرة 0127 بقيد غير سالب وعمود الهالك الثابت متسجّل في المخطط وحمّله الرسم", () => {
    expect(read("../migrations/0127_bom_fixed_scrap.sql")).toMatch(/scrap_fixed_qty[\s\S]*CHECK/);
    expect(read("./db/schema/bom.ts")).toContain("scrapFixedQty");
    expect(read("./lib/bomGraph.ts")).toMatch(/fixedScrapQty: num\(it\.scrapFixedQty\)/);
  });
});
