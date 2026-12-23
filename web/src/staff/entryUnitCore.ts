/**
 * U6 (ADR 0080): وحدة الإدخال/الصرف في حركات المخزون — معاينة بس.
 * الحساب الملزم بيتم في السيرفر (`convertEntry`)؛ هنا BigInt عشان المعاينة تطابقه (تقريب نص لأعلى مرة واحدة، 3 خانات).
 */
export interface EntryUnit {
  unit: string;
  /** كام وحدة مخزون في وحدة الإدخال الواحدة (نص بـ6 خانات). */
  stockPerUnit: string;
}

/** رد السيرفر → وحدات صالحة بس (أي شكل غريب = مفيش وحدات بديلة). بيقبل المصفوفة أو {units}. */
export function parseEntryUnits(raw: unknown): EntryUnit[] {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) raw = (raw as { units?: unknown }).units;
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

/** سعر وحدة المخزون (من رد السيرفر) — null لو مش متاح للدور ده أو مش مسجّل. */
export function parseEntryCost(raw: unknown): string | null {
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { cost?: unknown }).cost : null;
  return typeof c === "string" && /^\d+(\.\d{1,4})?$/.test(c) && Number(c) > 0 ? c : null;
}

/* ---------------- الأسعار (U7، ADR 0081) — معاينة بس، السيرفر هو الملزم ---------------- */

const fixed = (v: string, dp: number): bigint | null => {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m || (m[2] ?? "").length > dp) return null;
  return BigInt(m[1]!) * 10n ** BigInt(dp) + BigInt((m[2] ?? "").padEnd(dp, "0") || "0");
};
const show = (n: bigint, dp: number): string => {
  const base = 10n ** BigInt(dp);
  const whole = n / base;
  const frac = String(n % base).padStart(dp, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
};
const div = (a: bigint, b: bigint): bigint => (a * 2n + b) / (b * 2n);

/** سعر وحدة الإدخال ← سعر وحدة المخزون (4 خانات): السعر ÷ (كم وحدة مخزون في وحدة الإدخال). */
export function stockPriceOf(entryPrice: string, stockPerUnit: string): string | null {
  const p = fixed(entryPrice, 4), r = fixed(stockPerUnit, 6);
  if (p === null || r === null || r === 0n) return null;
  return show(div(p * 1_000_000n, r), 4);
}

/** سعر وحدة المخزون ← سعر أي وحدة تانية (4 خانات): السعر × كم وحدة مخزون في الوحدة دي. */
export function priceInUnit(stockPrice: string, stockPerUnit: string): string | null {
  const p = fixed(stockPrice, 4), r = fixed(stockPerUnit, 6);
  if (p === null || r === null) return null;
  return show(div(p * r, 1_000_000n), 4);
}

/** الإجمالي ÷ الكمية = سعر الوحدة (4 خانات). */
export function priceFromTotal(total: string, qty: string): string | null {
  const t = fixed(total, 2), q = fixed(qty, 3);
  if (t === null || q === null || q === 0n) return null;
  // t (1e2) → 1e4: ×100 ؛ q (1e3): السعر = t×100×1000 / q
  return show(div(t * 100_000n, q), 4);
}

/** الكمية × سعر الوحدة = الإجمالي (جنيه بخانتين). */
export function totalFromPrice(price: string, qty: string): string | null {
  const p = fixed(price, 4), q = fixed(qty, 3);
  if (p === null || q === null) return null;
  // p (1e4) × q (1e3) = 1e7 → خانتين (1e2): ÷ 1e5
  return show(div(p * q, 100_000n), 2);
}

/** كمية بوحدة المخزون ← كمية بوحدة إدخال (3 خانات). */
export function qtyInUnit(stockQty: string, stockPerUnit: string): string | null {
  const q = fixed(stockQty, 3), r = fixed(stockPerUnit, 6);
  if (q === null || r === null || r === 0n) return null;
  return show(div(q * 1_000_000n, r), 3);
}

export interface PriceInput { src: "price" | "total"; price: string; total: string }
export const EMPTY_PRICE: PriceInput = { src: "price", price: "", total: "" };

/** سعر وحدة الإدخال الفعلي (4 خانات): اللي اتكتب، أو المحسوب من الإجمالي ÷ الكمية. null لو مش جاهز أو صفر. */
export function effectivePrice(p: PriceInput, qty: string): string | null {
  const v = p.src === "total" ? priceFromTotal(p.total, qty) : fixed(p.price, 4) === null ? null : p.price.trim();
  return v !== null && v !== "" && Number(v) > 0 ? v : null;
}
