/**
 * منطق تبويب «التنفيذ والتوقفات» (خطوة 32). بدون واجهة عشان يتختبر لوحده.
 * السيرفر هو الحَكَم الفعلي؛ هنا بنمنع الغلط قبل الإرسال ونشرح للمستخدم ليه الزر مقفول.
 */

/** نفس الافتراضي لصلاحية productionWorkflow.execute في src/lib/actionRegistry.ts (الأدمن ممكن يغيّره، والسيرفر يحكم). */
export const EXECUTE_ROLES = ["supervisor", "production_manager", "production_controller", "operations_manager", "executive_manager", "chairman"] as const;
export const canExecuteBatch = (role: string) => (EXECUTE_ROLES as readonly string[]).includes(role);

/** أكواد أسباب التوقف (مفتاح ثابت يتخزّن، والنص العربي من copy). */
export const DOWNTIME_REASONS = ["mechanical_failure", "electrical_failure", "material_shortage", "changeover_setup", "quality_hold", "planned_maintenance", "power_outage", "operator_break", "other"] as const;
export type DowntimeReason = (typeof DOWNTIME_REASONS)[number];

export const EXEC_QTY_RE = /^\d+(\.\d{1,3})?$/;
const EPS = 0.0005;

export interface BatchLike {
  plannedQty: string;
  producedQty: string;
  acceptedQty: string;
  reworkQty: string;
  scrapQty: string;
  status: string;
}

export interface BatchBalance {
  produced: number;
  accounted: number;
  /** المنتج ناقص (مقبول + إعادة تشغيل + هالك): لازم يبقى صفر عشان القفل. */
  gap: number;
  /** نسبة المقبول من المخطط. */
  progressPct: number;
  overPlanned: boolean;
}

export function batchBalance(b: BatchLike): BatchBalance {
  const produced = Number(b.producedQty) || 0;
  const accounted = (Number(b.acceptedQty) || 0) + (Number(b.reworkQty) || 0) + (Number(b.scrapQty) || 0);
  const planned = Number(b.plannedQty) || 0;
  const gap = Math.abs(produced - accounted) <= EPS ? 0 : produced - accounted;
  return { produced, accounted, gap, progressPct: planned > 0 ? Math.min(100, Math.round(((Number(b.acceptedQty) || 0) / planned) * 100)) : 0, overPlanned: produced > planned + EPS };
}

export type CloseBlock = "done" | "nothing" | "rework" | "gap" | "over" | null;

/** ليه مينفعش نقفل الدفعة (نفس ترتيب فحوص السيرفر)، أو null لو ينفع. */
export function closeBlockReason(b: BatchLike): CloseBlock {
  if (b.status === "completed") return "done";
  const bal = batchBalance(b);
  if (bal.produced <= 0) return "nothing";
  // S3: إعادة التشغيل لازم تتحسم (مقبول/هالك) قبل القفل
  if ((Number(b.reworkQty) || 0) > EPS) return "rework";
  if (bal.gap !== 0) return "gap";
  if (bal.overPlanned) return "over";
  return null;
}

export const canConfirmBatch = (b: BatchLike) => b.status !== "completed";

export interface ConfirmInput { operationNo: string; shiftCode: string; goodQty: string; scrapQty: string; reworkQty: string; notes: string; scrapReasonCode?: string }
export type ConfirmError = "operationNo" | "qty" | "empty" | "scrapReason" | null;

export function confirmError(i: ConfirmInput): ConfirmError {
  if (!/^[1-9]\d{0,5}$/.test(i.operationNo.trim())) return "operationNo";
  const parts = [i.goodQty, i.scrapQty, i.reworkQty].map((s) => s.trim());
  if (parts.some((s) => s !== "" && !EXEC_QTY_RE.test(s))) return "qty";
  if (parts.every((s) => !s || Number(s) === 0)) return "empty";
  // T2-S5: أي هالك لازم يتسجّل بسبب
  if (Number(parts[1] || 0) > 0 && !(i.scrapReasonCode ?? "").trim()) return "scrapReason";
  return null;
}

/** جسم PATCH /production-execution/batches/:id/confirm. الكميات الفاضية بتتحوّل لصفر. */
export function confirmPayload(i: ConfirmInput) {
  const q = (s: string) => (s.trim() === "" ? "0" : s.trim());
  const notes = i.notes.trim();
  const shift = i.shiftCode.trim();
  const code = (i.scrapReasonCode ?? "").trim();
  const hasScrap = Number(q(i.scrapQty)) > 0;
  return { operationNo: Number(i.operationNo.trim()), goodQty: q(i.goodQty), scrapQty: q(i.scrapQty), reworkQty: q(i.reworkQty), ...(hasScrap && code ? { scrapReasonCode: code } : {}), ...(shift ? { shiftCode: shift } : {}), ...(notes ? { notes } : {}) };
}

