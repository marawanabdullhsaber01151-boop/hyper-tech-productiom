/** @format */
// ربط أمر المنتج الوسيط بالأمر اللي طلبه (ADR 0072). دوال نقية بلا قاعدة بيانات.
// المرجع: Vollmann et al., Manufacturing Planning and Control (netting: الاحتياج الصافي = الإجمالي − المتاح − الاستلامات المجدولة)؛
// APICS Dictionary (scheduled receipts / planned order release)؛ Odoo/ERPNext (الأمر الفرعي مربوط بالأمر الأصل).
import { ceilCount, isCountUnit, round3 } from "./bomExplosionCore";

/** حالات الأمر اللي بعدها الناتج دخل المخزن أو الأمر اتقفل: مش استلام مجدول تاني. «completed» لسه مادخلش المخزن فبيتحسب. */
export const WIP_ORDER_DONE_STATUSES: readonly string[] = ["delivered_warehouse", "delivered_customer", "cancelled", "closed", "corrected"];

export const isWipOrderOpen = (status: string | null | undefined): boolean => !!status && !WIP_ORDER_DONE_STATUSES.includes(status);

export interface OpenWipOrder { id: number; orderNumber: string; qty: number; status: string }

export interface WipNet {
  /** النقص الفعلي في المخزن: المطلوب − المتاح. */
  shortage: number;
  /** كمية أوامر وسيط مفتوحة بالفعل لنفس الأمر ونفس الوصفة (استلامات مجدولة). */
  scheduled: number;
  /** اللي لسه محتاج أمر جديد: النقص − المجدول. */
  toOrder: number;
}

/**
 * الاحتياج الصافي لمكوّن وسيط. وحدة العدّ بتتقرّب لأعلى لعدد صحيح (مفيش نص فيشة).
 * القيم السالبة أو غير الرقمية بتتعامل كصفر (مش بنخترع كمية).
 */
export function netWipNeed(input: { requested: number; available: number; unit?: string; open: ReadonlyArray<Pick<OpenWipOrder, "qty">> }): WipNet {
  const clean = (x: number): number => (Number.isFinite(x) && x > 0 ? x : 0);
  const shortage = round3(Math.max(0, clean(input.requested) - clean(input.available)));
  const scheduled = round3(input.open.reduce((s, o) => s + clean(o.qty), 0));
  let toOrder = round3(Math.max(0, shortage - scheduled));
  if (toOrder > 0 && input.unit !== undefined && isCountUnit(input.unit)) toOrder = ceilCount(toOrder);
  return { shortage, scheduled, toOrder };
}

export type ParentLinkError = "PARENT_NOT_FOUND" | "PARENT_DONE" | "PARENT_SELF";

export const PARENT_LINK_MESSAGES: Record<ParentLinkError, string> = {
  PARENT_NOT_FOUND: "الأمر اللي بتعمل الوسيط عشانه مش موجود.",
  PARENT_DONE: "الأمر اللي بتعمل الوسيط عشانه خلص أو اتلغى، فمفيش لزوم يتربط بيه.",
  PARENT_SELF: "الأمر مينفعش يتربط بنفسه.",
};

/** تحقق من الأمر الأصل قبل الربط. null = سليم. */
export function parentLinkError(parent: { id: number; status: string } | null | undefined, selfId?: number | null): ParentLinkError | null {
  if (!parent) return "PARENT_NOT_FOUND";
  if (selfId !== undefined && selfId !== null && parent.id === selfId) return "PARENT_SELF";
  return isWipOrderOpen(parent.status) ? null : "PARENT_DONE";
}
