/** T2-S4: عرض فرق الخامات (منطق صافي بدون واجهة). */
export type VarStatus = "over" | "unplanned" | "under" | "ok" | "pending";
export interface VarRow {
  inventoryItemId: number; materialName: string; unit: string;
  requestedQty: string; issuedQty: string; returnedQty: string; netQty: string; pendingQty: string;
  varianceQty: string; variancePctX100: number | null; status: VarStatus; costVariance: string | null;
}
export const VAR_TONE: Record<VarStatus, "danger" | "warn" | "info" | "success" | "neutral"> = { over: "danger", unplanned: "warn", under: "info", ok: "success", pending: "neutral" };
/** 1250 → "12.5" ؛ الإشارة تتحفظ. */
export function pctLabel(x100: number | null): string {
  if (x100 === null) return "";
  const neg = x100 < 0;
  const a = Math.abs(x100);
  const whole = Math.trunc(a / 100);
  const frac = a % 100;
  const f = frac === 0 ? "" : frac % 10 === 0 ? `.${frac / 10}` : `.${String(frac).padStart(2, "0")}`;
  return `${neg ? "-" : a === 0 ? "" : "+"}${whole}${f}`;
}
export function hasAttention(rows: readonly VarRow[]): boolean {
  return rows.some((r) => r.status === "over" || r.status === "unplanned");
}
