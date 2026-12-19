// lesson:L10 — فك قائمة المواد: دورة، عمق، هالك، طول، تكلفة بالقروش
import { describe, expect, it } from "vitest";
import { COST_BLOCKING_ISSUES, cycleIfLinked, explodeBom, findCycle, freezeExplosion, isCountUnit, lineNeed, piastersOf, treeDepth, type BomLine, type BomRecipe } from "./bomExplosionCore";

const L = (o: Partial<BomLine> & { id: number; name: string }): BomLine => ({
  inventoryItemId: o.id + 100, qty: 1, unit: "pcs", unitCostPiasters: 100, scrapPct: 0, qtyPerMeter: null, childRecipeId: null, isWip: false, ...o,
});
const R = (id: number, name: string, lines: BomLine[], outputQty = 1): BomRecipe => ({ id, name, outputQty, lines });
const map = (...r: BomRecipe[]) => new Map(r.map((x) => [x.id, x]));

describe("piastersOf", () => {
  it("جنيه إلى قروش من غير أرقام عائمة", () => {
    expect(piastersOf("12.50")).toBe(1250);
    expect(piastersOf("0.1")).toBe(10);
    expect(piastersOf("7")).toBe(700);
    expect(piastersOf("19.99")).toBe(1999);
    expect(piastersOf(null)).toBe(0);
    expect(piastersOf("1.234")).toBeNull();
    expect(piastersOf("-3")).toBeNull();
  });
});

describe("lineNeed", () => {
  it("الهالك: المسحوب = الصافي ÷ (1 − هالك)", () => {
    expect(lineNeed({ qty: 9, qtyPerMeter: null, scrapPct: 10 }, 1, null).gross).toBe(10);
  });
  it("الطول: كمية ثابتة + لكل متر × الطول (سلك = 2 × الطول)", () => {
    expect(lineNeed({ qty: 0, qtyPerMeter: 2, scrapPct: 0 }, 1, 1.5).net).toBe(3);
    expect(lineNeed({ qty: 0.1, qtyPerMeter: 2, scrapPct: 0 }, 1, 3).net).toBe(6.1);
  });
  it("طول ناقص أو هالك خارج المدى = ملاحظة ومعاملة آمنة", () => {
    expect(lineNeed({ qty: 1, qtyPerMeter: 2, scrapPct: 0 }, 1, null).issues).toContain("LENGTH_REQUIRED");
    const r = lineNeed({ qty: 5, qtyPerMeter: null, scrapPct: 100 }, 1, null);
    expect(r.issues).toContain("BAD_SCRAP");
    expect(r.gross).toBe(5);
  });
  it("الكمية بتتناسب مع المطلوب÷الناتج", () => {
    expect(lineNeed({ qty: 4, qtyPerMeter: null, scrapPct: 0 }, 2.5, null).net).toBe(10);
  });
});

