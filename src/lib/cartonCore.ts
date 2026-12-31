/**
 * T5-A (ADR 0090): كيان الكرتونة وQR — منطق صافي (من غير قاعدة بيانات).
 * الاستيكر بيشيل «كود.توقيع»: التوقيع HMAC بمفتاح مشتق (فصل نطاق) من INVOICE_SEAL_KEY، فمفيش مفتاح جديد
 * يتضبط، وإعادة الطباعة بتطلع نفس الـQR، وكرتونة متزوّرة (كود صح بتوقيع غلط) بتترفض عند المسح.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { parseMilli } from "./shiftClosureCore";

export const CARTON_PREFIX = "CT-";
export const CARTON_PAD = 6;
/** أبجدية Crockford (من غير I/L/O/U) عشان القراءة اليدوية لو الماسح وقع. 10 حروف = 50 بت. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const MAC_LEN = 10;
export const MAX_PIECES_PER_CARTON = 100000;
export const MAX_CARTONS_PER_BATCH = 50;
/** فحص الصحة: كرتونة معبّأة أكتر من كده من غير استلام تتعلّم. */
export const CARTON_STALE_DAYS = 3;

/** حالات الأمر اللي بتسمح بالتعبئة والاستلام: من أول التنفيذ لحد قبل التسليم النهائي (مش ملغي ولا معلّق). */
export const PACKABLE_STATUSES = ["in_production", "quality_check", "completed", "delivery_pending_customer", "delivery_pending_warehouse"] as const;

function subKey(key: string): Buffer {
  return createHmac("sha256", key.trim()).update("hyper-tech/carton-qr/v1").digest();
}
function toBase32(buf: Buffer, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) out += ALPHABET[buf[i]! % 32];
  return out;
}
export const cartonMac = (code: string, key: string): string => toBase32(createHmac("sha256", subKey(key)).update(code).digest(), MAC_LEN);
export const cartonPayload = (code: string, key: string): string => `${code}.${cartonMac(code, key)}`;
export const cartonCodeOf = (id: number): string => `${CARTON_PREFIX}${String(id).padStart(CARTON_PAD, "0")}`;

export type ScanProblem = "FORMAT" | "SIGNATURE";
const SCAN_RE = /^(CT-\d{6,12})\.([0-9A-Z]{10})$/;
/** بيقبل مسافات/حروف صغيرة (ماسحات كتير بتبوّظ الحالة) لكن مش أي تنسيق تاني. */
export function parseCartonScan(raw: unknown): { code: string; mac: string } | null {
  if (typeof raw !== "string") return null;
  const m = SCAN_RE.exec(raw.trim().toUpperCase());
  return m ? { code: m[1]!, mac: m[2]! } : null;
}
export function verifyCartonScan(raw: unknown, key: string): { ok: true; code: string } | { ok: false; problem: ScanProblem } {
  const p = parseCartonScan(raw);
  if (!p) return { ok: false, problem: "FORMAT" };
  const want = Buffer.from(cartonMac(p.code, key));
  const got = Buffer.from(p.mac);
  return want.length === got.length && timingSafeEqual(want, got) ? { ok: true, code: p.code } : { ok: false, problem: "SIGNATURE" };
}

export type PackCode = "ORDER_NOT_PACKABLE" | "QTY_INVALID" | "COUNT_INVALID" | "PACK_EXCEEDS_ORDER";
export function packError(a: { orderStatus: string; qty: unknown; count: unknown; orderQty: string; packedPieces: number; tolerancePct: number }): { code: PackCode; message: string } | null {
  if (!(PACKABLE_STATUSES as readonly string[]).includes(a.orderStatus)) return { code: "ORDER_NOT_PACKABLE", message: "الأمر ده مش في مرحلة تسمح بالتعبئة" };
  const qty = typeof a.qty === "number" ? a.qty : typeof a.qty === "string" && /^\d{1,6}$/.test(a.qty.trim()) ? Number(a.qty) : NaN;
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_PIECES_PER_CARTON) return { code: "QTY_INVALID", message: `عدد القطع في الكرتونة لازم رقم صحيح من 1 لـ ${MAX_PIECES_PER_CARTON}` };
  const count = typeof a.count === "number" ? a.count : NaN;
  if (!Number.isInteger(count) || count < 1 || count > MAX_CARTONS_PER_BATCH) return { code: "COUNT_INVALID", message: `عدد الكراتين لازم من 1 لـ ${MAX_CARTONS_PER_BATCH} في المرة` };
  const ordered = parseMilli(a.orderQty) ?? 0;
  const limit = Math.floor((ordered * (100 + a.tolerancePct)) / 100000); // أعداد صحيحة (من غير كسور عشرية عايمة)
  if (a.packedPieces + qty * count > limit) return { code: "PACK_EXCEEDS_ORDER", message: `المسموح تعبئته ${Math.max(0, limit - a.packedPieces)} قطعة كمان بس (كمية الأمر + السماح)` };
  return null;
}

