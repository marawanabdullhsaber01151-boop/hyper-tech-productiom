/** @format */
// الجرد والتسويات (م-د): قواعد نقية (من غير قاعدة بيانات) — تصنيف ABC، العدّ، قيمة الفرق، مستوى الاعتماد، وصلاحيات الاعتماد.
import { fromMilli, toMilli } from "./warehouseCore";

export type CountStatus = "open" | "submitted" | "approved" | "rejected" | "cancelled";
export const COUNT_STATUSES: readonly CountStatus[] = ["open", "submitted", "approved", "rejected", "cancelled"];
export type AbcClass = "A" | "B" | "C";
export const ABC_CLASSES: readonly AbcClass[] = ["A", "B", "C"];

/** اللي يبدأ جرد ويعدّ ويسلّم: الإدارة ومدير المخازن وأمين المخزن (في نطاق مخازنه). */
export const COUNT_ACT_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;
/** الإدارة العليا: تعتمد أي فرق، ومعفية من منع «اللي عدّ هو اللي يعتمد». */
export const COUNT_TOP_ROLES = ["chairman", "executive_manager"] as const;
/** مدير المخازن: يعتمد الفرق اللي قيمتها تحت الحد. */
export const COUNT_MANAGER_ROLES = ["warehouse_manager"] as const;
/** اللي يشوف قيم الفروق وتكلفة الوحدة (أمين المخزن بيشوف الكميات بس). */
export const COUNT_VALUE_ROLES = ["chairman", "executive_manager", "warehouse_manager"] as const;
export const COUNT_CANCEL_ANY_ROLES = ["chairman", "executive_manager", "warehouse_manager"] as const;

export const DEFAULT_ADJUST_THRESHOLD = 5000;
/** نافذة حساب الاستهلاك لتصنيف ABC (بالأيام). */
export const ABC_WINDOW_DAYS = 90;
/** نسبة القيمة التراكمية: A لحد 80%، B لحد 95%، والباقي C. */
export const ABC_A_SHARE = 0.8;
export const ABC_B_SHARE = 0.95;
/** جرد مفتوح أو مستني اعتماد أكتر من كده (بالأيام) بيظهر في «صحة النظام». */
export const COUNT_STALE_DAYS = 7;
export const MAX_COUNT_LINES = 500;

export const countNumber = (id: number): string => `CNT-${String(id).padStart(5, "0")}`;
export const isOpenCount = (s: string): boolean => s === "open" || s === "submitted";

export interface AbcInput { itemId: number; value: number }
/**
 * تصنيف ABC بقيمة الاستهلاك (كمية × تكلفة) آخر 90 يوم: الأعلى قيمة هو A لحد ما التراكمي يوصل 80%، بعده B لحد 95%، والباقي C.
 * الصنف اللي ماتحركش (قيمة صفر) = C. الترتيب عند التعادل بالرقم (ثابت). مفيش استهلاك خالص = الكل C.
 */
export function abcClassify(items: readonly AbcInput[]): Map<number, AbcClass> {
  const out = new Map<number, AbcClass>();
  const sorted = [...items].map((i) => ({ itemId: i.itemId, value: Number.isFinite(i.value) && i.value > 0 ? i.value : 0 })).sort((a, b) => b.value - a.value || a.itemId - b.itemId);
  const total = sorted.reduce((s, i) => s + i.value, 0);
  let before = 0;
  for (const i of sorted) {
    if (total <= 0 || i.value <= 0) { out.set(i.itemId, "C"); continue; }
    // الصنف اللي بيعدّي الحد نفسه بيدخل الفئة (أول صنف دايمًا A): بنقيس التراكمي قبله.
    const share = before / total;
    out.set(i.itemId, share < ABC_A_SHARE ? "A" : share < ABC_B_SHARE ? "B" : "C");
    before += i.value;
  }
  return out;
}

export interface CountedInput { lineId?: unknown; countedQty?: unknown; diffReason?: unknown }
export interface CountLineState { id: number; itemId: number; systemQty: number; unitCost: number } // الكمية بالألف (milli)، التكلفة بالجنيه
export interface CountItem { lineId: number; itemId: number; system: number; counted: number; delta: number; unitCost: number; value: number; reason: string | null }

/**
 * خطة التسليم: كل سطر لازم يتعدّ (صفر مقبول لو الصنف مش موجود فعلًا)، 3 أرقام عشرية بالكتير، وأي فرق (زيادة أو نقص) محتاج سبب 3 حروف.
 * delta = المعدود − رصيد النظام وقت الجرد. التسوية بتتطبق «فرق» مش «رصيد مطلق»، فأي حركة حصلت بعد بدء الجرد ماتضيعش.
 */
