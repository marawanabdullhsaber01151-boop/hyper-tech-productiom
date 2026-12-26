/** قراءة عمليات لقطة المسار (camel أو snake) بالاسم والمركز والماكينة — للتوزيع على كروت التشغيل. */
export interface RoutingOpInfo { operationNo: number; name: string; workCenterId: number | null; machineId: number | null }
const num = (v: unknown): number => { const n = typeof v === "number" ? v : Number(v); return Number.isFinite(n) ? n : 0; };
export function parseRoutingOps(raw: unknown): RoutingOpInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: RoutingOpInfo[] = [];
  for (const it of raw as Array<Record<string, unknown>>) {
    if (!it || typeof it !== "object") continue;
    const no = num(it.operationNo ?? it.operation_no);
    if (no <= 0) continue;
    const wc = num(it.workCenterId ?? it.work_center_id);
    const m = num(it.machineId ?? it.machine_id);
    out.push({ operationNo: no, name: String(it.name ?? "").trim(), workCenterId: wc > 0 ? wc : null, machineId: m > 0 ? m : null });
  }
  return out.sort((a, b) => a.operationNo - b.operationNo);
}
