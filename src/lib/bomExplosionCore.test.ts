// lesson:L10 — فك قائمة المواد: دورة، عمق، هالك، طول، تكلفة بالقروش
import { describe, expect, it } from "vitest";
import { cycleIfLinked, explodeBom, findCycle, lineNeed, piastersOf, treeDepth, type BomLine, type BomRecipe } from "./bomExplosionCore";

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