export function planCount(lines: readonly CountLineState[], raw: unknown): { ok: true; items: CountItem[]; totalValue: number; unknownCost: boolean } | { ok: false; message: string } {
  const list = Array.isArray(raw) ? (raw as CountedInput[]) : [];
  const byId = new Map<number, CountedInput>();
  for (const r of list) {
    const id = Number(r?.lineId);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "في سطر من غير رقم صحيح" };
    if (byId.has(id)) return { ok: false, message: "سطر متكرر في الجرد" };
    byId.set(id, r);
  }
  if (byId.size !== lines.length || lines.some((l) => !byId.has(l.id))) return { ok: false, message: "لازم تعدّ كل أصناف الجرد قبل التسليم" };
  const items: CountItem[] = [];
  let totalValue = 0;
  let unknownCost = false;
  for (const l of lines) {
    const r = byId.get(l.id)!;
    const q = typeof r.countedQty === "string" ? (r.countedQty.trim() === "" ? NaN : Number(r.countedQty.trim())) : Number(r.countedQty);
    if (r.countedQty === null || r.countedQty === undefined || !Number.isFinite(q) || q < 0) return { ok: false, message: "اكتب الكمية المعدودة لكل صنف (صفر أو أكتر)" };
    if (q > 1_000_000_000) return { ok: false, message: "الكمية كبيرة جدًا" };
    if (Math.abs(q * 1000 - Math.round(q * 1000)) > 1e-6) return { ok: false, message: "الكمية فيها أكتر من 3 أرقام بعد العلامة" };
    const counted = toMilli(q);
    const delta = counted - l.systemQty;
    const reasonRaw = typeof r.diffReason === "string" ? r.diffReason.trim() : "";
    if (delta !== 0 && reasonRaw.length < 3) return { ok: false, message: "اكتب سبب الفرق لكل صنف فرقه مش صفر (3 حروف على الأقل)" };
    if (reasonRaw.length > 300) return { ok: false, message: "سبب الفرق طويل (300 حرف على الأكتر)" };
    const value = Math.round((Math.abs(delta) / 1000) * l.unitCost * 100) / 100;
    if (delta !== 0 && !(l.unitCost > 0)) unknownCost = true;
    totalValue += value;
    items.push({ lineId: l.id, itemId: l.itemId, system: l.systemQty, counted, delta, unitCost: l.unitCost, value, reason: delta !== 0 ? reasonRaw : reasonRaw || null });
  }
  return { ok: true, items, totalValue: Math.round(totalValue * 100) / 100, unknownCost };
}

export type ApprovalLevel = "none" | "manager" | "top";
/**
 * مين يعتمد: مفيش فرق = من غير اعتماد (بيتقفل مباشرة). قيمة الفرق ≤ الحد = مدير المخازن. أكتر من الحد، أو فرق على صنف
 * تكلفته لسه مش معروفة (مش قادرين نقيّم)، = الإدارة العليا. الحد قابل للتعديل من الإعدادات.
 */
export function approvalLevel(totalValue: number, unknownCost: boolean, hasDiff: boolean, threshold: number): ApprovalLevel {
  if (!hasDiff) return "none";
  if (unknownCost) return "top";
  return totalValue > threshold ? "top" : "manager";
}

/** يعتمد/يرفض: الإدارة العليا دايمًا (حتى لو هي اللي عدّت)، مدير المخازن لو المستوى «مدير» ومش هو اللي سلّم الجرد. */
export function deciderAllowed(role: string, userId: number, submittedBy: number | null, level: ApprovalLevel): boolean {
  if ((COUNT_TOP_ROLES as readonly string[]).includes(role)) return true;
  if (level === "top" || level === "none") return false;
  if (!(COUNT_MANAGER_ROLES as readonly string[]).includes(role)) return false;
  return submittedBy === null || submittedBy !== userId;
}

/** يلغي جرد لسه ماتقرّرش: اللي بدأه، أو الإدارة/مدير المخازن. */
export function cancelCountAllowed(role: string, userId: number, createdBy: number | null, status: string): boolean {
  if (!isOpenCount(status)) return false;
  return (createdBy !== null && createdBy === userId) || (COUNT_CANCEL_ANY_ROLES as readonly string[]).includes(role);
}

/** الحد من الإعدادات: رقم موجب، وإلا الافتراضي. */
export function thresholdFrom(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_ADJUST_THRESHOLD;
}

export const deltaText = (deltaMilli: number): string => String(Number(fromMilli(Math.abs(deltaMilli))));
