/** @format */
// صنف مخزون المنتج الوسيط: كل منتج وسيط في البيانات الأساسية له صنف مخزون واحد بفئة «وسيط» (بيحدد مخزن تحت التشغيل).
// بيتعمل تلقائي أول ما الوسيط ياخد وصفة أو أمر إنتاج، فمفيش خطوة يدوية بتتنسي، وناتج الأمر الداخلي بيدخل المخزن لوحده.
import { and, desc, eq, inArray } from "drizzle-orm";
import { bomRecipesTable, foundationItemsTable, inventoryItemsTable } from "../db/schema";
import { WIP_INVENTORY_CATEGORY, WIP_ITEM_TYPE } from "./wipCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/** صنف المخزون للمنتج الوسيط: بيرجّعه لو موجود، وبيعمله لو لأ. فئته لازم «وسيط» (لو فيه رصيد بفئة تانية بنرفض مش بنخمّن). */
export async function ensureWipInventoryItem(tx: Tx, foundationItemId: number): Promise<number> {
  const [item] = await tx.select().from(foundationItemsTable).where(eq(foundationItemsTable.id, foundationItemId)).limit(1);
  if (!item || item.itemType !== WIP_ITEM_TYPE) {
    throw Object.assign(new Error("الصنف مش منتج وسيط في البيانات الأساسية"), { status: 400, code: "NOT_WIP_ITEM" });
  }
  const [existing] = await tx
    .select({ id: inventoryItemsTable.id, category: inventoryItemsTable.category, qty: inventoryItemsTable.qty })
    .from(inventoryItemsTable)
    .where(eq(inventoryItemsTable.foundationItemId, foundationItemId))
    .for("update")
    .limit(1);
  if (existing) {
    if (existing.category === WIP_INVENTORY_CATEGORY) return existing.id;
    if (Number(existing.qty) !== 0) {
      throw Object.assign(new Error(`صنف المخزون المربوط بـ«${item.name}» فئته «${existing.category}» وعليه رصيد. صحّح الفئة لـ«وسيط» من المخزون الأول.`), { status: 409, code: "WIP_ITEM_WRONG_CATEGORY" });
    }
    await tx.update(inventoryItemsTable).set({ category: WIP_INVENTORY_CATEGORY, updatedAt: new Date() }).where(eq(inventoryItemsTable.id, existing.id));
    return existing.id;
  }
  // كود الصنف فريد في المخزون: لو فيه صنف مخزون بنفس الكود (اتعمل قبل كده من غير ربط) بنربطه بدل ما الإدخال يقع بتعارض الكود
  const [sameCode] = await tx
    .select({ id: inventoryItemsTable.id, category: inventoryItemsTable.category, qty: inventoryItemsTable.qty, foundationItemId: inventoryItemsTable.foundationItemId })
    .from(inventoryItemsTable)
    .where(eq(inventoryItemsTable.code, item.code))
    .for("update")
    .limit(1);
  if (sameCode) {
    if (sameCode.foundationItemId !== null && sameCode.foundationItemId !== foundationItemId) {
      throw Object.assign(new Error(`كود «${item.code}» مستخدم في صنف مخزون تاني مربوط بصنف مختلف. صحّح الكود أو الربط الأول.`), { status: 409, code: "WIP_ITEM_CODE_TAKEN" });
    }
    if (sameCode.category !== WIP_INVENTORY_CATEGORY && Number(sameCode.qty) !== 0) {
      throw Object.assign(new Error(`صنف المخزون بكود «${item.code}» فئته «${sameCode.category}» وعليه رصيد. صحّح الفئة لـ«وسيط» من المخزون الأول.`), { status: 409, code: "WIP_ITEM_WRONG_CATEGORY" });
    }
    await tx.update(inventoryItemsTable).set({ category: WIP_INVENTORY_CATEGORY, foundationItemId, updatedAt: new Date() }).where(eq(inventoryItemsTable.id, sameCode.id));
    return sameCode.id;
  }
  const [created] = await tx
    .insert(inventoryItemsTable)
    .values({ code: item.code, name: item.name, category: WIP_INVENTORY_CATEGORY, unit: item.baseUnit, foundationItemId, minQty: item.minStock ?? "0" })
    .returning({ id: inventoryItemsTable.id });
  return created!.id;
}

/** صنف مخزون الوسيط لوصفة (من وصفتها لصنفها في البيانات الأساسية). */
export async function wipInventoryItemForRecipe(tx: Tx, bomRecipeId: number | null): Promise<number> {
  if (!bomRecipeId) throw Object.assign(new Error("الأمر مش مربوط بوصفة تصنيع"), { status: 409, code: "NO_RECIPE" });
  const [r] = await tx.select({ foundationItemId: bomRecipesTable.foundationItemId }).from(bomRecipesTable).where(eq(bomRecipesTable.id, bomRecipeId)).limit(1);
  if (!r?.foundationItemId) throw Object.assign(new Error("وصفة المنتج الوسيط مش مربوطة بصنف في البيانات الأساسية"), { status: 409, code: "RECIPE_UNLINKED" });
  return ensureWipInventoryItem(tx, r.foundationItemId);
}

export type WipSuggestion = { recipeId: number | null; recipeName: string | null };

/**
 * اقتراح «اطلب إنتاج وسيط»: لكل صنف مخزون فئته «وسيط» (من أصناف الخامات المطلوبة) أحدث وصفة فعّالة لمنتجه الوسيط.
 * الصنف اللي مالوش وصفة بيرجع recipeId=null (الشاشة بتقول «اعمل له وصفة»). الأصناف التانية مابترجعش خالص.
 */
export async function wipSuggestionsFor(tx: Tx, inventoryItemIds: ReadonlyArray<number>): Promise<Map<number, WipSuggestion>> {
  const out = new Map<number, WipSuggestion>();
  const ids = [...new Set(inventoryItemIds)];
  if (!ids.length) return out;
  const items: Array<{ id: number; foundationItemId: number | null }> = await tx
    .select({ id: inventoryItemsTable.id, foundationItemId: inventoryItemsTable.foundationItemId })
    .from(inventoryItemsTable)
    .where(and(inArray(inventoryItemsTable.id, ids), eq(inventoryItemsTable.category, WIP_INVENTORY_CATEGORY)));
  if (!items.length) return out;
  const foundationIds = items.map((i) => i.foundationItemId).filter((x): x is number => typeof x === "number");
  const recipes: Array<{ id: number; foundationItemId: number | null; productName: string }> = foundationIds.length
    ? await tx
        .select({ id: bomRecipesTable.id, foundationItemId: bomRecipesTable.foundationItemId, productName: bomRecipesTable.productName })
        .from(bomRecipesTable)
        .where(and(inArray(bomRecipesTable.foundationItemId, foundationIds), eq(bomRecipesTable.isActive, true)))
        .orderBy(desc(bomRecipesTable.id))
    : [];
  for (const it of items) {
    const r = it.foundationItemId === null ? undefined : recipes.find((x) => x.foundationItemId === it.foundationItemId);
    out.set(it.id, { recipeId: r?.id ?? null, recipeName: r?.productName ?? null });
  }
  return out;
}
