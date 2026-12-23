/**
 * U3 (ADR 0075): تحويل كمية سطر الوصفة (بوحدة السطر) لوحدة المخزون قبل أي مقارنة أو صرف أو تكلفة.
 * وحدة المخزون = inventory_items.unit، والتحويلات = foundation_unit_conversions (الفعّالة بس) للصنف الأساسي المربوط.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { foundationUnitConversionsTable, inventoryItemsTable } from "../db/schema";
import {
  applyUnitResolution, convertUnitPrice, normalizeUnitName, resolveUnitRatio, selectableUnits, unitKey,
  type UnitLink, type UnitResolution,
} from "./unitConversionCore";

type Exec = Pick<typeof db, "select">;

export interface ItemUnitContext { stockUnit: string | null; links: UnitLink[] }
export type UnitContexts = Map<number, ItemUnitContext>;

export async function loadUnitContexts(exec: Exec, inventoryItemIds: ReadonlyArray<number | null | undefined>): Promise<UnitContexts> {
  const ids = [...new Set(inventoryItemIds.filter((v): v is number => typeof v === "number"))];
  const out: UnitContexts = new Map();
  if (ids.length === 0) return out;
  const items = await exec
    .select({ id: inventoryItemsTable.id, unit: inventoryItemsTable.unit, foundationItemId: inventoryItemsTable.foundationItemId })
    .from(inventoryItemsTable)
    .where(inArray(inventoryItemsTable.id, ids));
  const fIds = [...new Set(items.map((i) => i.foundationItemId).filter((v): v is number => v !== null))];
  const convs = fIds.length
    ? await exec
        .select({ itemId: foundationUnitConversionsTable.itemId, fromUnit: foundationUnitConversionsTable.fromUnit, toUnit: foundationUnitConversionsTable.toUnit, factor: foundationUnitConversionsTable.factor })
        .from(foundationUnitConversionsTable)
        .where(and(inArray(foundationUnitConversionsTable.itemId, fIds), eq(foundationUnitConversionsTable.active, true)))
    : [];
  for (const it of items) {
    const links = it.foundationItemId === null ? [] : convs.filter((c) => c.itemId === it.foundationItemId).map((c) => ({ fromUnit: c.fromUnit, toUnit: c.toUnit, factor: String(c.factor) }));
    out.set(it.id, { stockUnit: it.unit && it.unit.trim() !== "" ? it.unit : null, links });
  }
  return out;
}

/** كم وحدة مخزون في وحدة سطر واحدة (عائم للتكلفة بس، مش للكميات)، أو null. */
function stockPerLineUnit(res: UnitResolution): number | null {
  if (res.kind === "same") return 1;
  if (res.kind === "none") return null;
  return Number(res.ratio.n) / Number(res.ratio.d);
}

export interface LineStock {
  /** هل قدرنا نحوّل (أو مفيش حاجة تتحوّل)؟ */
  ok: boolean;
  /** الكمية بوحدة المخزون (نص بـ3 خانات) — لو !ok بترجع كمية السطر زي ما هي (للعرض بس، ماتتحسبش). */
  qty: string;
  /** وحدة المخزون (أو وحدة السطر لو الصنف مالوش وحدة مخزون). */
  unit: string;
  resolution: UnitResolution;
}

/** الصنف من غير وحدة مخزون معرّفة، أو من غير ربط بمخزون: مفيش تحويل نقدر نعمله فاعتبرها نفس الوحدة (القرار القديم). */
export function lineToStock(ctxs: UnitContexts, inventoryItemId: number | null, lineUnit: string, qty: string | number, digits: 3 | 6 = 3): LineStock {
  const q = typeof qty === "number" ? qty.toFixed(3) : qty;
  const ctx = inventoryItemId === null ? undefined : ctxs.get(inventoryItemId);
  if (!ctx || ctx.stockUnit === null) return { ok: true, qty: digits === 6 ? applyUnitResolution(q, { kind: "same" }, 6) ?? q : q, unit: lineUnit, resolution: { kind: "same" } };
  const resolution = resolveUnitRatio(lineUnit, ctx.stockUnit, ctx.links);
  const converted = applyUnitResolution(q, resolution, digits);
  return converted === null
    ? { ok: false, qty: q, unit: lineUnit, resolution }
    : { ok: true, qty: converted, unit: ctx.stockUnit, resolution };
}

/** كام وحدة مخزون في وحدة السطر الواحدة (لتحويل سعر المخزون لسعر وحدة السطر). null لو مفيش تحويل. */
export function stockPerLine(ctxs: UnitContexts, inventoryItemId: number | null, lineUnit: string): number | null {
  const ctx = inventoryItemId === null ? undefined : ctxs.get(inventoryItemId);
  if (!ctx || ctx.stockUnit === null) return 1;
  return stockPerLineUnit(resolveUnitRatio(lineUnit, ctx.stockUnit, ctx.links));
}

export function unitOptionsFor(ctx: ItemUnitContext | undefined): string[] {
  if (!ctx || ctx.stockUnit === null) return [];
  return selectableUnits(ctx.stockUnit, ctx.links);
}

export const sameUnit = (a: string, b: string): boolean => unitKey(a) === unitKey(b);