describe("explodeBom: المستويات والتكلفة", () => {
  // مشترك = بدن + سلك(وسيط) ؛ السلك = نحاس + عزل
  const wire = R(2, "سلك", [L({ id: 21, name: "نحاس", qty: 0.5, unit: "kg", unitCostPiasters: 40000 }), L({ id: 22, name: "عزل", qty: 0.2, unit: "kg", unitCostPiasters: 5000 })]);
  const strip = R(1, "مشترك", [
    L({ id: 11, name: "بدن", qty: 1, unitCostPiasters: 1500 }),
    L({ id: 12, name: "سلك", qty: 1, unit: "pcs", isWip: true, childRecipeId: 2, unitCostPiasters: 0 }),
    L({ id: 13, name: "مسمار", qty: 4, unitCostPiasters: 25 }),
  ]);
  it("بتنزل لحد الخام وتجمع التكلفة بالقروش", () => {
    const e = explodeBom(map(strip, wire), 1, { qty: 10 });
    expect(e.issues).toEqual([]);
    const w = e.root.children.find((c) => c.name === "سلك")!;
    expect(w.kind).toBe("wip");
    expect(w.children.map((c) => c.name)).toEqual(["نحاس", "عزل"]);
    // سلك واحد: 0.5×40000 + 0.2×5000 = 21000 ؛ ×10 = 210000
    expect(w.costPiasters).toBe(210000);
    expect(e.totalCostPiasters).toBe(10 * 1500 + 210000 + 40 * 25);
    expect(e.root.unitCostPiasters).toBe(Math.round(e.totalCostPiasters / 10));
  });
  it("إجمالي الخامات الخام مجمّع (والوسيط مش جواه)", () => {
    const e = explodeBom(map(strip, wire), 1, { qty: 10 });
    expect(e.rawTotals.map((r) => r.name).sort()).toEqual(["بدن", "عزل", "مسمار", "نحاس"].sort());
    expect(e.rawTotals.find((r) => r.name === "نحاس")!.qty).toBe(5);
    expect(e.rawTotals.reduce((s, r) => s + r.costPiasters, 0)).toBe(e.totalCostPiasters);
  });
  it("نفس الخامة في مستويين بتتجمع", () => {
    const sub = R(3, "جزء", [L({ id: 31, name: "نحاس", qty: 2, inventoryItemId: 121, unit: "kg", unitCostPiasters: 40000 })]);
    const top = R(4, "كل", [L({ id: 41, name: "نحاس", qty: 1, inventoryItemId: 121, unit: "kg", unitCostPiasters: 40000 }), L({ id: 42, name: "جزء", isWip: true, childRecipeId: 3 })]);
    const e = explodeBom(map(top, sub), 4, { qty: 1 });
    const cu = e.rawTotals.find((r) => r.name === "نحاس")!;
    expect(cu.qty).toBe(3);
    expect(cu.costPiasters).toBe(120000);
  });
  it("الهالك والطول داخل الشجرة", () => {
    const cable = R(5, "كابل", [L({ id: 51, name: "سلك خام", qty: 0, qtyPerMeter: 2, scrapPct: 10, unit: "m", unitCostPiasters: 1000 })]);
    const e = explodeBom(map(cable), 5, { qty: 100, lengthM: 3 });
    // صافي 600 م، مسحوب 600/0.9 = 666.667
    expect(e.root.children[0].netQty).toBe(600);
    expect(e.root.children[0].qty).toBe(666.667);
    expect(e.totalCostPiasters).toBe(Math.round(666.667 * 1000));
  });
  it("outputQty أكبر من 1: الكمية للقطعة الواحدة", () => {
    const r = R(6, "حقن", [L({ id: 61, name: "حبيبات", qty: 5, unit: "kg" })], 10);
    expect(explodeBom(map(r), 6, { qty: 4 }).root.children[0].qty).toBe(2);
  });
});

describe("explodeBom: الحماية", () => {
  it("دورة: ملاحظة CYCLE وما بتلفش للأبد", () => {
    const a = R(1, "أ", [L({ id: 11, name: "ب", isWip: true, childRecipeId: 2 })]);
    const b = R(2, "ب", [L({ id: 21, name: "أ", isWip: true, childRecipeId: 1 })]);
    const e = explodeBom(map(a, b), 1, { qty: 1 });
    expect(e.issues.some((i) => i.code === "CYCLE")).toBe(true);
    expect(e.nodeCount).toBeLessThan(10);
  });
  it("عمق زيادة عن السقف", () => {
    const rs: BomRecipe[] = [];
    for (let i = 1; i <= 12; i++) rs.push(R(i, `r${i}`, [L({ id: i * 10, name: `w${i}`, isWip: true, childRecipeId: i + 1 })]));
    rs.push(R(13, "leaf", [L({ id: 999, name: "خام" })]));
    const e = explodeBom(map(...rs), 1, { qty: 1, maxDepth: 4 });
    expect(e.issues.some((i) => i.code === "TOO_DEEP")).toBe(true);
  });
  it("سقف عدد العقد", () => {
    const lines = Array.from({ length: 50 }, (_, i) => L({ id: i + 1, name: `x${i}` }));
    const e = explodeBom(map(R(1, "كبير", lines)), 1, { qty: 1, maxNodes: 10 });
    expect(e.issues.some((i) => i.code === "TOO_MANY_NODES")).toBe(true);
    expect(e.nodeCount).toBeLessThanOrEqual(10);
  });
  it("وسيط من غير وصفة وخامة من غير سعر = ملاحظات", () => {
    const r = R(1, "م", [L({ id: 1, name: "وسيط", isWip: true, unitCostPiasters: 0 }), L({ id: 2, name: "خام بلا سعر", unitCostPiasters: 0 })]);
    const codes = explodeBom(map(r), 1, { qty: 1 }).issues.map((i) => i.code);
    expect(codes).toContain("WIP_NO_RECIPE");
    expect(codes).toContain("NO_COST");
  });
  it("وصفة مش موجودة", () => {
    expect(explodeBom(new Map(), 9, { qty: 1 }).issues[0].code).toBe("UNKNOWN_RECIPE");
  });
});

