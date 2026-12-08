/** @format */
// بيانات المنتج الوسيط الأساسية (W7-2): قواعد نقية للقراءة التجميعية. مفيش تكلفة هنا (التكلفة في W7-3).
// الكود المقترح بيتحسب من أكبر رقم موجود في سلسلة WIP-، فمفيش جدول عدّاد جديد ولا ثغرة لو اتحذف صنف.

export const WIP_CODE_PREFIX = "WIP-";
const WIP_CODE_RE = /^WIP-(\d+)$/i;

/** الكود التالي في سلسلة WIP-NNNN: أكبر رقم موجود + 1 (الأكواد خارج السلسلة بتتجاهل). */
export function nextWipCode(codes: ReadonlyArray<string | null | undefined>): string {
  let max = 0;
  for (const c of codes) {
    const m = WIP_CODE_RE.exec((c ?? "").trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${WIP_CODE_PREFIX}${String(max + 1).padStart(4, "0")}`;
}

export type WipItemRaw = {
  id: number; code: string; name: string; baseUnit: string; active: boolean; minStock: string | null;
  inventoryItemId: number | null; qty: string | null; recipes: number | string; usedIn: number | string;
};
export type WipItemRow = {
  id: number; code: string; name: string; baseUnit: string; active: boolean; minStock: string;
  inventoryItemId: number | null; qty: string; recipes: number; usedIn: number;
  /** مفيش وصفة فعّالة: الوسيط مايتصنّعش لحد ما حد يعمل له وصفة. */
  noRecipe: boolean;
  /** مش داخل في أي وصفة تامة فعّالة: غالبًا صنف مالوش لازمة. */
  unused: boolean;
  /** الرصيد أقل من الحد الأدنى (ومعرّف حد أدنى). */
  belowMin: boolean;
};

export function toWipRow(r: WipItemRaw): WipItemRow {
  const recipes = Number(r.recipes ?? 0);
  const usedIn = Number(r.usedIn ?? 0);
  const qty = r.qty ?? "0";
  const minStock = r.minStock ?? "0";
  return {
    id: r.id, code: r.code, name: r.name, baseUnit: r.baseUnit, active: r.active, minStock,
    inventoryItemId: r.inventoryItemId, qty, recipes, usedIn,
    noRecipe: r.active && recipes === 0,
    unused: r.active && usedIn === 0,
    belowMin: r.active && Number(minStock) > 0 && Number(qty) < Number(minStock),
  };
}
