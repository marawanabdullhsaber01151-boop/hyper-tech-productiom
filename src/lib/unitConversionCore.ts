/**
 * T1-U / U2 (ADR 0074) — نواة تحويل الوحدات: دوال صرف بدون قاعدة بيانات.
 * - العامل بيتخزن نص بحد أقصى 8 خانات عشرية، والحساب بـBigInt (مقياس 1e8) فمفيش أخطاء فاصلة عائمة.
 * - الكمية بالـmilli (3 خانات) زي باقي النظام؛ التقريب نص لأعلى (half-up) مرة واحدة في الآخر.
 * - أسماء الوحدات بتتنضّف (مسافات/تطويل/تشكيل) وبتتقارن بمفتاح موحّد (ا/أ/إ/آ، ى/ي، حروف صغيرة).
 */

export const FACTOR_SCALE = 100_000_000n;
const FACTOR_RE = /^\d{1,12}(\.\d{1,8})?$/;

/** تنضيف الاسم للعرض والتخزين: NFC + شيل التطويل والتشكيل + مسافة واحدة + trim. */
export function normalizeUnitName(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[\u0640\u064B-\u065F\u0670]/g, "")
    .replace(/[\u200E\u200F\u202A-\u202E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** مفتاح المقارنة: «متر » و«متر» و«أمبير/امبير» و«ساعه/ساعة» بالظبط نفس الوحدة. */
export function unitKey(raw: string): string {
  return normalizeUnitName(raw)
    .toLowerCase()
    .replace(/[\u0623\u0625\u0622]/g, "\u0627")
    .replace(/\u0649/g, "\u064A")
    .replace(/\u0629/g, "\u0647");
}

/** العامل كنص ← عدد صحيح مقيّس بـ1e8، أو null لو مش صالح أو ≤ 0. */
export function parseFactor(raw: string | number): bigint | null {
  const s = typeof raw === "number" ? String(raw) : raw.trim();
  if (!FACTOR_RE.test(s)) return null;
  const [i, f = ""] = s.split(".");
  const scaled = BigInt(i) * FACTOR_SCALE + BigInt((f + "00000000").slice(0, 8));
  return scaled > 0n ? scaled : null;
}

const MILLI_RE = /^\d{1,12}(\.\d{1,3})?$/;
/** الكمية كنص ← milli صحيح (3 خانات)، أو null. */
export function parseMilli(raw: string | number): bigint | null {
  const s = typeof raw === "number" ? String(raw) : raw.trim();
  if (!MILLI_RE.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * 1000n + BigInt((f + "000").slice(0, 3));
}

export function formatMilli(m: bigint): string {
  const neg = m < 0n;
  const a = neg ? -m : m;
  const s = `${a / 1000n}.${String(a % 1000n).padStart(3, "0")}`;
  return neg ? `-${s}` : s;
}

/** qty بوحدة «من» × العامل = qty بوحدة «إلى». يرجّع نص بـ3 خانات، أو null لو مدخل غلط. */
export function convertQty(qty: string | number, factor: string | number): string | null {
  const q = parseMilli(qty);
  const f = parseFactor(factor);
  if (q === null || f === null) return null;
  return formatMilli((q * f + FACTOR_SCALE / 2n) / FACTOR_SCALE);
}

/** العكس: qty بوحدة «إلى» ÷ العامل = qty بوحدة «من». */
export function convertQtyInverse(qty: string | number, factor: string | number): string | null {
  const q = parseMilli(qty);
  const f = parseFactor(factor);
  if (q === null || f === null) return null;
  return formatMilli((q * FACTOR_SCALE + f / 2n) / f);
}

/* ───────────── التحقق قبل الحفظ ───────────── */

export interface ConversionDraft { fromUnit: string; toUnit: string; factor: string }
export interface ExistingConversion extends ConversionDraft { id: number; active: boolean }

export type ConversionIssueCode =
  | "FROM_EMPTY" | "TO_EMPTY" | "SAME_UNIT" | "FACTOR_INVALID"
  | "DUPLICATE_PAIR" | "DUPLICATE_INACTIVE" | "REVERSE_EXISTS"
  | "FACTOR_ONE" | "FACTOR_HUGE" | "FACTOR_TINY" | "TO_NOT_BASE" | "FROM_IS_BASE";

export interface ConversionIssue { code: ConversionIssueCode; severity: "error" | "warn" }

const ERRORS: ReadonlySet<ConversionIssueCode> = new Set(["FROM_EMPTY", "TO_EMPTY", "SAME_UNIT", "FACTOR_INVALID", "DUPLICATE_PAIR", "DUPLICATE_INACTIVE", "REVERSE_EXISTS"]);
const issue = (code: ConversionIssueCode): ConversionIssue => ({ code, severity: ERRORS.has(code) ? "error" : "warn" });

const HUGE = 1_000_000n * FACTOR_SCALE;
const TINY = FACTOR_SCALE / 1_000_000n; // 0.000001

/**
 * @param existing تحويلات نفس الصنف (من غير اللي بيتعدّل)، @param baseUnit الوحدة الأساسية للصنف.
 * الأخطاء بتمنع الحفظ؛ التحذيرات بتتعرض وتتأكد (عامل غريب، وحدة هدف مش الأساسية...).
 */
export function validateConversion(draft: ConversionDraft, existing: readonly ExistingConversion[], baseUnit: string, editingId: number | null = null): ConversionIssue[] {
  const out: ConversionIssue[] = [];
  const from = normalizeUnitName(draft.fromUnit);
  const to = normalizeUnitName(draft.toUnit);
  if (!from) out.push(issue("FROM_EMPTY"));
  if (!to) out.push(issue("TO_EMPTY"));
  if (from && to && unitKey(from) === unitKey(to)) out.push(issue("SAME_UNIT"));
  const f = parseFactor(draft.factor);
  if (f === null) out.push(issue("FACTOR_INVALID"));
  if (from && to) {
    for (const e of existing) {
      if (e.id === editingId) continue;
      const sameDir = unitKey(e.fromUnit) === unitKey(from) && unitKey(e.toUnit) === unitKey(to);
      const reverse = unitKey(e.fromUnit) === unitKey(to) && unitKey(e.toUnit) === unitKey(from);
      if (sameDir) out.push(issue(e.active ? "DUPLICATE_PAIR" : "DUPLICATE_INACTIVE"));
      else if (reverse && e.active) out.push(issue("REVERSE_EXISTS"));
    }
  }
  if (f !== null) {
    if (f === FACTOR_SCALE) out.push(issue("FACTOR_ONE"));
    if (f >= HUGE) out.push(issue("FACTOR_HUGE"));
    if (f <= TINY) out.push(issue("FACTOR_TINY"));
  }
  const base = unitKey(baseUnit);
  if (to && base && unitKey(to) !== base) out.push(issue("TO_NOT_BASE"));
  if (from && base && unitKey(from) === base) out.push(issue("FROM_IS_BASE"));
  return dedupe(out);
}

function dedupe(list: ConversionIssue[]): ConversionIssue[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.code) ? false : (seen.add(x.code), true)));
}

export const blockingIssues = (list: readonly ConversionIssue[]): ConversionIssue[] => list.filter((x) => x.severity === "error");
export const warningIssues = (list: readonly ConversionIssue[]): ConversionIssue[] => list.filter((x) => x.severity === "warn");

/** استخدام التحويل (بيتحسب في السيرفر): سطور وصفات بالوحدة دي + وصفات منشورة بتعتمد عليه للكرتونة. */
export interface ConversionUsage { recipeLines: number; portalRecipes: number }
/** المسح النهائي مسموح بس لو مفيش سطور وصفات بتستخدمه. غير كده: إيقاف. */
export const canHardDelete = (u: ConversionUsage): boolean => u.recipeLines === 0;
/** تعديل العامل/الوحدات على تحويل مستخدم لازم سبب في سجل التدقيق. */
export const needsChangeReason = (u: ConversionUsage): boolean => u.recipeLines > 0 || u.portalRecipes > 0;
