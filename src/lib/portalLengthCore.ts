/** @format */
// ADR 0091: اختيار الطول في البوابة. المنطق صافي (من غير قاعدة بيانات) عشان يتختبر لوحده.
// القاعدة: الأطوال المتاحة بتتحدد من الموظف لكل موديل. لو فيه أطوال متاحة الطول إجباري ولازم يكون واحد منها
// (السيرفر هو الحَكَم مش الواجهة). لو مفيش أطوال متاحة والعميل بعت طول بيترفض (متعرضش على العميل حاجة مش موجودة).

export type LengthProblem = "LENGTH_REQUIRED" | "LENGTH_NOT_OFFERED" | "LENGTH_INVALID";

/** يحوّل نص طول لمللي-متر صحيح (3 خانات عشرية)، أو null لو مش رقم موجب صالح. */
export function lengthMilli(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!/^\d{1,4}(\.\d{1,3})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  const n = Number(i) * 1000 + Number(f.padEnd(3, "0"));
  return n > 0 ? n : null;
}

/** صيغة موحّدة للطول (3 خانات) عشان المقارنة والتخزين. */
export const lengthText = (milli: number): string => (milli / 1000).toFixed(3);

/** يفحص الطول المطلوب مقابل الأطوال المتاحة (كلها نصوص من الداتابيز). */
export function portalLengthError(offered: readonly string[], requested: unknown): { code: LengthProblem; message: string } | null {
  const offeredMilli = new Set(offered.map((o) => lengthMilli(o)).filter((n): n is number => n !== null));
  const wanted = requested === null || requested === undefined || requested === "" ? null : lengthMilli(requested);
  if (requested !== null && requested !== undefined && requested !== "" && wanted === null) {
    return { code: "LENGTH_INVALID", message: "الطول لازم يكون رقم موجب بالمتر" };
  }
  if (offeredMilli.size === 0) {
    return wanted === null ? null : { code: "LENGTH_NOT_OFFERED", message: "المنتج ده مفيش له أطوال للاختيار" };
  }
  if (wanted === null) return { code: "LENGTH_REQUIRED", message: "اختار طول المنتج" };
  return offeredMilli.has(wanted) ? null : { code: "LENGTH_NOT_OFFERED", message: "الطول ده مش متاح لهذا المنتج" };
}

/** يرتّب ويشيل التكرار ويرفض الصفر: للحفظ من شاشة الموظف. */
export function normalizeLengths(input: readonly string[]): { ok: true; lengths: string[] } | { ok: false; message: string } {
  const set = new Set<number>();
  for (const v of input) {
    const m = lengthMilli(v);
    if (m === null) return { ok: false, message: `الطول «${v}» غير صالح (رقم موجب بالمتر)` };
    set.add(m);
  }
  return { ok: true, lengths: [...set].sort((a, b) => a - b).map(lengthText) };
}
