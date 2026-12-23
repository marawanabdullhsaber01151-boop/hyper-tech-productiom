/**
 * ADR 0079 — الكمية الفعلية بوحدة المخزون عند فحص استلام صنف بوحدة شراء بديلة (بكرة/شيكارة وزنها أو طولها بيختلف).
 * بدل المعامل الاسمي (بكرة = 500 متر) الفاحص بيدخل اللي اتقاس فعلًا (مثلًا 487.5 متر)، والمخزن والتكلفة بيمشوا عليه.
 * رياضيات صحيحة بـBigInt (milli = 1/1000 وحدة)، من غير عائمة.
 */
const QTY = /^\d+(\.\d{1,3})?$/;
const PRICE = /^(\d+)(?:\.(\d{1,2}))?$/;

const milli = (v: string): bigint | null => {
  const m = QTY.exec(v.trim());
  if (!m) return null;
  const [i, f = ""] = v.trim().split(".");
  return BigInt(i!) * 1000n + BigInt(f.padEnd(3, "0") || "0");
};

export type ActualAssessment =
  | { ok: false; code: "ACTUAL_INVALID" | "ACTUAL_NOT_POSITIVE" | "ACTUAL_TOO_LARGE" }
  | { ok: true; deviationPctX100: number; beyondTolerance: boolean };

/** أقصى كمية معقولة: 10 أضعاف الاسمي (غلطة كتابة زي 4875 بدل 487.5 بتتمسك). */
const MAX_FACTOR = 10n;

/**
 * يقيّم الكمية الفعلية مقابل الاسمية. deviationPctX100 = الانحراف × 100 (مثلًا 250 = 2.50%).
 * beyondTolerance لما |الانحراف| أكبر من السماح (نسبة صحيحة 0..100) → لازم سبب.
 */
export function assessActualStockQty(nominal: string, actual: string, tolerancePct: number): ActualAssessment {
  const n = milli(nominal);
  const a = milli(actual);
  if (n === null || a === null) return { ok: false, code: "ACTUAL_INVALID" };
  if (a <= 0n || n <= 0n) return { ok: false, code: "ACTUAL_NOT_POSITIVE" };
  if (a > n * MAX_FACTOR) return { ok: false, code: "ACTUAL_TOO_LARGE" };
  const diff = a > n ? a - n : n - a;
  const pctX100 = Number((diff * 10000n) / n);
  // المقارنة بالسماح بالضبط (من غير تقريب): |فرق| × 100 > سماح% × الاسمي
  const beyond = diff * 100n > BigInt(Math.max(0, Math.floor(tolerancePct))) * n;
  return { ok: true, deviationPctX100: a >= n ? pctX100 : -pctX100, beyondTolerance: beyond };
}

/**
 * سعر وحدة المخزون (4 خانات) بحيث إجمالي القيمة يفضل زي ما هو: (مقبول × سعر وحدة الشراء) ÷ الكمية الفعلية.
 * تقريب نص لأعلى مرة واحدة. null لو مدخل غلط.
 */
export function valuePerActualStockUnit(acceptedBuyQty: string, buyPrice: string, actualStockQty: string): string | null {
  const q = milli(acceptedBuyQty);
  const act = milli(actualStockQty);
  const pm = PRICE.exec(buyPrice.trim());
  if (q === null || act === null || act <= 0n || !pm) return null;
  const cents = BigInt(pm[1]!) * 100n + BigInt((pm[2] ?? "").padEnd(2, "0") || "0");
  // قيمة الجنيه = (q/1000) × (cents/100) ؛ ÷ (act/1000) ؛ × 10000 للـ4 خانات = q × cents × 100 / act
  const out = (q * cents * 100n * 2n + act) / (act * 2n);
  return `${out / 10000n}.${String(out % 10000n).padStart(4, "0")}`;
}