export type CartonStatus = "packed" | "received" | "voided";
export type ReceiveCode = "CARTON_ALREADY_RECEIVED" | "CARTON_VOIDED" | "ORDER_NOT_RECEIVABLE" | "WAREHOUSE_NOT_FOUND" | "WAREHOUSE_INACTIVE" | "WAREHOUSE_KIND_INVALID";
/** نوع المخزن المطلوب: منتج العميل = تام، الوسيط = تحت التشغيل. */
export const expectedWarehouseKind = (orderKind: string): "finished" | "wip" => (orderKind === "internal_wip" ? "wip" : "finished");
export function receiveError(a: { status: string; orderStatus: string; orderKind: string; warehouse: { active: boolean; kind: string } | null | undefined }): { code: ReceiveCode; message: string } | null {
  if (a.status === "received") return { code: "CARTON_ALREADY_RECEIVED", message: "الكرتونة دي اتسلّمت قبل كده" };
  if (a.status === "voided") return { code: "CARTON_VOIDED", message: "الكرتونة دي ملغية" };
  if (!(PACKABLE_STATUSES as readonly string[]).includes(a.orderStatus)) return { code: "ORDER_NOT_RECEIVABLE", message: "الأمر بتاع الكرتونة مش في مرحلة تسمح بالاستلام" };
  if (!a.warehouse) return { code: "WAREHOUSE_NOT_FOUND", message: "المخزن غير موجود" };
  if (!a.warehouse.active) return { code: "WAREHOUSE_INACTIVE", message: "المخزن موقوف" };
  if (a.warehouse.kind !== expectedWarehouseKind(a.orderKind)) return { code: "WAREHOUSE_KIND_INVALID", message: a.orderKind === "internal_wip" ? "منتج الوسيط يتسلّم لمخزن «تحت التشغيل»" : "منتج العميل يتسلّم لمخزن «المنتج التام»" };
  return null;
}

export function voidCartonError(a: { status: string; reason: string }): { code: "CARTON_NOT_PACKED" | "REASON_REQUIRED"; message: string } | null {
  if (a.status !== "packed") return { code: "CARTON_NOT_PACKED", message: a.status === "received" ? "الكرتونة اتسلّمت للمخزن ومينفعش تتلغي" : "الكرتونة ملغية قبل كده" };
  if (a.reason.trim().length < 3) return { code: "REASON_REQUIRED", message: "اكتب سبب الإلغاء (3 حروف على الأقل)" };
  return null;
}

export interface TallyRow { status: string; qty: string }
/** مجاميع القطع: معبّأ (مش ملغي)، مستلم، ومنتظر الاستلام. */
export function cartonTally(rows: readonly TallyRow[]): { packedPieces: number; receivedPieces: number; waitingPieces: number; cartons: number; receivedCartons: number } {
  let rec = 0, wait = 0, n = 0, rn = 0;
  for (const r of rows) {
    const q = Math.round((parseMilli(r.qty) ?? 0) / 1000);
    if (r.status === "received") { rec += q; n++; rn++; } else if (r.status === "packed") { wait += q; n++; }
  }
  return { packedPieces: rec + wait, receivedPieces: rec, waitingPieces: wait, cartons: n, receivedCartons: rn };
}
