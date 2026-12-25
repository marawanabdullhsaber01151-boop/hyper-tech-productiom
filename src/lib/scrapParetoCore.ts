/**
 * T2-S5 (ADR 0084): باريتو الهالك حسب السبب — نواة صافية بأعداد صحيحة (milli).
 * النسبة والتراكمي بمئة (2500 = 25%) بتقريب نص بعيد عن الصفر، وآخر صف تراكمي بيتثبّت على 10000 بالظبط.
 */
export interface ScrapEntryLike { reasonCode: string; qty: string }
export interface ParetoRow { reasonCode: string; label: string; qty: string; count: number; pctX100: number; cumPctX100: number; vital: boolean }

const toMilli = (s: string): bigint => {
  const m = /^(\d+)(?:\.(\d{1,3}))?/.exec(String(s).trim());
  return m ? BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0") || "0") : 0n;
};
const fmt = (n: bigint): string => `${n / 1000n}.${String(n % 1000n).padStart(3, "0")}`;

/** الحيوي القليل: الأسباب اللي تراكمها يوصل 80% (الصف اللي يعدّي 80% داخل فيهم). */
export const PARETO_VITAL_X100 = 8000;

export function buildPareto(entries: readonly ScrapEntryLike[], labels: ReadonlyMap<string, string>): { rows: ParetoRow[]; totalQty: string } {
  const by = new Map<string, { qty: bigint; count: number }>();
  for (const e of entries) {
    const q = toMilli(e.qty);
    if (q <= 0n) continue;
    const cur = by.get(e.reasonCode) ?? { qty: 0n, count: 0 };
    cur.qty += q;
    cur.count += 1;
    by.set(e.reasonCode, cur);
  }
  const total = [...by.values()].reduce((s, v) => s + v.qty, 0n);
  const sorted = [...by.entries()].sort((a, b) => (b[1].qty > a[1].qty ? 1 : b[1].qty < a[1].qty ? -1 : a[0].localeCompare(b[0])));
  let cum = 0n;
  const rows: ParetoRow[] = sorted.map(([code, v], i) => {
    const before = cum;
    cum += v.qty;
    const pct = Number((v.qty * 20000n + total) / (total * 2n));
    const cumPct = i === sorted.length - 1 ? 10000 : Number((cum * 20000n + total) / (total * 2n));
    const beforePct = Number((before * 20000n + total) / (total * 2n));
    return { reasonCode: code, label: labels.get(code) ?? code, qty: fmt(v.qty), count: v.count, pctX100: pct, cumPctX100: cumPct, vital: beforePct < PARETO_VITAL_X100 };
  });
  return { rows, totalQty: fmt(total) };
}
