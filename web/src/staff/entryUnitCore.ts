/**
 * U6 (ADR 0080): وحدة الإدخال/الصرف في حركات المخزون — معاينة بس.
 * الحساب الملزم بيتم في السيرفر (`convertEntry`)؛ هنا BigInt عشان المعاينة تطابقه (تقريب نص لأعلى مرة واحدة، 3 خانات).
 */
export interface EntryUnit {
  unit: string;
  /** كام وحدة مخزون في وحدة الإدخال الواحدة (نص بـ6 خانات). */
  stockPerUnit: string;
}

/** رد السيرفر → وحدات صالحة بس (أي شكل غريب = مفيش وحدات بديلة). */
export function parseEntryUnits(raw: unknown): EntryUnit[] {
  if (!Array.isArray(raw)) return [];
  const out: EntryUnit[] = [];
  for (const r of raw) {
    if (r && typeof r === "object" && typeof (r as EntryUnit).unit === "string" && typeof (r as EntryUnit).stockPerUnit === "string" && /^\d+(\.\d{1,6})?$/.test((r as EntryUnit).stockPerUnit)) {
      out.push({ unit: (r as EntryUnit).unit, stockPerUnit: (r as EntryUnit).stockPerUnit });
    }
  }
  return out.length > 1 ? out : [];
}

const micro = (s: string): bigint | null => {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s.trim());
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0") : null;
};

/** الكمية بوحدة المخزون (نص من غير أصفار زيادة) أو null لو الكمية مش رقم صالح (لحد 3 خانات). */
export function previewStockQty(qty: string, stockPerUnit: string): string | null {
  if (!/^\d+(?:\.\d{1,3})?$/.test(qty.trim())) return null;
  const q = micro(qty);
  const p = micro(stockPerUnit);
  if (q === null || p === null) return null;
  // q (1e6) × p (1e6) = 1e12 → مللي (1e3): نقسم على 1e9 بتقريب نص لأعلى
  const milli = (q * p + 500_000_000n) / 1_000_000_000n;
  const whole = milli / 1000n;
  const frac = String(milli % 1000n).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/** هل الوحدة المختارة غير وحدة المخزون (الأولى في القايمة)؟ */
export const isAltUnit = (units: readonly EntryUnit[], chosen: string): boolean => units.length > 1 && chosen !== "" && chosen !== units[0]!.unit;
