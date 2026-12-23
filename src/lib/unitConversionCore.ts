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

/* ───────────── U3 (ADR 0075): وحدة سطر الوصفة ← وحدة المخزون ───────────── */

export interface UnitLink { fromUnit: string; toUnit: string; factor: string }

/** نسبة بين وحدتين كنسبة صحيحة: 1 «من» = n/d «إلى». ما بنستخدمش عائمة ولا بنقرّب في النص. */
export interface UnitRatio { n: bigint; d: bigint }

export type UnitResolution =
  | { kind: "same" }
  | { kind: "ratio"; ratio: UnitRatio; hops: number }
  | { kind: "none" };

const MAX_HOPS = 3;

/**
 * يلاقي نسبة التحويل من وحدة السطر لوحدة المخزون عبر تحويلات الصنف (مباشر، أو معكوس، أو عبر وحدة وسيطة، لحد 3 خطوات).
 * بحث بالعرض (BFS) فالأقصر يكسب؛ لو في طريقين مختلفين بنفس الطول بياخد الأول بترتيب التحويلات (والفحص بيمنع التناقض).
 */
export function resolveUnitRatio(fromUnit: string, toUnit: string, links: readonly UnitLink[]): UnitResolution {
  const from = unitKey(fromUnit), to = unitKey(toUnit);
  if (from === "" || to === "" || from === to) return { kind: "same" };
  const edges = new Map<string, Array<{ to: string; r: UnitRatio }>>();
  const add = (a: string, b: string, r: UnitRatio) => { const l = edges.get(a) ?? []; l.push({ to: b, r }); edges.set(a, l); };
  for (const l of links) {
    const f = parseFactor(l.factor);
    if (f === null) continue;
    const a = unitKey(l.fromUnit), b = unitKey(l.toUnit);
    if (a === b) continue;
    add(a, b, { n: f, d: FACTOR_SCALE });
    add(b, a, { n: FACTOR_SCALE, d: f });
  }
  const seen = new Set<string>([from]);
  let frontier: Array<{ at: string; r: UnitRatio }> = [{ at: from, r: { n: 1n, d: 1n } }];
  for (let hops = 1; hops <= MAX_HOPS; hops++) {
    const next: Array<{ at: string; r: UnitRatio }> = [];
    for (const cur of frontier) {
      for (const e of edges.get(cur.at) ?? []) {
        if (seen.has(e.to)) continue;
        const r = { n: cur.r.n * e.r.n, d: cur.r.d * e.r.d };
        if (e.to === to) return { kind: "ratio", ratio: r, hops };
        seen.add(e.to);
        next.push({ at: e.to, r });
      }
    }
    frontier = next;
  }
  return { kind: "none" };
}

/** كمية بوحدة السطر ← كمية بوحدة المخزون (نص بـ3 خانات)، تقريب نص لأعلى مرة واحدة. null لو مفيش تحويل أو مدخل غلط. */
export function applyUnitResolution(qty: string | number, res: UnitResolution, digits: 3 | 6 = 3): string | null {
  const q = parseMilli(typeof qty === "number" ? qty.toFixed(3) : qty);
  if (q === null) return null;
  if (res.kind === "none") return null;
  const mult = digits === 6 ? 1000n : 1n;
  const out = res.kind === "same" ? q * mult : (q * mult * res.ratio.n * 2n + res.ratio.d) / (res.ratio.d * 2n);
  if (digits === 3) return formatMilli(out);
  const a = out < 0n ? -out : out;
  return `${out < 0n ? "-" : ""}${a / 1_000_000n}.${String(a % 1_000_000n).padStart(6, "0")}`;
}

/** كل الوحدات اللي ينفع نختارها لصنف: وحدة المخزون + كل وحدة ليها طريق تحويل ليها. */
export function selectableUnits(stockUnit: string, links: readonly UnitLink[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (u: string) => { const k = unitKey(u); if (k && !seen.has(k)) { seen.add(k); out.push(normalizeUnitName(u)); } };
  push(stockUnit);
  for (const l of links) for (const u of [l.fromUnit, l.toUnit]) if (!seen.has(unitKey(u)) && resolveUnitRatio(u, stockUnit, links).kind !== "none") push(u);
  return out;
}

/**
 * سعر وحدة السطر (جنيه بخانتين) ← سعر وحدة المخزون (4 خانات، زي avg_cost). سعر وحدة مخزون = سعر وحدة السطر ÷ (كم وحدة مخزون في وحدة السطر).
 * تقريب نص لأعلى مرة واحدة. null لو مفيش تحويل أو سعر غلط.
 */
export function convertUnitPrice(pricePerLineUnit: string, res: UnitResolution): string | null {
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(pricePerLineUnit.trim());
  if (!m || res.kind === "none") return null;
  // السعر بعشرة آلاف من الجنيه (4 خانات) عشان سعر البكرة المحسوب من إجمالي (مثلًا 333.3333) ما يتقرّبش قبل التحويل
  const p4 = BigInt(m[1]!) * 10000n + BigInt((m[2] ?? "").padEnd(4, "0") || "0");
  const n = res.kind === "same" ? 1n : res.ratio.n;
  const d = res.kind === "same" ? 1n : res.ratio.d;
  // سعر وحدة مخزون = سعر وحدة السطر ÷ (كم وحدة مخزون في وحدة السطر): p4 × d / n بتقريب نص لأعلى مرة واحدة
  const out = (p4 * d * 2n + n) / (n * 2n);
  return `${out / 10000n}.${String(out % 10000n).padStart(4, "0")}`;
}

/** سعر بـ4 خانات ← خانتين (تقريب نص لأعلى)، للعمود المرجعي unit_price. null لو الشكل غلط. */
export function roundPrice2(price4: string): string | null {
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(price4.trim());
  if (!m) return null;
  const p4 = BigInt(m[1]!) * 10000n + BigInt((m[2] ?? "").padEnd(4, "0") || "0");
  const c = (p4 + 50n) / 100n;
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
}

/** كم وحدة مخزون×سعر: إجمالي قيمة كمية (3 خانات) بسعر وحدة المخزون (4 خانات) = جنيه بخانتين (تقريب نص لأعلى). */
export function valueOfStock(stockQty: string, stockPrice4: string): string | null {
  const q = parseMilli(stockQty);
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(stockPrice4.trim());
  if (q === null || !m || q < 0n) return null;
  const p4 = BigInt(m[1]!) * 10000n + BigInt((m[2] ?? "").padEnd(4, "0") || "0");
  // q (1e3) × p4 (1e4) = 1e7 → جنيه بخانتين (1e2): نقسم على 1e5
  const c = (q * p4 + 50_000n) / 100_000n;
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
}
