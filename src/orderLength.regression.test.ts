// lesson:L11 — طول المنتج على أمر الإنتاج (ADR 0068)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lineNeed, LENGTH_REQUIRED_MESSAGE, recipeNeedsLength } from "./lib/bomExplosionCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L11 order length", () => {
  it("recipeNeedsLength detects per-meter lines only", () => {
    expect(recipeNeedsLength([{ qtyPerMeter: null }, { qtyPerMeter: "0.000" }])).toBe(false);
    expect(recipeNeedsLength([{ qtyPerMeter: null }, { qtyPerMeter: "2.000" }])).toBe(true);
    expect(recipeNeedsLength([])).toBe(false);
    expect(LENGTH_REQUIRED_MESSAGE.length).toBeGreaterThan(10);
  });

  it("material formula: (qty + perMeter*length)*factor / (1-scrap)", () => {
    const r = lineNeed({ qty: 1, qtyPerMeter: 2, scrapPct: 10 }, 100, 3);
    expect(r.net).toBe(700);
    expect(r.gross).toBeCloseTo(777.778, 3);
    expect(lineNeed({ qty: 1, qtyPerMeter: 2, scrapPct: 0 }, 1, null).issues).toContain("LENGTH_REQUIRED");
  });

  it("computeRequiredMaterialsForOrder applies lineNeed with the order length", () => {
    const src = read("./lib/materials.ts");
    expect(src).toMatch(/lineNeed\(/);
    expect(src).toMatch(/lengthM\?: number \| null/);
  });

  it("both order creators enforce length and persist it; both material callers pass it", () => {
    const wf = read("./routes/production-workflow.ts");
    expect((wf.match(/lengthRequirementError\(recipe\.id, data\.lengthM\)/g) ?? []).length).toBe(2);
    expect((wf.match(/lengthM: data\.lengthM \?\? null/g) ?? []).length).toBe(2);
    expect((wf.match(/existing\.lengthM === null/g) ?? []).length).toBe(2);
  });

  it("migration 0125 adds a bounded length column", () => {
    const m = read("../migrations/0125_production_order_length.sql");
    expect(m).toMatch(/length_m/);
    expect(m).toMatch(/CHECK/);
  });
});
