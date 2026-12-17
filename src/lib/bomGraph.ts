/** @format */
// تحميل رسم قوائم المواد من القاعدة + حراسة الدورة (ADR 0067). المنطق الحسابي في bomExplosionCore.ts (نقي).
// ربط المكوّن الوسيط بوصفته: صنف مخزون فئته «وسيط» ← صنفه في البيانات الأساسية ← أحدث وصفة فعّالة (وإلا أحدث وصفة) لنفس الصنف.
import { inArray } from "drizzle-orm";
import { db, bomRecipesTable, bomRecipeItemsTable, inventoryItemsTable } from "../db";
import { cycleIfLinked, findCycle, piastersOf, type BomLine, type BomRecipe, type RecipeGraph } from "./bomExplosionCore";
import { WIP_INVENTORY_CATEGORY } from "./wipCore";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Exec = typeof db | Tx;

export interface LoadedBom {
  recipes: Map<number, BomRecipe>;
  graph: Map<number, number[]>;
  /** وصفات تانية بتستهلك الوصفة دي كوسيط (where-used مباشر). */
  parents: Map<number, number[]>;
}

const num = (v: string | number | null | undefined, d = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/** مصنع الأوزان الصغير: بنحمّل كل الوصفات (مئات) بدل استعلام لكل مستوى. */
export async function loadBomGraph(executor: Exec = db): Promise<LoadedBom> {
  const exec = executor as unknown as typeof db;
  const recipeRows = await exec
    .select({ id: bomRecipesTable.id, name: bomRecipesTable.productName, outputQty: bomRecipesTable.outputQty, foundationItemId: bomRecipesTable.foundationItemId, isActive: bomRecipesTable.isActive })
    .from(bomRecipesTable);
  const itemRows = await exec.select().from(bomRecipeItemsTable);
  const invIds = [...new Set(itemRows.map((i) => i.inventoryItemId).filter((v): v is number => typeof v === "number"))];
  const invRows = invIds.length
    ? await exec
        .select({ id: inventoryItemsTable.id, category: inventoryItemsTable.category, foundationItemId: inventoryItemsTable.foundationItemId, avgCost: inventoryItemsTable.avgCost })
        .from(inventoryItemsTable)
        .where(inArray(inventoryItemsTable.id, invIds))
    : [];
  const inv = new Map(invRows.map((r) => [r.id, r]));

  // أحدث وصفة لكل صنف أساسي (الفعّالة أولًا)
  const byFoundation = new Map<number, { id: number; active: boolean }>();
  for (const r of recipeRows) {
    if (r.foundationItemId === null) continue;
    const cur = byFoundation.get(r.foundationItemId);
    if (!cur || (r.isActive && !cur.active) || (r.isActive === cur.active && r.id > cur.id)) byFoundation.set(r.foundationItemId, { id: r.id, active: r.isActive });
  }

  const linesByRecipe = new Map<number, BomLine[]>();
  for (const it of itemRows) {
    const iv = it.inventoryItemId !== null ? inv.get(it.inventoryItemId) : undefined;
    const isWip = iv?.category === WIP_INVENTORY_CATEGORY;
    const childRecipeId = isWip && iv?.foundationItemId != null ? (byFoundation.get(iv.foundationItemId)?.id ?? null) : null;
    let cost = piastersOf(it.unitCost) ?? 0;
    // سعر المكوّن لو مش مكتوب على السطر: متوسط تكلفة صنف المخزون (قروش بالتقريب)
    if (cost <= 0 && iv?.avgCost != null) cost = Math.round(num(iv.avgCost) * 100);
    const line: BomLine = {
      id: it.id, name: it.materialName, inventoryItemId: it.inventoryItemId, qty: num(it.qty), unit: it.unit,
      unitCostPiasters: cost, scrapPct: num(it.scrapPct), qtyPerMeter: it.qtyPerMeter === null ? null : num(it.qtyPerMeter),
      childRecipeId, isWip,
    };
    const arr = linesByRecipe.get(it.recipeId) ?? [];
    arr.push(line);
    linesByRecipe.set(it.recipeId, arr);
  }

  const recipes = new Map<number, BomRecipe>();
  const graph = new Map<number, number[]>();
  const parents = new Map<number, number[]>();
  for (const r of recipeRows) {
    const lines = linesByRecipe.get(r.id) ?? [];
    recipes.set(r.id, { id: r.id, name: r.name, outputQty: num(r.outputQty, 1), lines });
    const kids = [...new Set(lines.map((l) => l.childRecipeId).filter((v): v is number => v !== null))];
    graph.set(r.id, kids);
    for (const k of kids) parents.set(k, [...(parents.get(k) ?? []), r.id]);
  }
  return { recipes, graph, parents };
}

export const BOM_CYCLE_MESSAGE = "الوصفة دي هتعمل دورة: منتج وسيط بيدخل في نفسه (مباشرة أو من خلال وسيط تاني). شيل المكوّن اللي بيقفل الدورة.";

/** بعد أي تعديل على وصفات أو مكوّناتها جوه نفس المعاملة: لو الرسم فيه دورة، نرمي 409 فالمعاملة كلها ترجع. */
export async function assertNoBomCycle(tx: Exec): Promise<void> {
  const { graph } = await loadBomGraph(tx);
  const cycle = findCycle(graph as RecipeGraph);
  if (cycle) throw Object.assign(new Error(BOM_CYCLE_MESSAGE), { status: 409, code: "BOM_CYCLE", cycle });
}

export { cycleIfLinked };