export type DowntimeError = "reason" | "minutes" | null;
export function downtimeError(reason: string, minutes: string): DowntimeError {
  if (!(DOWNTIME_REASONS as readonly string[]).includes(reason)) return "reason";
  if (!/^[1-9]\d{0,4}$/.test(minutes.trim())) return "minutes";
  return null;
}
export function downtimePayload(reason: string, minutes: string, notes: string) {
  const n = notes.trim();
  return { reasonCode: reason, minutes: Number(minutes.trim()), ...(n ? { notes: n } : {}) };
}

export interface TraceLotInput { batchId: number; workflowOrderId: number; traceType: string; lotNumber: string; itemCode: string; quantity: string }
export type TraceLotError = "lot" | "qty" | null;
export const TRACE_TYPES = ["input_lot", "output_lot", "shipment"] as const;
export function traceLotError(i: Pick<TraceLotInput, "lotNumber" | "quantity">): TraceLotError {
  if (!i.lotNumber.trim()) return "lot";
  if (i.quantity.trim() && !EXEC_QTY_RE.test(i.quantity.trim())) return "qty";
  return null;
}
export function traceLotPayload(i: TraceLotInput) {
  const item = i.itemCode.trim();
  const qty = i.quantity.trim();
  return { batchId: i.batchId, workflowOrderId: i.workflowOrderId, traceType: i.traceType, lotNumber: i.lotNumber.trim(), ...(item ? { itemCode: item } : {}), ...(qty ? { quantity: qty } : {}) };
}

/* ---------------- حسم إعادة التشغيل (T2-S3، ADR 0082) ---------------- */
export interface ReworkResolveInput { acceptedQty: string; scrapQty: string; reason: string; reasonCode?: string }
export type ReworkResolveIssue = "empty" | "qty" | "exceeds" | "reason" | null;

const milli = (v: string): bigint | null => {
  const s = v.trim() === "" ? "0" : v.trim();
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(s);
  return m ? BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0") || "0") : null;
};
const shown = (n: bigint): string => {
  const frac = String(n % 1000n).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${n / 1000n}.${frac}` : String(n / 1000n);
};

/** المتبقي من إعادة التشغيل بعد الحسم المكتوب (نص)، أو null لو الإدخال غلط. */
export function reworkLeft(b: BatchLike, f: ReworkResolveInput): string | null {
  const rw = milli(String(b.reworkQty)), a = milli(f.acceptedQty), s = milli(f.scrapQty);
  return rw === null || a === null || s === null ? null : shown(rw - a - s < 0n ? 0n : rw - a - s);
}

/** نفس ترتيب فحوص السيرفر (`resolveRework`). */
export function reworkResolveError(b: BatchLike, f: ReworkResolveInput): ReworkResolveIssue {
  const rw = milli(String(b.reworkQty)), a = milli(f.acceptedQty), s = milli(f.scrapQty);
  if (rw === null || a === null || s === null) return "qty";
  if (a + s === 0n) return "empty";
  if (a + s > rw) return "exceeds";
  // T2-S5: الهالك بكود سبب من الكتالوج (الملاحظة النصية اختيارية)
  if (s > 0n && !(f.reasonCode ?? "").trim()) return "reason";
  return null;
}

export function reworkResolvePayload(f: ReworkResolveInput): { acceptedQty: string; scrapQty: string; reason?: string; reasonCode?: string } {
  const reason = f.reason.trim();
  const code = (f.reasonCode ?? "").trim();
  const scrapQty = shown(milli(f.scrapQty) ?? 0n);
  return { acceptedQty: shown(milli(f.acceptedQty) ?? 0n), scrapQty, ...(reason ? { reason } : {}), ...(code && scrapQty !== "0" ? { reasonCode: code } : {}) };
}

/* ---------------- حالات عدم المطابقة المفتوحة (T2-S6، ADR 0085) ---------------- */
export interface NcrLite { ncrNumber: string; batchId: number | null; status: string }
/** أرقام حالات عدم المطابقة المفتوحة على الدفعة (بتمنع قفلها). */
export function openNcrNumbersForBatch(rows: readonly NcrLite[], batchId: number): string[] {
  return rows.filter((n) => n.status !== "closed" && n.batchId === batchId).map((n) => n.ncrNumber);
}
