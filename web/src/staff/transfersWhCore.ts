import type { WhKind } from "./warehousesCore";

/** منطق صفحة التحويلات بين المخازن (نقي). بيعكس قواعد السيرفر (transferCore) للتنبيه المبكر، والسيرفر هو اللي بيحكم. */
export type TrStatus = "sent" | "received" | "rejected" | "cancelled";
export interface TrRow {
  id: number; number: string | null; status: TrStatus; hasDiff: boolean; notes: string | null; createdAt: string; closedAt: string | null;
  createdByName: string | null; fromId: number; fromName: string; fromKind: WhKind; toId: number; toName: string; toKind: WhKind; lines: number; awaitingMe: boolean;
}
export interface TrLine { id: number; itemId: number; itemName: string; unit: string | null; qtySent: string; qtyReceived: string | null; diffReason: string | null }
export interface TrDetail extends Omit<TrRow, "lines" | "awaitingMe"> { closeNote: string | null; lines: TrLine[]; canReceive: boolean; canCancel: boolean }

export const TR_TONE = { sent: "warn", received: "success", rejected: "danger", cancelled: "neutral" } as const;

/** مسارات مسموحة: نفس النوع، خام→تحت التشغيل، تحت التشغيل→تام، تحت التشغيل→خام. */
export function routeOk(from: WhKind, to: WhKind): boolean {
  if (from === to) return true;
  return (from === "raw" && to === "wip") || (from === "wip" && to === "finished") || (from === "wip" && to === "raw");
}

export const n3 = (v: string | number | null | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x * 1000) / 1000 : 0;
};

export interface DraftLine { itemId: string; qty: string }
/** مشكلة في مسودة التحويل (مفتاح نصي للواجهة) أو null. avail: المتاح (الكمية − المحجوز) لكل صنف في المخزن المرسل. */
export function draftProblem(fromId: number | null, toId: number | null, lines: readonly DraftLine[], avail: ReadonlyMap<number, number>): "from" | "to" | "same" | "empty" | "qty" | "dup" | "over" | null {
  if (!fromId) return "from";
  if (!toId) return "to";
  if (fromId === toId) return "same";
  const filled = lines.filter((l) => l.itemId !== "" || l.qty !== "");
  if (!filled.length) return "empty";
  const seen = new Set<string>();
  for (const l of filled) {
    if (l.itemId === "" || !(n3(l.qty) > 0)) return "qty";
    if (seen.has(l.itemId)) return "dup";
    seen.add(l.itemId);
    if (n3(l.qty) > (avail.get(Number(l.itemId)) ?? 0)) return "over";
  }
  return null;
}

export interface RecvDraft { lineId: number; received: string; reason: string }
/** استلام: النقص يحتاج سبب 3 حروف، والزيادة مرفوضة. */
export function recvProblem(lines: readonly TrLine[], drafts: readonly RecvDraft[]): "over" | "reason" | "bad" | null {
  for (const l of lines) {
    const d = drafts.find((x) => x.lineId === l.id);
    const r = d ? n3(d.received) : NaN;
    if (!d || !Number.isFinite(r) || r < 0 || d.received.trim() === "") return "bad";
    if (r > n3(l.qtySent)) return "over";
    if (r < n3(l.qtySent) && d.reason.trim().length < 3) return "reason";
  }
  return null;
}
export const reasonOk = (s: string): boolean => s.trim().length >= 3;
