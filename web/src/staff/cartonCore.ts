/** T5-A (ADR 0090): منطق صفحتي التعبئة واستلام الكراتين (صافي، من غير واجهة). */
export interface PackOrder { id: number; orderNumber: string; productName: string; lengthM: string | null; qty: string; piecesPerCarton: number | null; status: string; orderKind: string; packedPieces: number }
export interface Carton {
  id: number; cartonCode: string; workflowOrderId: number; qty: string; lengthM: string | null; status: "packed" | "received" | "voided"; printCount: number;
  packedAt: string; receivedAt: string | null; voidReason: string | null; orderNumber: string; productName: string; warehouseName: string | null; payload?: string;
}
export interface Tally { packedPieces: number; receivedPieces: number; waitingPieces: number; cartons: number; receivedCartons: number }

/** صلاحية الإلغاء في الواجهة (السيرفر هو الحَكَم): أدوار cartons.manage. */
export const CARTON_MANAGE_ROLES = ["supervisor", "production_manager", "production_controller", "warehouse_manager", "operations_manager", "executive_manager", "chairman"] as const;
export const CARTON_PACK_PAGE_ROLES = ["chairman", "production_operator", "supervisor", "production_manager", "production_controller"] as const;
export const CARTON_RECEIVE_PAGE_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;

export const remainingToPack = (o: Pick<PackOrder, "qty" | "packedPieces">): number => Math.max(0, Math.round(Number(o.qty)) - o.packedPieces);
/** عدد القطع الافتراضي في الكرتونة: كرتونة الوصفة لو معروفة، وإلا المتبقي (بحد أقصى معقول). */
export const defaultPackQty = (o: PackOrder): string => String(o.piecesPerCarton && o.piecesPerCarton > 0 ? o.piecesPerCarton : Math.max(1, Math.min(remainingToPack(o), 1000)));

export type PackFormError = "qty" | "count" | null;
export function packFormError(f: { qty: string; count: string }): PackFormError {
  if (!/^\d{1,6}$/.test(f.qty.trim()) || Number(f.qty) < 1 || Number(f.qty) > 100000) return "qty";
  if (!/^\d{1,2}$/.test(f.count.trim()) || Number(f.count) < 1 || Number(f.count) > 50) return "count";
  return null;
}
export const packPayload = (orderId: number, f: { qty: string; count: string }) => ({ workflowOrderId: orderId, qty: Number(f.qty), count: Number(f.count) });

/** الماسح الكيبوردي بيبعت الكود + Enter؛ بنشيل المسافات ونكبّر الحروف (السيرفر بيتحقق من التوقيع). */
export const normalizeScan = (s: string): string => s.trim().toUpperCase();
export const looksLikeScan = (s: string): boolean => /^CT-\d{6,12}\.[0-9A-Z]{10}$/.test(normalizeScan(s));

export type ScanTone = "ok" | "dup" | "bad";
export interface ScanEntry { id: number; raw: string; tone: ScanTone; code: string; message: string; orderNumber?: string; qty?: string }
/** رموز أخطاء السيرفر اللي معناها «اتمسحت قبل كده» (تحذير مش فشل). */
export const toneOfError = (code: string): ScanTone => (code === "CARTON_ALREADY_RECEIVED" ? "dup" : "bad");
export function sumReceived(entries: readonly ScanEntry[]): { cartons: number; pieces: number } {
  let c = 0, p = 0;
  for (const e of entries) if (e.tone === "ok") { c++; p += Math.round(Number(e.qty ?? 0)); }
  return { cartons: c, pieces: p };
}
