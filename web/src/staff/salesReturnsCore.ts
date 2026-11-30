/** منطق شاشة مرتجعات المبيعات (نقي). السيرفر هو اللي بيحكم؛ ده للتنبيه المبكر وتجهيز الشاشة. */
export type ReturnStatus = "requested" | "received" | "inspected" | "approved" | "rejected" | "cancelled";

export interface ReturnRow {
  id: number; number: string; status: ReturnStatus; reason: string; orderId: number; orderNumber: string; invoiceNumber: string; customerName: string | null;
  warehouseId: number | null; warehouseName: string | null; creditTotal: string; decisionNote: string | null; creditNoteNumber: string | null; creditNoteId: number | null;
  requestedBy: number | null; requestedAt: string; receivedAt: string | null; inspectedAt: string | null; decidedAt: string | null; lines: number;
}
export interface ReturnLine {
  id: number; orderItemId: number; itemId: number; description: string; qtyRequested: string; qtyReceived: string | null; qtyGood: string | null; qtyScrap: string | null;
  unitPrice: string; unitCost: string | null; creditAmount: string | null; note: string | null;
}
export interface ReturnDetail extends Omit<ReturnRow, "lines"> { lines: ReturnLine[] }
export interface ListFlags { canRequest: boolean; canWarehouse: boolean; canDecide: boolean }
export interface OrderInfo { order: { id: number; orderNumber: string; status: string; invoiceNumber: string | null }; items: Array<{ id: number; description: string; qty: string; unitPrice: string; returnable: string }> }
export interface CreditNote {
  id: number; creditNoteNumber: string; returnId: number; invoiceNumber: string; orderNumber: string; customerName: string; issueDate: string;
  subtotal: string; taxRate: string; taxAmount: string; total: string; lines: Array<{ description: string; qty: string; unitPrice: string; total: string }>; seal: string; issuedByName: string; issuedAt: string;
}

export const RETURN_TONE = { requested: "info", received: "info", inspected: "warn", approved: "success", rejected: "danger", cancelled: "neutral" } as const;

export const n3 = (v: string | number | null | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x * 1000) / 1000 : 0;
};
/** كمية صحيحة: رقم >= 0 بحد أقصى 3 خانات عشرية. */
export const qtyOk = (v: string): boolean => /^\d+(\.\d{1,3})?$/.test(v.trim());
export const reasonOk = (v: string | null | undefined): boolean => (v ?? "").trim().length >= 3;

/** الخطوة اللي مستنية الشخص ده (للتبويب الأول). */
export type NextStep = "receive" | "inspect" | "decide" | null;
export function nextStepFor(status: ReturnStatus, f: ListFlags): NextStep {
  if (status === "requested" && f.canWarehouse) return "receive";
  if (status === "received" && f.canWarehouse) return "inspect";
  if (status === "inspected" && f.canDecide) return "decide";
  return null;
}
/** الإلغاء متاح قبل الفحص بس (نفس قاعدة السيرفر). */
export const cancellable = (status: ReturnStatus, f: ListFlags): boolean => (status === "requested" || status === "received") && (f.canRequest || f.canWarehouse);

export type NewProblem = "no_lines" | "bad_qty" | "over" | "reason";
/** qty بالنص لكل بند (فاضي = مش بيرجّعه). */
export function newProblem(reason: string, qty: Record<number, string>, items: OrderInfo["items"]): NewProblem | null {
  if (!reasonOk(reason)) return "reason";
  const picked = items.filter((i) => (qty[i.id] ?? "").trim() !== "");
  if (picked.length === 0) return "no_lines";
  for (const i of picked) {
    const v = (qty[i.id] ?? "").trim();
    if (!qtyOk(v) || Number(v) <= 0) return "bad_qty";
    if (n3(v) > n3(i.returnable)) return "over";
  }
  return null;
}

export type ReceiveProblem = "no_wh" | "bad_qty" | "over";
export function receiveProblem(wh: string, lines: readonly ReturnLine[], recv: Record<number, string>): ReceiveProblem | null {
  if (!wh) return "no_wh";
  for (const l of lines) {
    const v = recv[l.id] ?? "";
    if (!qtyOk(v)) return "bad_qty";
    if (n3(v) > n3(l.qtyRequested)) return "over";
  }
  return null;
}

export interface Split { good: string; scrap: string }
export type InspectProblem = "bad_qty" | "mismatch";
/** الصالح + التالف لازم يساووا المستلم بالظبط. */
export function inspectProblem(lines: readonly ReturnLine[], split: Record<number, Split>): InspectProblem | null {
  for (const l of lines) {
    const s = split[l.id];
    if (!s || !qtyOk(s.good) || !qtyOk(s.scrap)) return "bad_qty";
    if (Math.round((n3(s.good) + n3(s.scrap)) * 1000) !== Math.round(n3(l.qtyReceived) * 1000)) return "mismatch";
  }
  return null;
}
