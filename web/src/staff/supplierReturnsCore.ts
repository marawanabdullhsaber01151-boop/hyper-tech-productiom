/** منطق شاشة مرتجعات الموردين (نقي). السيرفر هو الحَكَم؛ ده للتنبيه المبكر وتجهيز الشاشة. */
export type RtvStatus = "requested" | "approved" | "dispatched" | "rejected" | "cancelled";

export interface RtvRow {
  id: number; number: string; status: RtvStatus; reason: string; poId: number; poNumber: string; receiptId: number; receiptNumber: string; supplierName: string | null;
  warehouseId: number | null; warehouseName: string | null; debitTotal: string; decisionNote: string | null; debitNoteNumber: string | null; debitNoteId: number | null;
  requestedBy: number | null; requestedAt: string; decidedAt: string | null; dispatchedAt: string | null; lines: number;
}
export interface RtvLine { id: number; receiptLineId: number; poItemId: number; itemId: number; description: string; qty: string; unitPrice: string; amount: string }
export interface RtvDetail extends Omit<RtvRow, "lines"> { lines: RtvLine[] }
export interface ListFlags { canRequest: boolean; canDecide: boolean; canWarehouse: boolean }
export interface ReceiptInfo {
  receipt: { id: number; receiptNumber: string; status: string; poId: number; poNumber: string; poStatus: string; supplierName: string | null };
  lines: Array<{ id: number; description: string; unit: string | null; accepted: string; unitPrice: string; committed: string; returnable: string }>;
}
export interface DebitNote {
  id: number; debitNoteNumber: string; returnId: number; poNumber: string; supplierName: string | null; issueDate: string; total: string;
  lines: Array<{ description: string; qty: string; unitPrice: string; total: string }>; issuedByName: string | null; issuedAt: string;
}

export const RTV_TONE = { requested: "info", approved: "warn", dispatched: "success", rejected: "danger", cancelled: "neutral" } as const;

export const n3 = (v: string | number | null | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x * 1000) / 1000 : 0;
};
export const qtyOk = (v: string): boolean => /^\d+(\.\d{1,3})?$/.test(v.trim());
export const reasonOk = (v: string | null | undefined): boolean => (v ?? "").trim().length >= 3;

/** الخطوة اللي مستنية الشخص ده (للتبويب الأول). الصرف للمخازن، والاعتماد للمشتريات/الإدارة. */
export type NextStep = "decide" | "dispatch" | null;
export function nextStepFor(status: RtvStatus, f: ListFlags): NextStep {
  if (status === "requested" && f.canDecide) return "decide";
  if (status === "approved" && f.canWarehouse) return "dispatch";
  return null;
}
/** الإلغاء قبل الصرف بس (السيرفر بيحدد مين بالظبط). */
export const cancellable = (status: RtvStatus, f: ListFlags): boolean => (status === "requested" || status === "approved") && (f.canRequest || f.canDecide);

export type NewProblem = "reason" | "no_lines" | "bad_qty" | "over";
export function newProblem(reason: string, qty: Record<number, string>, lines: ReceiptInfo["lines"]): NewProblem | null {
  if (!reasonOk(reason)) return "reason";
  const picked = lines.filter((l) => (qty[l.id] ?? "").trim() !== "");
  if (picked.length === 0) return "no_lines";
  for (const l of picked) {
    const v = (qty[l.id] ?? "").trim();
    if (!qtyOk(v) || Number(v) <= 0) return "bad_qty";
    if (n3(v) > n3(l.returnable)) return "over";
  }
  return null;
}
/** الإجمالي التقريبي للعرض بس (السيرفر بيحسب بالقروش). */
export const previewTotal = (qty: Record<number, string>, lines: ReceiptInfo["lines"]): number =>
  Math.round(lines.reduce((s, l) => s + (qtyOk(qty[l.id] ?? "") ? Number(qty[l.id]) * Number(l.unitPrice) : 0), 0) * 100) / 100;
export const returnableReceipt = (status: string): boolean => status === "accepted" || status === "partially_accepted";
