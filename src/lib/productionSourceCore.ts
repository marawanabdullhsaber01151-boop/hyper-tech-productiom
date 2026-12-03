/** @format */
// W3/W4: اختيار مخزن المصدر لخامات الإنتاج (خامة من مخزن الخامات، ومنتج وسيط من تحت التشغيل). دوال نقية من غير قاعدة بيانات.
// القاعدة: كل خامة تطلع من مخزن واحد يغطي كميتها (علشان التحويل والحجز والحركة يبقوا مرتبطين بمخزن معروف).
import { inScope } from "./warehouseAccess";
import { DEFAULT_KIND_OF, isCategory, toMilli, type WarehouseKind } from "./warehouseCore";

/** نوع مخزن المصدر الطبيعي للصنف حسب فئته: خامة ← خامات، وسيط ← تحت التشغيل، تام ← تام (قرار Q1=أ). */
export const sourceKindOf = (category: string): WarehouseKind => (isCategory(category) ? DEFAULT_KIND_OF[category] : "raw");

export interface SourceCandidate {
  warehouseId: number;
  name: string;
  isDefault: boolean;
  /** الرصيد الفعلي (qty) بعد خصم الحجر الصحي. */
  qty: string;
}

export type SourceProblem = "noWarehouse" | "notAllowed" | "notEnough" | "noSingleCover";

export type SourcePick = { ok: true; warehouseId: number } | { ok: false; code: SourceProblem };

/** المرشحين اللي في نطاق المستخدم. أمين من غير تعيين بيرجع قايمة فاضية. */
export const visibleCandidates = (list: readonly SourceCandidate[], scope: "all" | number[]): SourceCandidate[] =>
  list.filter((c) => inScope(scope, c.warehouseId));

/** أول مخزن يغطي الكمية: الافتراضي، وبعده الأقل رقمًا. */
export function suggestSource(qty: string, list: readonly SourceCandidate[]): number | null {
  const need = toMilli(Number(qty));
  const ok = list.filter((c) => toMilli(Number(c.qty)) >= need);
  if (!ok.length) return null;
  ok.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.warehouseId - b.warehouseId);
  return ok[0].warehouseId;
}

/** يتحقق من اختيار صريح أو يقترح تلقائيًا لو مفيش اختيار. */
export function pickSource(input: { qty: string; candidates: readonly SourceCandidate[]; scope: "all" | number[]; chosen?: number | null }): SourcePick {
  const visible = visibleCandidates(input.candidates, input.scope);
  if (!visible.length) return { ok: false, code: input.candidates.length ? "notAllowed" : "noWarehouse" };
  if (input.chosen != null) {
    const c = visible.find((v) => v.warehouseId === input.chosen);
    if (!c) return { ok: false, code: "notAllowed" };
    return toMilli(Number(c.qty)) >= toMilli(Number(input.qty)) ? { ok: true, warehouseId: c.warehouseId } : { ok: false, code: "notEnough" };
  }
  const s = suggestSource(input.qty, visible);
  return s === null ? { ok: false, code: "noSingleCover" } : { ok: true, warehouseId: s };
}

export const SOURCE_MESSAGES: Record<SourceProblem, string> = {
  noWarehouse: "مفيش مخزن مصدر نشط فيه رصيد للصنف ده",
  notAllowed: "المخزن المختار خارج المخازن المسموحة لك",
  notEnough: "رصيد المخزن المختار لا يغطي الكمية",
  noSingleCover: "مفيش مخزن واحد يغطي الكمية؛ حوّل بين المخازن أولًا أو قلّل الكمية",
};

/** تحويل خامات تشغيل مستني الاستلام أكتر من كده بيظهر في صحة النظام. */
export const OPS_TRANSFER_STALE_DAYS = 2;
