/** @format */
// التحويلات بين المخازن (م-ج): قواعد نقية (من غير قاعدة بيانات) — المسار المسموح، السطور، خطة الاستلام، والصلاحيات.
import { fromMilli, toMilli } from "./warehouseCore";
import type { WarehouseKind } from "./warehouseCore";

export type TransferStatus = "sent" | "received" | "rejected" | "cancelled";
export const TRANSFER_STATUSES: readonly TransferStatus[] = ["sent", "received", "rejected", "cancelled"];

/** اللي يسلّم ويستلم ويلغي: الإدارة ومدير المخازن وأمين المخزن (أمين المخزن في نطاق مخازنه بس). باقي الأدوار بتشوف حسب نوعها. */
export const TRANSFER_ACT_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;
/** الرئيس والمدير التنفيذي معفيين من منع «اللي سلّم هو اللي يستلم». */
export const TRANSFER_SELF_EXEMPT_ROLES = ["chairman", "executive_manager"] as const;
/** الأدوار اللي تلغي تحويل مُرسَل حتى لو مش اللي أنشأه (بالإضافة لمنشئه). */
export const TRANSFER_CANCEL_ANY_ROLES = ["chairman", "executive_manager", "warehouse_manager"] as const;
export const MAX_TRANSFER_LINES = 30;
/** التحويل المُرسَل أكتر من كده (بالساعات) بيظهر في «صحة النظام» (التحويل المفروض ياخد 10–15 دقيقة). */
export const TRANSFER_STUCK_HOURS = 2;

/** من نوع لنوع: نفس النوع دايمًا، خام ← تحت تشغيل (صرف للإنتاج)، تحت تشغيل ← تام (ناتج الإنتاج)، تحت تشغيل ← خام (مرتجع خامات). غير كده مرفوض. */
const CROSS: ReadonlyArray<readonly [WarehouseKind, WarehouseKind]> = [
  ["raw", "wip"],
  ["wip", "finished"],
  ["wip", "raw"],
];
export function routeProblem(from: WarehouseKind, to: WarehouseKind): string | null {
  if (from === to) return null;
  return CROSS.some(([a, b]) => a === from && b === to) ? null : "التحويل بين النوعين ده مش مسموح. المسموح: الخام ← تحت التشغيل ← المنتج التام، ومرتجع الخامات من تحت التشغيل للخام.";
}

export interface RawLine { itemId?: unknown; qty?: unknown }
export interface Line { itemId: number; qty: number } // qty بالألف (milli)

const isThreeDecimals = (n: number) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6;

/** سطور التحويل: من 1 لـ30، صنف مش مكرر، كمية موجبة بحد أقصى 3 أرقام عشرية. */
export function normalizeLines(raw: unknown): { ok: true; lines: Line[] } | { ok: false; message: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, message: "ضيف صنف واحد على الأقل للتحويل" };
  if (raw.length > MAX_TRANSFER_LINES) return { ok: false, message: `أقصى عدد أصناف في التحويل ${MAX_TRANSFER_LINES}` };
  const seen = new Set<number>();
  const lines: Line[] = [];
  for (const r of raw as RawLine[]) {
    const itemId = Number(r?.itemId);
    if (!Number.isInteger(itemId) || itemId <= 0) return { ok: false, message: "في سطر من غير صنف صحيح" };
    if (seen.has(itemId)) return { ok: false, message: "الصنف متكرر في التحويل. اجمع كميته في سطر واحد" };
    seen.add(itemId);
    const q = typeof r?.qty === "string" ? Number(r.qty.trim()) : Number(r?.qty);
    if (!Number.isFinite(q) || q <= 0) return { ok: false, message: "الكمية لازم تكون أكبر من صفر" };
    if (q > 1_000_000_000) return { ok: false, message: "الكمية كبيرة جدًا" };
    if (!isThreeDecimals(q)) return { ok: false, message: "الكمية فيها أكتر من 3 أرقام بعد العلامة" };
    lines.push({ itemId, qty: toMilli(q) });
  }
  return { ok: true, lines };
}

