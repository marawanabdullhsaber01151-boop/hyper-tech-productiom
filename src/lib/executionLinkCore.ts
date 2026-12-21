/**
 * T2 — ربط التنفيذ بالتسليم (ADR 0073).
 * منطق صرف بدون قاعدة بيانات: (1) تقييم الكمية الفعلية المستلمة عند التسليم للمخزن،
 * (2) بوابة الدفعات قبل اكتمال أمر الإنتاج.
 * الحساب بالـ milli-units (عدد صحيح) عشان نتفادى أخطاء الفاصلة العائمة.
 */
import { isCountUnit } from "./bomExplosionCore";

export const RECEIPT_MAX_FACTOR = 2;
export const RECEIPT_REASON_MIN_LEN = 3;

export type ReceiptCode =
  | "RECEIVED_INVALID"
  | "RECEIVED_NOT_WHOLE"
  | "RECEIVED_TOO_LARGE"
  | "RECEIPT_REASON_REQUIRED";

export const RECEIPT_MESSAGES: Record<ReceiptCode, string> = {
  RECEIVED_INVALID: "الكمية المستلمة لازم تكون رقم أكبر من صفر",
  RECEIVED_NOT_WHOLE: "الوحدة دي عدّ — الكمية المستلمة لازم تكون عدد صحيح",
  RECEIVED_TOO_LARGE: "الكمية المستلمة أكبر من ضعف كمية الأمر — راجع الرقم",
  RECEIPT_REASON_REQUIRED: "الكمية المستلمة مختلفة عن المتوقع بأكتر من نسبة السماح — اكتب السبب",
};

export const toMilli = (v: string | number | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1000);
};

export interface ReceiptInput {
  orderQty: string | number;
  /** مجموع المقبول من دفعات الأمر؛ null لو مفيش دفعات */
  acceptedQty: string | number | null;
  receivedQty: string | number;
  unit?: string | null;
  tolerancePct: number;
  reason?: string | null;
}

export type ReceiptAssessment =
  | {
      ok: true;
      receivedMilli: number;
      varianceVsOrderMilli: number;
      varianceVsAcceptedMilli: number | null;
      exceedsTolerance: boolean;
      reason: string | null;
    }
  | { ok: false; code: ReceiptCode; message: string };

const fail = (code: ReceiptCode): ReceiptAssessment => ({ ok: false, code, message: RECEIPT_MESSAGES[code] });

/** هل الفرق خارج نسبة السماح؟ (مقارنة بالأعداد الصحيحة: |diff|*100 > base*pct) */
export function beyondTolerance(baseMilli: number, valueMilli: number, tolerancePct: number): boolean {
  const diff = Math.abs(valueMilli - baseMilli);
  if (baseMilli <= 0) return valueMilli > 0;
  return diff * 100 > baseMilli * Math.max(0, tolerancePct);
}

export function assessReceipt(input: ReceiptInput): ReceiptAssessment {
  const received = toMilli(input.receivedQty);
  if (received === null || received <= 0) return fail("RECEIVED_INVALID");
  if (isCountUnit(input.unit ?? null) && received % 1000 !== 0) return fail("RECEIVED_NOT_WHOLE");
  const order = toMilli(input.orderQty) ?? 0;
  if (order > 0 && received > order * RECEIPT_MAX_FACTOR) return fail("RECEIVED_TOO_LARGE");
  const accepted = toMilli(input.acceptedQty);
  const exceedsOrder = order > 0 ? beyondTolerance(order, received, input.tolerancePct) : false;
  const exceedsAccepted = accepted !== null ? beyondTolerance(accepted, received, input.tolerancePct) : false;
  const exceedsTolerance = exceedsOrder || exceedsAccepted;
  const reason = (input.reason ?? "").trim();
  if (exceedsTolerance && reason.length < RECEIPT_REASON_MIN_LEN) return fail("RECEIPT_REASON_REQUIRED");
  return {
    ok: true,
    receivedMilli: received,
    varianceVsOrderMilli: received - order,
    varianceVsAcceptedMilli: accepted === null ? null : received - accepted,
    exceedsTolerance,
    reason: reason.length ? reason : null,
  };
}

/* ───────── بوابة الدفعات قبل الاكتمال ───────── */

export type BatchGateCode = "BATCH_REQUIRED" | "BATCH_OPEN";
export const BATCH_GATE_MESSAGES: Record<BatchGateCode, string> = {
  BATCH_REQUIRED: "مينفعش يكتمل الأمر من غير دفعة إنتاج مقفولة — سجّل الدفعة الأول",
  BATCH_OPEN: "فيه دفعة لسه مفتوحة فيها إنتاج — اقفلها الأول",
};

export interface GateBatch {
  status: string;
  producedQty: string | number | null;
}

export function batchGateError(batches: GateBatch[]): { code: BatchGateCode; message: string } | null {
  const completed = batches.filter((b) => b.status === "completed").length;
  const openWithOutput = batches.some(
    (b) => b.status !== "completed" && b.status !== "cancelled" && (toMilli(b.producedQty) ?? 0) > 0,
  );
  if (openWithOutput) return { code: "BATCH_OPEN", message: BATCH_GATE_MESSAGES.BATCH_OPEN };
  if (completed === 0) return { code: "BATCH_REQUIRED", message: BATCH_GATE_MESSAGES.BATCH_REQUIRED };
  return null;
}
