/** @format */
// مرتجعات العملاء وإشعار الدائن (57أ): قواعد نقية من غير قاعدة بيانات.
// الأسس: IAS 18/IFRS 15 (مردودات المبيعات تخصم من الإيراد بنفس قيمة الفاتورة)، IAS 2 (المرتجع السليم بيرجع المخزون بالتكلفة والتالف
// ما بيرجعش)، وCOSO (فصل المهام: اللي بيطلب غير اللي بيستلم غير اللي بيعتمد؛ الإدارة العليا بس هي اللي تعتمد إشعار الدائن).
import { toMilli, fromMilli } from "./warehouseCore";
import { lineTotalCents } from "./money";
import type { EntryLineInput } from "./ledgerCore";
import { centsDecimal } from "./ledgerAutoCore";
import { stockAccountOfKind } from "./stockLedgerCore";

export const RETURN_STATUSES = ["requested", "received", "inspected", "approved", "rejected", "cancelled"] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const RETURN_REQUEST_ROLES = ["chairman", "executive_manager", "sales_manager", "offline_seller", "online_seller"] as const;
export const RETURN_WAREHOUSE_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;
export const RETURN_DECIDE_ROLES = ["chairman", "executive_manager"] as const;
export const RETURN_VIEW_ROLES = [...new Set([...RETURN_REQUEST_ROLES, ...RETURN_WAREHOUSE_ROLES])] as readonly string[];
/** الإدارة العليا (معفية من منع اعتماد طلبها بنفسها، قرار ثابت). */
export const RETURN_TOP_ROLES = ["chairman", "executive_manager"] as const;

export const RETURNABLE_ORDER_STATUSES = ["shipped", "paid"] as const;
export const RETURN_STALE_DAYS = 7;
export const MAX_RETURN_LINES = 100;
export const MIN_REASON = 3;

export const returnNumber = (n: number): string => `RET-${String(n).padStart(6, "0")}`;
export const orderReturnable = (status: string): boolean => (RETURNABLE_ORDER_STATUSES as readonly string[]).includes(status);
export const reasonOk = (v: string | null | undefined): boolean => (v ?? "").trim().length >= MIN_REASON;

const FLOW: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ["received", "cancelled"],
  received: ["inspected", "cancelled"],
  inspected: ["approved", "rejected"],
  approved: [],
  rejected: [],
  cancelled: [],
};
export const canTransition = (from: string, to: string): boolean => (FLOW[from as ReturnStatus] ?? []).includes(to as ReturnStatus);
export const isClosed = (status: string): boolean => status === "approved" || status === "rejected" || status === "cancelled";

/** كمية الصنف المتاحة للإرجاع = المشحون − المحجوز لمرتجعات تانية (مفتوحة بالمطلوب، ومعتمدة بالمستلم فعلًا). بالـmilli. */
export function returnableMilli(orderQty: string, committed: readonly { status: string; requested: string; received: string | null }[]): number {
  let used = 0;
  for (const c of committed) {
    if (c.status === "cancelled" || c.status === "rejected") continue;
    used += c.status === "approved" ? toMilli(c.received ?? "0") : toMilli(c.requested);
  }
  return Math.max(0, toMilli(orderQty) - used);
}

export interface RequestLine { orderItemId: number; qty: string; note?: string | null }
export type RequestProblem = "no_lines" | "too_many" | "dup" | "bad_qty" | "bad_reason";

export function requestProblem(reason: string, lines: readonly RequestLine[]): RequestProblem | null {
  if (!reasonOk(reason)) return "bad_reason";
  if (lines.length === 0) return "no_lines";
  if (lines.length > MAX_RETURN_LINES) return "too_many";
  if (new Set(lines.map((l) => l.orderItemId)).size !== lines.length) return "dup";
  for (const l of lines) if (!(toMilli(l.qty) > 0) || !/^\d+(\.\d{1,3})?$/.test(l.qty.trim())) return "bad_qty";
  return null;
}

export interface ReceiveLine { lineId: number; qtyReceived: string; requested: string }
export type ReceiveProblem = "none_received" | "over" | "bad_qty";

/** الاستلام الفعلي: كل سطر من صفر لحد المطلوب، وسطر واحد على الأقل > 0. */
export function receiveProblem(lines: readonly ReceiveLine[]): ReceiveProblem | null {
  let any = false;
  for (const l of lines) {
    if (!/^\d+(\.\d{1,3})?$/.test(l.qtyReceived.trim())) return "bad_qty";
    const got = toMilli(l.qtyReceived);
    if (got > toMilli(l.requested)) return "over";
    if (got > 0) any = true;
  }
  return any ? null : "none_received";
}

export interface InspectLine { lineId: number; qtyReceived: string; qtyGood: string; qtyScrap: string; note?: string | null }
export type InspectProblem = "bad_qty" | "split_mismatch" | "scrap_note";

/** الفحص: سليم + تالف = المستلم بالظبط، وأي تالف لازم له سبب. */
export function inspectProblem(lines: readonly InspectLine[]): InspectProblem | null {
  for (const l of lines) {
    if (!/^\d+(\.\d{1,3})?$/.test(l.qtyGood.trim()) || !/^\d+(\.\d{1,3})?$/.test(l.qtyScrap.trim())) return "bad_qty";
    if (toMilli(l.qtyGood) + toMilli(l.qtyScrap) !== toMilli(l.qtyReceived)) return "split_mismatch";
    if (toMilli(l.qtyScrap) > 0 && !reasonOk(l.note)) return "scrap_note";
  }
  return null;
}