export interface SentLine { id: number; itemId: number; sent: number } // milli
export interface ReceiptInput { lineId?: unknown; qtyReceived?: unknown; diffReason?: unknown }
export interface ReceiptItem { lineId: number; itemId: number; sent: number; received: number; shortage: number; reason: string | null }

/**
 * خطة الاستلام: كل سطر لازم يتذكر مرة واحدة، الواصل بين صفر والمُرسَل، والنقص لازم يتكتب له سبب (3 حروف على الأقل).
 * النقص بيرجع للمخزن المرسل، فمفيش حاجة بتضيع.
 */
export function planReceipt(lines: readonly SentLine[], inputs: unknown): { ok: true; items: ReceiptItem[]; hasDiff: boolean } | { ok: false; message: string } {
  if (!Array.isArray(inputs)) return { ok: false, message: "ابعت كمية الاستلام لكل سطر" };
  const by = new Map<number, ReceiptInput>();
  for (const i of inputs as ReceiptInput[]) {
    const id = Number(i?.lineId);
    if (!Number.isInteger(id) || by.has(id)) return { ok: false, message: "سطر الاستلام غلط أو متكرر" };
    by.set(id, i);
  }
  if (by.size !== lines.length || lines.some((l) => !by.has(l.id))) return { ok: false, message: "لازم تحدد كمية الاستلام لكل أصناف التحويل" };
  const items: ReceiptItem[] = [];
  let hasDiff = false;
  for (const l of lines) {
    const i = by.get(l.id)!;
    const q = typeof i.qtyReceived === "string" ? Number(i.qtyReceived.trim()) : Number(i.qtyReceived);
    if (!Number.isFinite(q) || q < 0 || !isThreeDecimals(q)) return { ok: false, message: "كمية الاستلام لازم تكون رقم صحيح من صفر وأعلى (حتى 3 أرقام عشرية)" };
    const received = toMilli(q);
    if (received > l.sent) return { ok: false, message: `الواصل (${Number(fromMilli(received))}) أكبر من المُرسَل (${Number(fromMilli(l.sent))}). لو في زيادة، رجّعها وصحّح مع المرسل` };
    const shortage = l.sent - received;
    const reason = typeof i.diffReason === "string" ? i.diffReason.trim() : "";
    if (shortage > 0) {
      if (reason.length < 3) return { ok: false, message: "في نقص في الاستلام: اكتب السبب (3 حروف على الأقل)" };
      hasDiff = true;
    }
    items.push({ lineId: l.id, itemId: l.itemId, sent: l.sent, received, shortage, reason: shortage > 0 ? reason.slice(0, 300) : null });
  }
  return { ok: true, items, hasDiff };
}

/** المستلم لازم يكون غير اللي سلّم، إلا الرئيس والمدير التنفيذي. */
export function receiverAllowed(role: string, userId: number, createdBy: number | null): boolean {
  if ((TRANSFER_SELF_EXEMPT_ROLES as readonly string[]).includes(role)) return true;
  return createdBy === null || createdBy !== userId;
}

/** الإلغاء: منشئ التحويل أو الإدارة/مدير المخازن، والتحويل لسه مُرسَل. */
export function cancelAllowed(role: string, userId: number, createdBy: number | null, status: TransferStatus): boolean {
  if (status !== "sent") return false;
  return (TRANSFER_CANCEL_ANY_ROLES as readonly string[]).includes(role) || (createdBy !== null && createdBy === userId);
}

/** سبب الرفض/الإلغاء لازم يتكتب. */
export function reasonProblem(reason: unknown): string | null {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length < 3) return "اكتب السبب (3 حروف على الأقل)";
  if (r.length > 300) return "السبب طويل (300 حرف على الأكتر)";
  return null;
}

export const transferNumber = (id: number): string => `TRF-${String(id).padStart(5, "0")}`;

export const isOpen = (s: string): boolean => s === "sent";
