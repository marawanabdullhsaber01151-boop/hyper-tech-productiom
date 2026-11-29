import type { WhKind } from "./warehousesCore";

/** منطق صفحة الجرد والتسويات (نقي). السيرفر هو اللي بيحكم؛ ده للتنبيه المبكر وعرض الفروق. */
export type CountStatus = "open" | "submitted" | "approved" | "rejected" | "cancelled";
export type Level = "none" | "manager" | "top";
export interface CountRow {
  id: number; number: string | null; status: CountStatus; abcClass: "A" | "B" | "C" | null; notes: string | null; totalDiffValue: string | null; approvalLevel: Level | null;
  decisionNote: string | null; createdAt: string; submittedAt: string | null; decidedAt: string | null; warehouseId: number; warehouseName: string; warehouseKind: WhKind; lines: number; awaitingMe: boolean;
}
export interface CountLine { id: number; itemId: number; itemName: string; unit: string | null; abcClass: "A" | "B" | "C" | null; systemQty: string; countedQty: string | null; unitCost: string | null; diffReason: string | null }
export interface CountDetail extends Omit<CountRow, "lines" | "awaitingMe"> { canSeeValue: boolean; threshold: number | null; lines: CountLine[]; canCount: boolean; canDecide: boolean; canCancel: boolean }

export const COUNT_TONE = { open: "info", submitted: "warn", approved: "success", rejected: "danger", cancelled: "neutral" } as const;

export const n3 = (v: string | number | null | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x * 1000) / 1000 : 0;
};

export interface Draft { counted: string; reason: string }
/** الفرق = المعدود − رصيد النظام (null لو لسه مش معدود). */
export function diffOf(l: CountLine, d: Draft | undefined): number | null {
  const c = d ? d.counted : l.countedQty ?? "";
  if (c.trim() === "") return null;
  const q = Number(c);
  if (!Number.isFinite(q)) return null;
  return Math.round((q - n3(l.systemQty)) * 1000) / 1000;
}

export type SubmitProblem = "uncounted" | "bad" | "reason";
/** مشكلة قبل التسليم: سطر مش معدود، كمية غلط، أو فرق من غير سبب (3 حروف). */
export function submitProblem(lines: readonly CountLine[], drafts: ReadonlyMap<number, Draft>): SubmitProblem | null {
  for (const l of lines) {
    const d = drafts.get(l.id);
    const raw = d ? d.counted : l.countedQty ?? "";
    if (raw.trim() === "") return "uncounted";
    const q = Number(raw);
    if (!Number.isFinite(q) || q < 0 || Math.abs(q * 1000 - Math.round(q * 1000)) > 1e-6) return "bad";
    const diff = diffOf(l, d);
    const reason = (d ? d.reason : l.diffReason ?? "").trim();
    if (diff !== null && diff !== 0 && reason.length < 3) return "reason";
  }
  return null;
}

export interface Tally { counted: number; total: number; diffs: number }
export function tally(lines: readonly CountLine[], drafts: ReadonlyMap<number, Draft>): Tally {
  let counted = 0;
  let diffs = 0;
  for (const l of lines) {
    const d = diffOf(l, drafts.get(l.id));
    if (d !== null) { counted++; if (d !== 0) diffs++; }
  }
  return { counted, total: lines.length, diffs };
}

/** قيمة الفرق التقديرية (بالجنيه) للمعروض لمن يشوف التكلفة. */
export function estimatedValue(lines: readonly CountLine[], drafts: ReadonlyMap<number, Draft>): number {
  let v = 0;
  for (const l of lines) {
    const d = diffOf(l, drafts.get(l.id));
    if (d !== null) v += Math.abs(d) * Number(l.unitCost ?? 0);
  }
  return Math.round(v * 100) / 100;
}

export const ABC_ORDER = ["A", "B", "C"] as const;
export const reasonOk = (s: string): boolean => s.trim().length >= 3;
