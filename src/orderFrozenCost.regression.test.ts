// lesson:L12 — تكلفة الأمر المجمّدة (ADR 0069): لقطة بدون أسعار + عمود تكلفة محمي على كل الردود
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOM_COST_ROLES, explodeBom, freezeExplosion, type BomRecipe } from "./lib/bomExplosionCore";
import { stripFrozenCostUnlessAllowed } from "./lib/fieldMasking";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

const line = (id: number, name: string, qty: number, cost: number, over: Partial<BomRecipe["lines"][number]> = {}) => ({
  id, name, inventoryItemId: id, qty, unit: "kg", unitCostPiasters: cost, scrapPct: 0, qtyPerMeter: null, childRecipeId: null, isWip: false, ...over,
});
const recipes = new Map<number, BomRecipe>([[1, { id: 1, name: "مشترك", outputQty: 1, lines: [line(1, "سلك", 1, 1000, { qtyPerMeter: 2 }), line(2, "مسمار", 4, 50)] }]]);

describe("lesson:L12 frozen order cost", () => {
  it("اللقطة فيها كميات من غير أي سعر، والتكلفة منفصلة بالقروش", () => {
    const e = explodeBom(recipes, 1, { qty: 10, lengthM: 3 });
    const f = freezeExplosion(e, 10, 3, new Date("2026-12-18T00:00:00Z"));
    expect(JSON.stringify(f.snapshot)).not.toMatch(/cost/i);
    expect(f.snapshot.rawTotals.find((r) => r.name === "سلك")?.qty).toBe(70);
    expect(f.costPiasters).toBe(e.totalCostPiasters);
    expect(Number.isInteger(f.costPiasters)).toBe(true);
    expect(f.snapshot.frozenAt).toBe("2026-12-18T00:00:00.000Z");
  });

  it("وصفة ناقصة الطول أو غير موجودة = مفيش تكلفة مجمّدة (null) مش صفر", () => {
    expect(freezeExplosion(explodeBom(recipes, 1, { qty: 1, lengthM: null }), 1, null, new Date()).costPiasters).toBeNull();
    expect(freezeExplosion(explodeBom(recipes, 99, { qty: 1 }), 1, null, new Date()).costPiasters).toBeNull();
  });

  it("الحذف من الرد لأي دور خارج أدوار التكلفة، على أي عمق، بدون نسخ لو مفيش حقل", () => {
    const body = { data: [{ id: 1, frozenCostPiasters: 5000, children: [{ frozenCostPiasters: 1 }] }] };
    const out = stripFrozenCostUnlessAllowed(body, "sales_manager") as typeof body;
    expect(JSON.stringify(out)).not.toContain("frozenCostPiasters");
    expect(JSON.stringify(body)).toContain("frozenCostPiasters"); // الأصل ما اتغيّرش
    expect(stripFrozenCostUnlessAllowed(body, "production_manager")).toBe(body);
    expect(stripFrozenCostUnlessAllowed(body, "")).not.toBe(body);
    const clean = { data: [{ a: 1 }] };
    expect(stripFrozenCostUnlessAllowed(clean, "storekeeper")).toBe(clean);
    expect(BOM_COST_ROLES).toContain("production_manager");
  });

  it("الحذف متوصّل في apiEnvelope، واللقطة متجمّدة في موضعي إنشاء الأمر", () => {
    expect(read("./middleware/apiEnvelope.ts")).toContain("stripFrozenCostUnlessAllowed");
    const wf = read("./routes/production-workflow.ts");
    expect((wf.match(/freezeOrderExplosion\(tx, recipe\.id/g) ?? []).length).toBe(2);
    // مواضع الإنشاء: الحقل في سطر لوحده (إدخال). مسار تصحيح الطول بيعيد التجميد inline وليه فحصه الخاص
    expect((wf.match(/^\s+frozenCostPiasters: frozen\.costPiasters,$/gm) ?? []).length).toBe(2);
    expect(wf).toContain("set({ lengthM: data.lengthM, frozenCostPiasters: frozen.costPiasters");
    expect((wf.match(/frozenExplosion: frozen\.snapshot/g) ?? []).length).toBe(2);
  });

  it("الهجرة 0126 بقيد غير سالب", () => {
    const m = read("../migrations/0126_production_order_frozen_cost.sql");
    expect(m).toMatch(/frozen_cost_piasters/);
    expect(m).toMatch(/CHECK/);
  });
});
