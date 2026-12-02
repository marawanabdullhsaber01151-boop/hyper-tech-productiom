/** @format */
// حركات المخزون (W2): دوال نقية. العكس بدل الحذف، وحدود الترقيم، وأي الحركات ينفع تتعكس.

export const REVERSAL_REF = "reversal";
/** الحركات اليدوية بس (تسوية/جرد يدوي) هي اللي بتتعكس بحركة؛ أي نوع تاني تابع لمستند ويتعكس من مستنده. */
export const MANUAL_REVERSIBLE_REFS: readonly string[] = ["adjustment"];

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 200;

export function clampLimit(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(Math.floor(n), MAX_LIMIT);
}

/** مؤشر الصفحة: رقم آخر حركة وصلت (الأقدم منها بس). */
export function parseBefore(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const reasonOk = (r: unknown): r is string => typeof r === "string" && r.trim().length >= 3;

export interface ReversalSubject {
  movementType: string;
  referenceType: string | null;
  warehouseId: number | null;
}

/** null = ينفع. غير كده: الرسالة اللي بتتعرض للمستخدم. */
export function reversalProblem(m: ReversalSubject, alreadyReversedBy: number | null): string | null {
  if (m.referenceType === REVERSAL_REF) return "دي حركة عكسية أصلًا؛ مينفعش تتعكس تاني";
  if (alreadyReversedBy) return "الحركة دي اتعكست قبل كده";
  if (!m.referenceType || !MANUAL_REVERSIBLE_REFS.includes(m.referenceType)) return "الحركة دي تابعة لمستند (استلام/تحويل/جرد/مرتجع/إنتاج/بيع)؛ اعكس المستند الأصلي مش الحركة";
  if (!m.warehouseId) return "حركة قديمة من غير مخزن؛ كلّم الإدارة";
  return null;
}

export const oppositeType = (t: string): "in" | "out" => (t === "in" ? "out" : "in");

/** هل الحركة ينفع تتعكس (لزرار الواجهة)؟ */
export const reversible = (m: ReversalSubject, reversedBy: number | null): boolean => reversalProblem(m, reversedBy) === null;

/** تصنيف الصنف ← نوع المخزن (للتحقق إن المخزن مطلوب لما يبقى فيه أكتر من مخزن). */
export const KIND_OF_CATEGORY: Record<string, "raw" | "wip" | "finished"> = { raw_material: "raw", wip: "wip", finished_good: "finished" };
export const kindOfCategory = (c: string): "raw" | "wip" | "finished" => KIND_OF_CATEGORY[c] ?? "raw";

/** المخزن إجباري في الحركة اليدوية لما يبقى فيه أكتر من مخزن نشط من نوع الصنف. */
export const warehouseRequired = (activeCountOfKind: number, chosen: number | null | undefined): boolean => activeCountOfKind > 1 && !chosen;
