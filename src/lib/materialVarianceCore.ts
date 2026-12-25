/**
 * T2-S4 (ADR 0083): فرق الخامات المصروفة فعليًا عن الكمية المجمّدة على أمر الإنتاج.
 * نواة صافية بأعداد صحيحة (milli للكمية، 4 خانات لسعر الوحدة)، من غير float.
 * المصروف الصافي = المستلم من المخزن للتشغيل − المرتجع للمخزن (الحركات المستلمة بس، المعلّق مش اتحرك فعليًا).
 */
export type VarianceStatus = "over" | "unplanned" | "under" | "ok" | "pending";

export interface FrozenMaterial { inventoryItemId: number; materialName: string; requestedQty: string; unit: string }
export interface ReceivedTransfer { inventoryItemId: number; direction: string; quantity: string; status: string }

export interface VarianceRow {
  inventoryItemId: number;
  materialName: string;
  unit: string;
  requestedQty: string;
  issuedQty: string;
  returnedQty: string;
  netQty: string;
  pendingQty: string;
  varianceQty: string;
  /** نسبة الفرق عن المجمّد (بمئة: 1250 = 12.5%)، null لو مفيش كمية مجمّدة. */
  variancePctX100: number | null;
  status: VarianceStatus;
  /** قيمة الفرق بالجنيه (بخانتين، ممكن سالبة) لو سعر الصنف معروف، وإلا null. */
  costVariance: string | null;
}

const MILLI = /^(\d+)(?:\.(\d{1,4}))?$/;
const toMilli = (s: string): bigint => {
  const m = MILLI.exec(String(s).trim());
  if (!m) return 0n;
  const frac = (m[2] ?? "").padEnd(4, "0").slice(0, 3);
  return BigInt(m[1]!) * 1000n + BigInt(frac || "0");
};
const fmtMilli = (n: bigint): string => {
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? "-" : ""}${a / 1000n}.${String(a % 1000n).padStart(3, "0")}`;
};
const price4 = (s: string | null | undefined): bigint | null => {
  const m = s ? MILLI.exec(s.trim()) : null;
  return m ? BigInt(m[1]!) * 10000n + BigInt((m[2] ?? "").padEnd(4, "0")) : null;
};
const fmtMoney = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
};
/** قسمة بتقريب نص بعيد عن الصفر. */
const divRound = (a: bigint, b: bigint): bigint => {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const q = (x * 2n + y) / (y * 2n);
  return neg ? -q : q;
};

export const STATUS_ORDER: Record<VarianceStatus, number> = { over: 0, unplanned: 1, under: 2, ok: 3, pending: 4 };

export function computeMaterialVariance(input: {
  frozen: readonly FrozenMaterial[];
  transfers: readonly ReceivedTransfer[];
  names: ReadonlyMap<number, string>;
  /** سعر وحدة المخزون (4 خانات) لكل صنف. */
  unitCost?: ReadonlyMap<number, string | null>;
  tolerancePct: number;
  /** الأمر خلص: النقص عن المجمّد بيتعلّم «أقل» (أثناء التشغيل ده طبيعي). */
  orderDone: boolean;
}): VarianceRow[] {
  const req = new Map<number, { name: string; unit: string; qty: bigint }>();
  for (const f of input.frozen) {
    if (!Number.isFinite(f.inventoryItemId)) continue;
    const cur = req.get(f.inventoryItemId);
    req.set(f.inventoryItemId, { name: cur?.name ?? f.materialName, unit: cur?.unit ?? f.unit, qty: (cur?.qty ?? 0n) + toMilli(f.requestedQty) });
  }
  const mv = new Map<number, { issued: bigint; returned: bigint; pending: bigint }>();
  for (const t of input.transfers) {
    const out = t.direction === "warehouse_to_operations";
    const back = t.direction === "operations_to_warehouse";
    if (!out && !back) continue;
    const m = mv.get(t.inventoryItemId) ?? { issued: 0n, returned: 0n, pending: 0n };
    const q = toMilli(t.quantity);
    if (t.status === "received") { if (out) m.issued += q; else m.returned += q; }
    else if (t.status === "pending" && out) m.pending += q;
    mv.set(t.inventoryItemId, m);
  }
  const tolX100 = BigInt(Math.max(0, Math.round(input.tolerancePct * 100)));
  const ids = new Set<number>([...req.keys(), ...mv.keys()]);
  const rows: VarianceRow[] = [];
  for (const id of ids) {
    const r = req.get(id);
    const m = mv.get(id) ?? { issued: 0n, returned: 0n, pending: 0n };
    const requested = r?.qty ?? 0n;
    const net = m.issued - m.returned;
    const variance = net - requested;
    const pct = requested > 0n ? divRound(variance * 10000n, requested) : null;
    let status: VarianceStatus;
    if (requested === 0n) status = net !== 0n ? "unplanned" : "pending";
    else if (m.issued === 0n && m.returned === 0n) status = "pending";
    else if (variance > 0n && pct !== null && pct > tolX100) status = "over";
    else if (variance < 0n && input.orderDone && pct !== null && -pct > tolX100) status = "under";
    else status = "ok";
    const p4 = price4(input.unitCost?.get(id) ?? null);
    // قيمة الفرق: كمية (milli) × سعر (4 خانات) → جنيه بخانتين (÷ 1e5)
    const cost = p4 === null || variance === 0n ? (p4 === null ? null : "0.00") : fmtMoney(divRound(variance * p4, 100000n));
    rows.push({
      inventoryItemId: id,
      materialName: input.names.get(id) ?? r?.name ?? "",
      unit: r?.unit ?? "",
      requestedQty: fmtMilli(requested),
      issuedQty: fmtMilli(m.issued),
      returnedQty: fmtMilli(m.returned),
      netQty: fmtMilli(net),
      pendingQty: fmtMilli(m.pending),
      varianceQty: fmtMilli(variance),
      variancePctX100: pct === null ? null : Number(pct),
      status,
      costVariance: cost,
    });
  }
  return rows.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.materialName.localeCompare(b.materialName, "ar"));
}

export function varianceSummary(rows: readonly VarianceRow[]): { over: number; under: number; unplanned: number; total: number } {
  return { over: rows.filter((r) => r.status === "over").length, under: rows.filter((r) => r.status === "under").length, unplanned: rows.filter((r) => r.status === "unplanned").length, total: rows.length };
}