/**
 * قيمة الإشعار لسطر: المرتجع × سعر الوحدة، ومتناسب مع خصم الأمر (إجمالي الأمر ÷ مجموع الأصناف) بتقريب مرة واحدة،
 * عشان إجمالي المرتجعات مايعدّيش قيمة الفاتورة أبدًا. القروش أعداد صحيحة.
 */
export function creditCentsForLine(qty: string, unitPrice: string, orderSubtotalCents: bigint, orderTotalCents: bigint): bigint {
  const gross = lineTotalCents(qty, unitPrice);
  if (gross <= 0n) return 0n;
  if (orderSubtotalCents <= 0n || orderTotalCents === orderSubtotalCents) return gross;
  return (gross * orderTotalCents + orderSubtotalCents / 2n) / orderSubtotalCents;
}

/** هل إضافة إشعار بالقيمة دي بتفضل داخل إجمالي الفاتورة؟ */
export const withinInvoice = (alreadyCreditedCents: bigint, newCents: bigint, invoiceTotalCents: bigint): boolean => alreadyCreditedCents + newCents <= invoiceTotalCents;

/** مين يقدر يعتمد: الإدارة العليا بس. (مفيش حظر اعتماد ذاتي لهم: قرار ثابت.) */
export const deciderAllowed = (role: string): boolean => (RETURN_DECIDE_ROLES as readonly string[]).includes(role);

/** فصل المهام: اللي طلب المرتجع مايستلمهوش ولا يفحصه (إلا الإدارة العليا). */
export function warehouseStepAllowed(role: string, userId: number, requestedBy: number | null): boolean {
  if (!(RETURN_WAREHOUSE_ROLES as readonly string[]).includes(role)) return false;
  if ((RETURN_TOP_ROLES as readonly string[]).includes(role)) return true;
  return requestedBy === null || requestedBy !== userId;
}

export const cancelAllowed = (role: string, userId: number, requestedBy: number | null, status: string): boolean =>
  (status === "requested" || status === "received") && ((RETURN_TOP_ROLES as readonly string[]).includes(role) || (requestedBy === userId && (RETURN_REQUEST_ROLES as readonly string[]).includes(role)));

export const qtyText = (milli: number): string => fromMilli(milli);

/** تكلفة الاسترجاع للسليم بس: كمية سليمة × متوسط التكلفة (غير مقيَّم = مايتقيّدش بصفر). */
export function goodCostCents(lines: readonly { qtyGood: string; unitCost: string | null }[]): { cents: bigint; unvalued: number } {
  let cents = 0n;
  let unvalued = 0;
  for (const l of lines) {
    if (toMilli(l.qtyGood) <= 0) continue;
    if (!(Number(l.unitCost ?? 0) > 0)) {
      unvalued++;
      continue;
    }
    cents += lineTotalCents(l.qtyGood, String(l.unitCost));
  }
  return { cents, unvalued };
}

export const SOURCE_CREDIT_NOTE = "credit_note";
export const SALES_RETURNS_ACCOUNT = "4110";
export const RECEIVABLE_ACCOUNT = "1130";
export const COGS_ACCOUNT = "5150";

/**
 * قيد إشعار الدائن (بالمبلغ الكامل بالقروش):
 *  - لو إيراد الأمر اتقيّد: مدين 4110 مردودات المبيعات / دائن 1130 العملاء.
 *  - لو تكلفة الأمر اتقيّدت وفيه سليم مقيَّم: مدين مخزون المنتج التام / دائن 5150 (إرجاع التكلفة للسليم بس؛ التالف تكلفته تفضل خسارة).
 * مبالغ صفر أو أطراف مش متقيّدة = من غير أسطر (مايتقيّدش حاجة على أمر ماله قيد أصلًا).
 */
export function creditNoteLines(ids: ReadonlyMap<string, number>, a: { totalCents: bigint; revenuePosted: boolean; goodCostCents: bigint; cogsPosted: boolean; stockKind: string }, memo: string): EntryLineInput[] {
  const out: EntryLineInput[] = [];
  if (a.revenuePosted && a.totalCents > 0n) {
    const v = centsDecimal(a.totalCents);
    out.push({ accountId: ids.get(SALES_RETURNS_ACCOUNT)!, debit: v, memo }, { accountId: ids.get(RECEIVABLE_ACCOUNT)!, credit: v, memo });
  }
  if (a.cogsPosted && a.goodCostCents > 0n) {
    const v = centsDecimal(a.goodCostCents);
    out.push({ accountId: ids.get(stockAccountOfKind(a.stockKind))!, debit: v, memo }, { accountId: ids.get(COGS_ACCOUNT)!, credit: v, memo });
  }
  return out;
}
export const creditNoteAccountCodes = (stockKind: string): string[] => [SALES_RETURNS_ACCOUNT, RECEIVABLE_ACCOUNT, COGS_ACCOUNT, stockAccountOfKind(stockKind)];
