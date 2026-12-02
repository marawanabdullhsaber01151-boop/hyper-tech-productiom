/** @format */
// حركات المخزون (W2): أنواع الاستجابة وأدوات نقية للفلاتر والإجماليات وسبب العكس.
export interface MvRow {
  id: number;
  createdAt: string;
  itemId: number;
  itemName: string;
  unit: string | null;
  warehouseId: number | null;
  warehouseName: string | null;
  warehouseKind: string | null;
  movementType: "in" | "out";
  qty: string;
  balanceBefore: number | null;
  balanceAfter: number | null;
  referenceType: string | null;
  referenceId: number | null;
  notes: string | null;
  reversedBy: number | null;
  reversible: boolean;
}
export interface MvPage {
  items: MvRow[];
  next: number | null;
  warehouse?: { id: number; name: string; kind: string };
}
export interface MvAccess {
  viewAll: boolean;
  canView: boolean;
  canReverse: boolean;
}
export interface MvFilters {
  warehouseId?: number;
  kind?: string;
  type?: string;
  from?: string;
  to?: string;
  before?: number | null;
}

/** معاملات الاستعلام (من غير الفاضي). */
export function buildQuery(f: MvFilters): Record<string, string> {
  const q: Record<string, string> = {};
  if (f.warehouseId) q.warehouse_id = String(f.warehouseId);
  if (f.kind) q.kind = f.kind;
  if (f.type === "in" || f.type === "out") q.type = f.type;
  if (f.from) q.from = f.from;
  if (f.to) q.to = f.to;
  if (f.before) q.before = String(f.before);
  return q;
}

export const reasonOk = (r: string): boolean => r.trim().length >= 3;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
export function totalsOf(rows: readonly MvRow[]) {
  let inQty = 0;
  let outQty = 0;
  for (const r of rows) (r.movementType === "in" ? (inQty += Number(r.qty) || 0) : (outQty += Number(r.qty) || 0));
  return { count: rows.length, inQty: r3(inQty), outQty: r3(outQty) };
}

export function filterRows(rows: readonly MvRow[], search: string): MvRow[] {
  const s = search.trim().toLowerCase();
  if (!s) return [...rows];
  return rows.filter((r) => `${r.itemName} ${r.notes ?? ""} ${r.warehouseName ?? ""}`.toLowerCase().includes(s));
}

/** دمج صفحة جديدة في اللي اتحمّل (من غير تكرار الرقم). */
export function mergePages(prev: readonly MvRow[], more: readonly MvRow[]): MvRow[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...more.filter((r) => !seen.has(r.id))];
}

/** زرار العكس بيظهر لصاحب صلاحية العكس على الحركة اللي السيرفر قال إنها تنفع. */
export const showReverse = (r: MvRow, canReverse: boolean): boolean => canReverse && r.reversible;