describe("كشف الدورة قبل الحفظ", () => {
  const g = new Map<number, number[]>([[1, [2]], [2, [3]], [3, []]]);
  it("رسم سليم", () => expect(findCycle(g)).toBeNull());
  it("ربط يقفل دورة بيتكشف", () => {
    // الدورة المقفولة بتتبدئ من أول عقدة بيزورها البحث، فالترتيب الدوراني مش ثابت: نتأكد إنها مقفولة وفيها الثلاثة
    const c = cycleIfLinked(g, 3, [1]);
    expect(c).not.toBeNull();
    expect(c![0]).toBe(c![c!.length - 1]);
    expect([...new Set(c)].sort()).toEqual([1, 2, 3]);
    expect(cycleIfLinked(g, 1, [1])).toEqual([1, 1]);
  });
  it("ربط سليم", () => expect(cycleIfLinked(g, 1, [3])).toBeNull());
  it("العمق", () => {
    expect(treeDepth(g, 1)).toBe(3);
    expect(treeDepth(new Map([[1, [1]]]), 1)).toBe(Infinity);
  });
});

describe("هالك ثابت لكل تشغيلة (ADR 0070)", () => {
  it("المسحوب = الصافي ÷ (1 − هالك) + الثابت، والثابت مرة واحدة مش لكل قطعة", () => {
    const r = lineNeed({ qty: 1, qtyPerMeter: null, scrapPct: 10, fixedScrapQty: 5 }, 10, null);
    expect(r.net).toBe(10);
    expect(r.gross).toBeCloseTo(16.111, 3);
    // نفس الثابت على 100 قطعة: بيفضل 5 (مش 500)
    expect(lineNeed({ qty: 1, qtyPerMeter: null, scrapPct: 0, fixedScrapQty: 5 }, 100, null).gross).toBe(105);
    expect(lineNeed({ qty: 1, qtyPerMeter: null, scrapPct: 0, fixedScrapQty: 5 }, 10, null).explain.fixedScrapQty).toBe(5);
  });
  it("الثابت بيدخل في الشجرة والتكلفة", () => {
    const r = R(7, "حقن", [L({ id: 71, name: "حبيبات", qty: 2, unit: "kg", unitCostPiasters: 1000, fixedScrapQty: 3 })]);
    const e = explodeBom(map(r), 7, { qty: 10 });
    expect(e.root.children[0].qty).toBe(23);
    expect(e.totalCostPiasters).toBe(23000);
  });
});

describe("وحدات العدّ بتتقرّب لأعلى (ADR 0070)", () => {
  it("isCountUnit: عربي وإنجليزي وبفراغات وحالة أحرف، والمستمر لا", () => {
    expect(isCountUnit("قطعة")).toBe(true);
    expect(isCountUnit(" PCS ")).toBe(true);
    expect(isCountUnit("كرتونة")).toBe(true);
    expect(isCountUnit("kg")).toBe(false);
    expect(isCountUnit("متر")).toBe(false);
    expect(isCountUnit(undefined)).toBe(false);
    expect(isCountUnit("")).toBe(false);
  });
  it("400 مسمار بهالك 3% = 413 (مش 412.371)، والكيلو بيفضل بكسور", () => {
    const pcs = lineNeed({ qty: 4, qtyPerMeter: null, scrapPct: 3, unit: "pcs" }, 100, null);
    expect(pcs.net).toBe(400);
    expect(pcs.gross).toBe(413);
    expect(pcs.explain.roundedUp).toBe(true);
    expect(lineNeed({ qty: 4, qtyPerMeter: null, scrapPct: 3, unit: "kg" }, 100, null).gross).toBe(412.371);
  });
  it("العدد الصحيح بالظبط ما بيتقرّبش لفوق بسبب الأعداد العائمة", () => {
    const r = lineNeed({ qty: 0.1, qtyPerMeter: null, scrapPct: 0, unit: "pcs" }, 30, null);
    expect(r.gross).toBe(3);
    expect(r.explain.roundedUp).toBe(false);
  });
  it("الوسيط بالقطعة بيتصنّع بعدد صحيح فالطلب على أبنائه بيتبني على العدد الصحيح", () => {
    const child = R(8, "غلاف", [L({ id: 81, name: "لدائن", qty: 1, unit: "kg", unitCostPiasters: 100 })]);
    const top = R(9, "مشترك", [L({ id: 91, name: "غلاف", qty: 1, unit: "pcs", scrapPct: 3, isWip: true, childRecipeId: 8 })]);
    const e = explodeBom(map(top, child), 9, { qty: 10 });
    expect(e.root.children[0].qty).toBe(11); // 10.309 → 11 قطعة
    expect(e.root.children[0].children[0].qty).toBe(11);
  });
});

