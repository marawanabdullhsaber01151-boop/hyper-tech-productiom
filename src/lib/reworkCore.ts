/**
 * T2-S3 (ADR 0082): حسم كمية إعادة التشغيل — نواة صافية بأعداد صحيحة (milli) من غير float.
 * الحسم بيحوّل كمية من «إعادة» لـ«مقبول» أو «هالك»؛ المنتج الكلي مابيتغيّرش، والمجموع (مقبول+إعادة+هالك) ثابت.
 */
export type ReworkIssue = "REWORK_QTY_INVALID" | "REWORK_NOTHING" | "REWORK_EXCEEDS" | "REWORK_REASON_REQUIRED";

export interface ReworkResolution {
  ok: true;
  /** الأرصدة الجديدة (نص بـ3 خانات). */
  accepted: string;
  rework: string;
  scrap: string;
}
export type ReworkResult = ReworkResolution | { ok: false; code: ReworkIssue; message: string };

const MILLI = /^(\d+)(?:\.(\d{1,3}))?$/;
const toMilli = (s: string): bigint | null => {
  const m = MILLI.exec(s.trim());
  return m ? BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0") || "0") : null;
};
export const fromMilli = (n: bigint): string => `${n / 1000n}.${String(n % 1000n).padStart(3, "0")}`;

export const MIN_SCRAP_REASON = 3;

export function resolveRework(
  batch: { acceptedQty: string; reworkQty: string; scrapQty: string },
  input: { acceptedQty: string; scrapQty: string; reason?: string | null },
): ReworkResult {
  const a = toMilli(input.acceptedQty), s = toMilli(input.scrapQty);
  const acc = toMilli(batch.acceptedQty), rw = toMilli(batch.reworkQty), sc = toMilli(batch.scrapQty);
  if (a === null || s === null || acc === null || rw === null || sc === null) return { ok: false, code: "REWORK_QTY_INVALID", message: "الكميات لازم تكون أرقام (لحد 3 خانات عشرية)" };
  if (a + s === 0n) return { ok: false, code: "REWORK_NOTHING", message: "اكتب كمية مقبولة أو هالك للحسم" };
  if (a + s > rw) return { ok: false, code: "REWORK_EXCEEDS", message: `الكمية المحسومة (${fromMilli(a + s)}) أكبر من إعادة التشغيل المتاحة (${fromMilli(rw)})` };
  if (s > 0n && (input.reason ?? "").trim().length < MIN_SCRAP_REASON) return { ok: false, code: "REWORK_REASON_REQUIRED", message: `اكتب سبب الهالك (${MIN_SCRAP_REASON} حروف على الأقل)` };
  return { ok: true, accepted: fromMilli(acc + a), rework: fromMilli(rw - a - s), scrap: fromMilli(sc + s) };
}
