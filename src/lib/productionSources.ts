/** @format */
// W3: قراءة أرصدة الخامات في مخازن الخامات النشطة، لاختيار مخزن المصدر.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { inventoryItemsTable, stockBalancesTable, warehousesTable } from "../db/schema";
import { fromMilli, toMilli, type WarehouseKind } from "./warehouseCore";
import { sourceKindOf, type SourceCandidate } from "./productionSourceCore";

/** itemId → مخازن المصدر النشطة (حسب فئة الصنف) اللي فيها رصيد متاح (الرصيد بعد الحجر الصحي). */
export async function rawCandidates(itemIds: readonly number[]): Promise<Map<number, SourceCandidate[]>> {
  const out = new Map<number, SourceCandidate[]>();
  if (!itemIds.length) return out;
  const rows = await db
    .select({
      itemId: stockBalancesTable.itemId,
      warehouseId: warehousesTable.id,
      name: warehousesTable.name,
      isDefault: warehousesTable.isDefault,
      qty: stockBalancesTable.qty,
      quarantine: stockBalancesTable.quarantineQty,
      kind: warehousesTable.kind,
      category: inventoryItemsTable.category,
    })
    .from(stockBalancesTable)
    .innerJoin(warehousesTable, eq(warehousesTable.id, stockBalancesTable.warehouseId))
    .innerJoin(inventoryItemsTable, eq(inventoryItemsTable.id, stockBalancesTable.itemId))
    .where(and(inArray(stockBalancesTable.itemId, [...itemIds]), eq(warehousesTable.active, true)));
  for (const r of rows) {
    if (r.kind !== sourceKindOf(r.category)) continue;
    const free = Math.max(0, toMilli(Number(r.qty)) - toMilli(Number(r.quarantine)));
    const list = out.get(r.itemId) ?? [];
    list.push({ warehouseId: r.warehouseId, name: r.name, isDefault: r.isDefault, qty: String(fromMilli(free)) });
    out.set(r.itemId, list);
  }
  return out;
}

/** مخزن الرجوع الافتراضي من النوع المطلوب: الافتراضي النشط، وإلا الوحيد النشط، وإلا null (لازم اختيار). */
export async function defaultWarehouseOfKind(kind: WarehouseKind): Promise<number | null> {
  const rows = await db.select({ id: warehousesTable.id, isDefault: warehousesTable.isDefault }).from(warehousesTable).where(and(eq(warehousesTable.kind, kind), eq(warehousesTable.active, true))).limit(50);
  const def = rows.find((r) => r.isDefault);
  if (def) return def.id;
  return rows.length === 1 ? rows[0].id : null;
}
