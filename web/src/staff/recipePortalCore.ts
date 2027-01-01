/** ADR 0091: أطوال الموديل المتاحة للعميل: تنظيف المدخلات في الواجهة (السيرفر هو الحَكَم). */
export const LENGTH_RE = /^\d{1,4}(\.\d{1,3})?$/;

/** يحوّل نص حر («1.5، 3 ,5») لقايمة أطوال مرتبة من غير تكرار؛ بيرجّع الغلط لو فيه قيمة مش صالحة. */
export function parseLengths(text: string): { ok: true; lengths: string[] } | { ok: false; bad: string } {
  const parts = text.split(/[\s,;\u060c]+/).map((x) => x.trim()).filter(Boolean);
  const seen = new Map<number, string>();
  for (const p of parts) {
    const n = Number(p);
    if (!LENGTH_RE.test(p) || !(n > 0)) return { ok: false, bad: p };
    seen.set(Math.round(n * 1000), String(n));
  }
  return { ok: true, lengths: [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v) };
}

/** عرض الأطوال المحفوظة (3 خانات من السيرفر) بشكل مختصر في الحقل. */
export const lengthsToText = (l: readonly string[]): string => l.map((x) => String(Number(x))).join(`${String.fromCharCode(0x60c)} `);