describe("«ليه الرقم ده؟» (R3)", () => {
  it("بيرجّع مكوّنات الحساب كلها", () => {
    const r = R(10, "كابل", [L({ id: 101, name: "سلك", qty: 0.5, qtyPerMeter: 2, scrapPct: 10, unit: "m", unitCostPiasters: 100 })]);
    const x = explodeBom(map(r), 10, { qty: 4, lengthM: 3 }).root.children[0].explain!;
    expect(x).toMatchObject({ base: 0.5, perMeter: 2, lengthM: 3, factor: 4, scrapPct: 10, fixedScrapQty: 0, roundedUp: false });
  });
  it("من غير طول: الطول مش بيتعرض وفيه ملاحظة", () => {
    const x = lineNeed({ qty: 1, qtyPerMeter: 2, scrapPct: 0 }, 1, null);
    expect(x.explain.lengthM).toBeNull();
    expect(x.issues).toContain("LENGTH_REQUIRED");
  });
});

describe("التكلفة المجمّدة ما بتتجمّدش على شجرة مقطوعة (ADR 0070)", () => {
  const chain = map(R(1, "أ", [L({ id: 11, name: "ب", isWip: true, childRecipeId: 2 })]), R(2, "ب", [L({ id: 21, name: "خام", unitCostPiasters: 500 })]));
  it("شجرة سليمة: رقم", () => {
    expect(freezeExplosion(explodeBom(chain, 1, { qty: 1 }), 1, null, new Date()).costPiasters).toBe(500);
  });
  it("عمق مقطوع: null مش رقم ناقص", () => {
    const e = explodeBom(chain, 1, { qty: 1, maxDepth: 1 });
    expect(e.issues.map((i) => i.code)).toContain("TOO_DEEP");
    expect(freezeExplosion(e, 1, null, new Date()).costPiasters).toBeNull();
  });
  it("عدد عقد مقطوع و ناتج صفر: null", () => {
    const many = map(R(1, "أ", [L({ id: 11, name: "س" }), L({ id: 12, name: "ص" }), L({ id: 13, name: "ع" })]));
    expect(freezeExplosion(explodeBom(many, 1, { qty: 1, maxNodes: 2 }), 1, null, new Date()).costPiasters).toBeNull();
    expect(freezeExplosion(explodeBom(map(R(1, "أ", [L({ id: 11, name: "س" })], 0)), 1, { qty: 1 }), 1, null, new Date()).costPiasters).toBeNull();
  });
  it("خامة من غير سعر ملاحظة بس: الرقم بيتجمّد والملاحظة في اللقطة", () => {
    const f = freezeExplosion(explodeBom(map(R(1, "أ", [L({ id: 11, name: "س", unitCostPiasters: 0 })])), 1, { qty: 1 }), 1, null, new Date());
    expect(f.costPiasters).toBe(0);
    expect(f.snapshot.issues.map((i) => i.code)).toContain("NO_COST");
    expect(COST_BLOCKING_ISSUES.has("NO_COST")).toBe(false);
  });
});

