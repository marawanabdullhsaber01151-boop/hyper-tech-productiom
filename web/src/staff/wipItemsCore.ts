export interface WipItem {
  id: number; code: string; name: string; baseUnit: string; active: boolean; minStock: string;
  inventoryItemId: number | null; qty: string; recipes: number; usedIn: number;
  noRecipe: boolean; unused: boolean; belowMin: boolean;
}
export interface WipItemsData { items: WipItem[]; nextCode: string }

/** بحث بالكود أو الاسم (بدون حساسية لحالة الحروف). */
export function filterWipItems(rows: readonly WipItem[], search: string): WipItem[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((r) => r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
}

/** أعداد المؤشرات: الأصناف الموقوفة ما بتتحسبش في التحذيرات (السيرفر بيحدد العلامات). */
export function wipStats(rows: readonly WipItem[]): { total: number; noRecipe: number; belowMin: number; unused: number } {
  return {
    total: rows.filter((r) => r.active).length,
    noRecipe: rows.filter((r) => r.noRecipe).length,
    belowMin: rows.filter((r) => r.belowMin).length,
    unused: rows.filter((r) => r.unused).length,
  };
}
