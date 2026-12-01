/** @format */
// مرتجعات الموردين وإشعار المدين (57ج): قواعد نقية. المرجع: IAS 2 / EAS 2 (المخزون بالتكلفة) وقيد عكسي للاستلام
// (مدين الموردين، دائن المخزون بنفس قيمة الاستلام)، وCOSO لفصل الواجبات (طالب ≠ معتمد ≠ صارف).
import { lineTotalCents } from "./money";
import { fromMilli, toMilli } from "./warehouseCore";
import type { EntryLineInput } from "./ledgerCore";

export const RTV_STATUSES = ["requested", "approved", "dispatched", "rejected", "cancelled"] as const;
export type RtvStatus = (typeof RTV_STATUSES)[number];

export const RTV_REQUEST_ROLES = ["chairman", "executive_manager", "purchasing_manager", "buyer"] as const;
export const RTV_DECIDE_ROLES = ["chairman", "executive_manager", "purchasing_manager"] as const;
export const RTV_WAREHOUSE_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;
export const RTV_VIEW_ROLES: readonly string[] = [...new Set([...RTV_REQUEST_ROLES, ...RTV_DECIDE_ROLES, ...RTV_WAREHOUSE_ROLES])];
export const RTV_TOP_ROLES = ["chairman", "executive_manager"] as const;
/** أمر الشراء اللي ينفع يتعمل عليه مرتجع (اتستلم منه فعلًا). */
export const RTV_PO_STATUSES = ["partially_received", "received"] as const;
export const RTV_STALE_DAYS = 7;
export const MAX_RTV_LINES = 100;
export const MIN_REASON = 3;
export const SOURCE_DEBIT_NOTE = "debit_note";
export const SUPPLIERS_ACCOUNT = "2110";

const FLOW: Record<RtvStatus, readonly RtvStatus[]> = {
  requested: ["approved", "rejected", "cancelled"], approved: ["dispatched", "cancelled"], dispatched: [], rejected: [], cancelled: [],
};
export const canTransition = (from: string, to: string): boolean => (FLOW[from as RtvStatus] ?? []).includes(to as RtvStatus);
export const isClosed = (s: string): boolean => s === "dispatched" || s === "rejected" || s === "cancelled";
export const reasonOk = (v: string | null | undefined): boolean => (v ?? "").trim().length >= MIN_REASON;
export const rtvNumber = (n: number): string => `RTV-${String(n).padStart(6, "0")}`;
export const poReturnable = (poStatus: string): boolean => (RTV_PO_STATUSES as readonly string[]).includes(poStatus);

const isTop = (role: string) => (RTV_TOP_ROLES as readonly string[]).includes(role);
const inRoles = (list: readonly string[], role: string) => list.includes(role);
export const requesterAllowed = (role: string): boolean => inRoles(RTV_REQUEST_ROLES, role);
/** الاعتماد: مدير المشتريات أو الإدارة العليا، وماينفعش يعتمد اللي طلبه بنفسه (الإدارة العليا معفية). */
export const deciderAllowed = (role: string, userId: number, requestedBy: number | null): boolean =>
  inRoles(RTV_DECIDE_ROLES, role) && (isTop(role) || requestedBy !== userId);
/** الصرف من المخزن: أمين/مدير مخازن، وماينفعش يصرف اللي طلبه (الإدارة العليا معفية). */
export const dispatcherAllowed = (role: string, userId: number, requestedBy: number | null): boolean =>
  inRoles(RTV_WAREHOUSE_ROLES, role) && (isTop(role) || requestedBy !== userId);
/** الإلغاء: صاحب الطلب أو مدير المشتريات أو الإدارة العليا، قبل الصرف بس. */
export const cancelAllowed = (role: string, userId: number, requestedBy: number | null, status: string): boolean =>
  (status === "requested" || status === "approved") && (isTop(role) || role === "purchasing_manager" || requestedBy === userId);

/** المتاح للإرجاع من بند إيصال: المقبول − اللي في مرتجعات شغالة أو اتصرفت (مش المرفوضة ولا الملغية). */
export function returnableMilli(accepted: string | null, committed: readonly { status: string; qty: string }[]): number {
  const used = committed.filter((c) => c.status === "requested" || c.status === "approved" || c.status === "dispatched").reduce((s, c) => s + toMilli(Number(c.qty)), 0);
  return Math.max(0, toMilli(Number(accepted ?? "0")) - used);
}

export interface RtvLineInput { receiptLineId: number; qty: string }
export type RtvRequestProblem = "no_lines" | "too_many" | "dup" | "bad_qty" | "bad_reason";
export function requestProblem(reason: string, lines: readonly RtvLineInput[]): RtvRequestProblem | null {
  if (!reasonOk(reason)) return "bad_reason";
  if (lines.length === 0) return "no_lines";
  if (lines.length > MAX_RTV_LINES) return "too_many";
  if (new Set(lines.map((l) => l.receiptLineId)).size !== lines.length) return "dup";
  for (const l of lines) if (!/^\d+(\.\d{1,3})?$/.test(l.qty.trim()) || toMilli(Number(l.qty)) <= 0) return "bad_qty";
  return null;
}

/** قيمة البند بسعر أمر الشراء (نفس سعر قيد الاستلام) بالقروش. */
export const lineCents = (qty: string, unitPrice: string): bigint => lineTotalCents(qty, unitPrice);
export const totalCents = (lines: readonly { qty: string; unitPrice: string }[]): bigint => lines.reduce((s, l) => s + lineCents(l.qty, l.unitPrice), 0n);

/** القيد العكسي: مدين الموردين، دائن حساب المخزون لكل نوع بنفس قيمة الاستلام. */
export function debitNoteEntryLines(ids: ReadonlyMap<string, number>, byAccount: ReadonlyMap<string, bigint>, memo: string, cents: (c: bigint) => string): EntryLineInput[] {
  const total = [...byAccount.values()].reduce((s, c) => s + c, 0n);
  const lines: EntryLineInput[] = [{ accountId: ids.get(SUPPLIERS_ACCOUNT)!, debit: cents(total), memo }];
  for (const [code, c] of byAccount) if (c > 0n) lines.push({ accountId: ids.get(code)!, credit: cents(c), memo });
  return lines;
}
export const qtyText = (milli: number): string => fromMilli(milli);
