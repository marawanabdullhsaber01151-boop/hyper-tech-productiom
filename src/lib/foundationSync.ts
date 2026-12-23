/** ADR 0076 — تنفيذ ربط الصنف الأساسي بالمخزن والوصفات داخل نفس الـtransaction. */
import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  bomRecipeItemsTable, bomRecipesTable, inventoryItemsTable, purchaseOrderItemsTable, purchaseOrdersTable, stockBalancesTable,
} from "../db/schema";
import { WIP_ORDER_DONE_STATUSES } from "./wipNettingCore";
import { unitKey } from "./unitConversionCore";
import { hasAnySync, planSync, unitBlockMessage, type FoundationSnapshot, type UnitBlock } from "./foundationSyncCore";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SyncSummary {
  inventoryItems: number;
  recipes: number;
  recipeLines: number;
  /** سطور وصفات كانت بالوحدة القديمة واتغيّرت للجديدة (تصحيح وحدة). */
  linesUnitRenamed: number;
  changed: string[];
}

const EMPTY: SyncSummary = { inventoryItems: 0, recipes: 0, recipeLines: 0, linesUnitRenamed: 0, changed: [] };

async function unitBlocks(tx: Tx, foundationItemId: number, invIds: number[]): Promise<UnitBlock[]> {
  const blocks: UnitBlock[] = [];
  if (invIds.length) {
    const stock = await tx
      .select({ name: inventoryItemsTable.name })
      .from(stockBalancesTable)
      .innerJoin(inventoryItemsTable, eq(inventoryItemsTable.id, stockBalancesTable.itemId))
      .where(and(inArray(stockBalancesTable.itemId, invIds), sql`(${stockBalancesTable.qty} <> 0 OR ${stockBalancesTable.reservedQty} <> 0 OR ${stockBalancesTable.quarantineQty} <> 0)`));
    const legacy = await tx
      .select({ name: inventoryItemsTable.name })
      .from(inventoryItemsTable)
      .where(and(inArray(inventoryItemsTable.id, invIds), sql`(${inventoryItemsTable.qty} <> 0 OR ${inventoryItemsTable.reservedQty} <> 0 OR ${inventoryItemsTable.quarantineQty} <> 0)`));
    const names = [...new Set([...stock, ...legacy].map((r) => r.name))];
    if (names.length) blocks.push({ reason: "STOCK_ON_HAND", count: names.length, examples: names.slice(0, 3) });

    const po = await tx
      .select({ number: purchaseOrdersTable.poNumber })
      .from(purchaseOrderItemsTable)
      .innerJoin(purchaseOrdersTable, eq(purchaseOrdersTable.id, purchaseOrderItemsTable.poId))
      .where(and(inArray(purchaseOrderItemsTable.inventoryItemId, invIds), notInArray(purchaseOrdersTable.status, ["received", "cancelled"])));
    const poNums = [...new Set(po.map((r) => r.number))];
    if (poNums.length) blocks.push({ reason: "OPEN_PURCHASE", count: poNums.length, examples: poNums.slice(0, 3) });
  }
  // أوامر إنتاج شغّالة: الصنف خامة (في requested_materials) أو هو الناتج (وصفته مربوطة بيه)
  const done = WIP_ORDER_DONE_STATUSES.map((s) => `'${s}'`).join(",");
  const open = await tx.execute(sql`
    SELECT o.order_number FROM production_workflow_orders o
    WHERE o.workflow_status NOT IN (${sql.raw(done)})
      AND (
        EXISTS (SELECT 1 FROM bom_recipes r WHERE r.id = o.bom_recipe_id AND r.foundation_item_id = ${foundationItemId})
        ${invIds.length ? sql`OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(o.requested_materials, '[]'::jsonb)) m WHERE (m->>'inventoryItemId')::int IN (${sql.join(invIds.map((i) => sql`${i}`), sql`, `)}))` : sql``}
      )
    ORDER BY o.id LIMIT 20`);
  const nums = ((open as unknown as { rows?: Array<{ order_number: string }> }).rows ?? (open as unknown as Array<{ order_number: string }>)).map((r) => r.order_number);
  if (nums.length) blocks.push({ reason: "OPEN_PRODUCTION", count: nums.length, examples: nums.slice(0, 3) });
  return blocks;
}