// ── اختبار خصائص عشوائي (مولّد ثابت البذرة = قابل للإعادة): رسوم DAG عشوائية ──
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
/** وصفات 1..n؛ الوصفة i ممكن تستهلك وصفات j > i فقط (DAG مضمون)، وكلها بوحدات مستمرة وبدون هالك ثابت. */
function randomDag(seed: number, n: number): Map<number, BomRecipe> {
  const r = rng(seed);
  const out = new Map<number, BomRecipe>();
  for (let i = 1; i <= n; i++) {
    const lines: BomLine[] = [];
    const raws = 1 + Math.floor(r() * 3);
    for (let k = 0; k < raws; k++) lines.push(L({ id: i * 100 + k, name: `خام${i}-${k}`, qty: 1 + Math.floor(r() * 5), unit: "kg", unitCostPiasters: 50 + Math.floor(r() * 500), scrapPct: Math.floor(r() * 4) * 5, qtyPerMeter: r() < 0.3 ? 1 + Math.floor(r() * 3) : null }));
    for (let j = i + 1; j <= n; j++) if (r() < 0.35) lines.push(L({ id: i * 100 + 50 + j, name: `وسيط${j}`, qty: 1 + Math.floor(r() * 3), unit: "kg", unitCostPiasters: 0, isWip: true, childRecipeId: j, inventoryItemId: null }));
    out.set(i, R(i, `وصفة${i}`, lines, 1 + Math.floor(r() * 4)));
  }
  return out;
}
const graphOf = (m: Map<number, BomRecipe>) => new Map([...m].map(([id, rec]) => [id, rec.lines.filter((l) => l.childRecipeId !== null).map((l) => l.childRecipeId as number)]));

describe("خصائص عشوائية (200 رسم)", () => {
  it("DAG: مفيش دورة، التفكيك ما بيرميش، مفيش ملاحظات حرجة، والتكلفة = مجموع الخامات (±قرش لكل خامة)", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const recipes = randomDag(seed, 3 + (seed % 6));
      expect(findCycle(graphOf(recipes))).toBeNull();
      const e = explodeBom(recipes, 1, { qty: 7, lengthM: 2.5 });
      expect(e.issues.filter((i) => ["CYCLE", "UNKNOWN_RECIPE", "LENGTH_REQUIRED", "BAD_OUTPUT_QTY"].includes(i.code)).length).toBe(0);
      const sum = e.rawTotals.reduce((s, r) => s + r.costPiasters, 0);
      expect(Math.abs(sum - e.totalCostPiasters)).toBeLessThanOrEqual(e.rawTotals.length * 2 + 1);
      expect(Number.isInteger(e.totalCostPiasters)).toBe(true);
    }
  });
  it("الخطية: مضاعفة الكمية بتضاعف كل خامة (وحدات مستمرة وبدون هالك ثابت)", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const recipes = randomDag(seed * 7, 4 + (seed % 4));
      const a = explodeBom(recipes, 1, { qty: 3, lengthM: 2 }).rawTotals;
      const b = explodeBom(recipes, 1, { qty: 6, lengthM: 2 }).rawTotals;
      for (const x of a) {
        const y = b.find((r) => r.name === x.name && r.unit === x.unit);
        expect(y).toBeTruthy();
        expect(Math.abs((y as { qty: number }).qty - 2 * x.qty)).toBeLessThanOrEqual(0.01 * Math.max(1, x.qty));
      }
    }
  });
  it("حرف راجع بيعمل دورة: بيتكشف دايمًا، وcycleIfLinked بيتوقعها قبل الحفظ", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const n = 4 + (seed % 4);
      const g = graphOf(randomDag(seed * 13, n));
      // نلاقي حافة i→j ونضيف j→i
      const edge = [...g].flatMap(([from, tos]) => tos.map((to) => [from, to] as const))[0];
      if (!edge) continue;
      expect(cycleIfLinked(g, edge[1], [edge[0]])).not.toBeNull();
      const closed = new Map(g); closed.set(edge[1], [...(g.get(edge[1]) ?? []), edge[0]]);
      expect(findCycle(closed)).not.toBeNull();
    }
  });
  it("مفيش كمية سالبة أو NaN في أي خامة", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const e = explodeBom(randomDag(seed * 3, 5), 1, { qty: 1.5, lengthM: 0.5 });
      for (const r of e.rawTotals) { expect(Number.isFinite(r.qty)).toBe(true); expect(r.qty >= 0).toBe(true); }
    }
  });
});
