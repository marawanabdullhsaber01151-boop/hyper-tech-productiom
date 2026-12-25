/** T2-S5: منطق صافي لسبب الهالك والباريتو (واجهة). */
export interface ScrapReason { id: number; code: string; label: string; active: boolean; sortOrder: number }
export interface ParetoRow { reasonCode: string; label: string; qty: string; count: number; pctX100: number; cumPctX100: number; vital: boolean }

/** نسبة بمئة → نص: 2550 → "25.5"، 2500 → "25". */
export function pct100(x: number): string {
  const whole = Math.trunc(x / 100);
  const frac = Math.abs(x % 100);
  return frac === 0 ? String(whole) : frac % 10 === 0 ? `${whole}.${frac / 10}` : `${whole}.${String(frac).padStart(2, "0")}`;
}
/** عرض عمود الباريتو (0–100) من نسبة بمئة. */
export const barWidth = (x100: number): number => Math.max(0, Math.min(100, Math.round(x100 / 100)));

/** خيارات الاختيار: المفعّلة بس بالترتيب (والمحدّد حاليًا لو موقوف يفضل ظاهر). */
export function reasonOptions(all: readonly ScrapReason[], selected = ""): { value: string; label: string }[] {
  return all.filter((r) => r.active || r.code === selected).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((r) => ({ value: r.code, label: r.label }));
}
export const SCRAP_CODE_RE = /^[a-z][a-z0-9_]{1,39}$/;
export type ReasonFormError = "code" | "label" | "duplicate" | null;
export function reasonFormError(f: { code: string; label: string }, existing: readonly ScrapReason[]): ReasonFormError {
  if (!SCRAP_CODE_RE.test(f.code.trim())) return "code";
  if (f.label.trim().length < 2) return "label";
  if (existing.some((r) => r.code === f.code.trim())) return "duplicate";
  return null;
}