/**
 * بينقل تعديل الصنف الأساسي لأصناف المخزن المربوطة (الاسم، الكود، الحد الأدنى، الوحدة) وللوصفات (اسم/كود المنتج) وأسماء المكوّنات.
 * الوحدة: بتتغيّر بس لو مفيش رصيد ولا أوامر شراء ولا أوامر إنتاج شغّالة (وإلا 409 `UNIT_CHANGE_BLOCKED`)،
 * وسطور الوصفات اللي وحدتها كانت الوحدة القديمة بتتصحّح للجديدة بنفس الأرقام.
 * أوامر الإنتاج الشغّالة مابتتلمسش خالص.
 */
export async function syncFoundationItemToStock(tx: Tx, foundationItemId: number, before: FoundationSnapshot, after: FoundationSnapshot): Promise<SyncSummary> {
  const plan = planSync(before, after);
  if (!hasAnySync(plan)) return { ...EMPTY };

  const inv = await tx.select().from(inventoryItemsTable).where(eq(inventoryItemsTable.foundationItemId, foundationItemId)).for("update");
  const invIds = inv.map((i) => i.id);

  if (plan.unitChanged) {
    const blocks = await unitBlocks(tx, foundationItemId, invIds);
    if (blocks.length) throw Object.assign(new Error(unitBlockMessage(blocks)), { status: 409, code: "UNIT_CHANGE_BLOCKED", details: { blocks } });
  }
  if (plan.codeChanged && invIds.length) {
    const [clash] = await tx.select({ id: inventoryItemsTable.id, name: inventoryItemsTable.name }).from(inventoryItemsTable)
      .where(and(eq(inventoryItemsTable.code, after.code), invIds.length ? sql`${inventoryItemsTable.id} NOT IN (${sql.join(invIds.map((i) => sql`${i}`), sql`, `)})` : sql`true`)).limit(1);
    if (clash) throw Object.assign(new Error(`الكود «${after.code}» مستخدم في المخزن لصنف تاني («${clash.name}»). اختار كود تاني.`), { status: 409, code: "CODE_TAKEN_IN_STOCK" });
  }

  const summary: SyncSummary = { ...EMPTY, changed: [] };
  if (invIds.length) {
    const set: Partial<typeof inventoryItemsTable.$inferInsert> = { updatedAt: new Date() };
    if (plan.nameChanged) set.name = after.name;
    if (plan.codeChanged) set.code = after.code;
    if (plan.minChanged) set.minQty = after.minStock;
    if (plan.unitChanged) set.unit = after.baseUnit;
    await tx.update(inventoryItemsTable).set(set).where(inArray(inventoryItemsTable.id, invIds));
    summary.inventoryItems = invIds.length;
  }

  if (plan.nameChanged || plan.codeChanged) {
    const recSet: Partial<typeof bomRecipesTable.$inferInsert> = { updatedAt: new Date() };
    if (plan.nameChanged) recSet.productName = after.name;
    if (plan.codeChanged) recSet.productCode = after.code;
    const rec = await tx.update(bomRecipesTable).set(recSet).where(eq(bomRecipesTable.foundationItemId, foundationItemId)).returning({ id: bomRecipesTable.id });
    summary.recipes = rec.length;
  }
  if (plan.nameChanged && invIds.length) {
    const lines = await tx.update(bomRecipeItemsTable).set({ materialName: after.name })
      .where(and(inArray(bomRecipeItemsTable.inventoryItemId, invIds), ne(bomRecipeItemsTable.materialName, after.name))).returning({ id: bomRecipeItemsTable.id });
    summary.recipeLines = lines.length;
  }
  if (plan.unitChanged && invIds.length) {
    const lines = await tx.select({ id: bomRecipeItemsTable.id, unit: bomRecipeItemsTable.unit }).from(bomRecipeItemsTable).where(inArray(bomRecipeItemsTable.inventoryItemId, invIds));
    const old = unitKey(before.baseUnit);
    const ids = lines.filter((l) => unitKey(l.unit) === old).map((l) => l.id);
    if (ids.length) await tx.update(bomRecipeItemsTable).set({ unit: after.baseUnit }).where(inArray(bomRecipeItemsTable.id, ids));
    summary.linesUnitRenamed = ids.length;
  }
  summary.changed = [plan.nameChanged && "name", plan.codeChanged && "code", plan.minChanged && "minStock", plan.unitChanged && "baseUnit"].filter((x): x is string => !!x);
  return summary;
}