export interface EntryUnit {
  unit: string;
  /** كام وحدة مخزون في وحدة الإدخال الواحدة (نص بـ6 خانات) — للمعاينة بس، الحساب الفعلي بيتم في السيرفر. */
  stockPerUnit: string;
}

/** وحدات الإدخال المتاحة لصنف (وحدة المخزون أولًا) مع معامل كل وحدة. فاضية لو الصنف مالوش وحدة بديلة. */
export function entryUnitsFor(ctx: ItemUnitContext | undefined): EntryUnit[] {
  if (!ctx || ctx.stockUnit === null) return [];
  const units = selectableUnits(ctx.stockUnit, ctx.links);
  if (units.length < 2) return [];
  const out: EntryUnit[] = [];
  for (const u of units) {
    const per = applyUnitResolution("1.000", resolveUnitRatio(u, ctx.stockUnit, ctx.links), 6);
    if (per !== null) out.push({ unit: u, stockPerUnit: per });
  }
  return out;
}

export type EntryConversion =
  | { ok: true; qty: string; unitPrice: string | null | undefined; note: string | null }
  | { ok: false; code: "ENTRY_QTY_INVALID" | "ENTRY_PRICE_INVALID" | "ENTRY_UNIT_UNRESOLVED" | "ENTRY_QTY_TOO_SMALL"; message: string };

/**
 * U6 (ADR 0080): كمية حركة مخزون مُدخلة بوحدة غير وحدة المخزون ← كمية بوحدة المخزون.
 * الكمية والسعر بيتحوّلوا بنفس المعاملات (دقة BigInt) والقيمة الإجمالية بتفضل ثابتة، والمُدخل الأصلي بيتسجّل في الملاحظة.
 * من غير `unit` أو بنفس وحدة المخزون: ولا حاجة بتتغيّر.
 */
export function convertEntry(ctxs: UnitContexts, inventoryItemId: number, unit: string | null | undefined, qty: string, unitPrice: string | null | undefined): EntryConversion {
  const ctx = ctxs.get(inventoryItemId);
  if (!unit || !ctx || ctx.stockUnit === null || unitKey(unit) === unitKey(ctx.stockUnit)) return { ok: true, qty, unitPrice, note: null };
  if (!/^\d+(\.\d{1,3})?$/.test(qty.trim())) return { ok: false, code: "ENTRY_QTY_INVALID", message: "الكمية لازم تكون رقم (لحد 3 أرقام عشرية)" };
  const resolution = resolveUnitRatio(unit, ctx.stockUnit, ctx.links);
  const stockQty = applyUnitResolution(qty.trim(), resolution, 3);
  if (stockQty === null) return { ok: false, code: "ENTRY_UNIT_UNRESOLVED", message: `مفيش تحويل من «${unit}» لـ«${ctx.stockUnit}» في البيانات الأساسية للصنف ده` };
  if (!(Number(stockQty) > 0)) return { ok: false, code: "ENTRY_QTY_TOO_SMALL", message: `الكمية دي بعد التحويل أقل من 0.001 ${ctx.stockUnit}` };
  let price: string | null | undefined = unitPrice;
  if (unitPrice !== undefined && unitPrice !== null && unitPrice.trim() !== "") {
    price = convertUnitPrice(unitPrice.trim(), resolution);
    if (price === null) return { ok: false, code: "ENTRY_PRICE_INVALID", message: "السعر لازم يكون رقم (لحد 4 أرقام عشرية)" };
  }
  return { ok: true, qty: stockQty, unitPrice: price, note: `المُدخل: ${qty.trim()} ${normalizeUnitName(unit)}` };
}

/** سياق وحدات صنف أساسي لسه ماتسجّلش في المخزون (وحدته الأساسية + تحويلاته الفعّالة). */
export async function loadFoundationUnitContext(exec: Exec, foundationItemId: number, baseUnit: string | null): Promise<ItemUnitContext> {
  const convs = await exec
    .select({ fromUnit: foundationUnitConversionsTable.fromUnit, toUnit: foundationUnitConversionsTable.toUnit, factor: foundationUnitConversionsTable.factor })
    .from(foundationUnitConversionsTable)
    .where(and(eq(foundationUnitConversionsTable.itemId, foundationItemId), eq(foundationUnitConversionsTable.active, true)));
  return { stockUnit: baseUnit && baseUnit.trim() !== "" ? baseUnit : null, links: convs.map((c) => ({ fromUnit: c.fromUnit, toUnit: c.toUnit, factor: String(c.factor) })) };
}

/** سعر بوحدة إدخال ← سعر وحدة المخزون (4 خانات). null لو الوحدة مالهاش تحويل أو السعر غلط. من غير وحدة/نفس الوحدة: السعر زي ما هو (بـ4 خانات). */
export function stockPriceOf(ctx: ItemUnitContext, unit: string | null | undefined, price: string): string | null {
  const res: UnitResolution = !unit || ctx.stockUnit === null || unitKey(unit) === unitKey(ctx.stockUnit) ? { kind: "same" } : resolveUnitRatio(unit, ctx.stockUnit, ctx.links);
  return convertUnitPrice(price, res);
}
