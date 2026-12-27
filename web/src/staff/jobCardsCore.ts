/** T4-A: منطق كروت التشغيل (واجهة) — السيرفر هو الحَكَم، هنا بنمنع الغلط ونشرح الزر المقفول. */
export type CardStatus = "assigned" | "running" | "done" | "cancelled";
export interface JobCard {
  id: number; cardNumber: string; workflowOrderId: number; batchId: number; operationNo: number; operationName: string;
  machineId: number; workerId: number; shiftCode: string | null; plannedQty: string; goodQty: string; scrapQty: string; reworkQty: string;
  status: CardStatus; startedAt: string | null; endedAt: string | null; cancelReason: string | null;
  stoppageMinutes: number; openStoppageId: number | null; handedQty: string; shiftClosureId: number | null;
  workerName: string; workerCode: string; machineName: string; machineCode: string; batchNumber: string; orderNumber: string;
}
export interface MachineLite { id: number; code: string; name: string; workCenterId: number; status: string; calibrationDueDate: string | null; maintenanceDueDate: string | null }
export interface WorkerLite { id: number; code: string; name: string }
export interface OpLite { operationNo: number; name: string; workCenterId: number | null; machineId: number | null }

export const CARD_TONE: Record<CardStatus, "neutral" | "info" | "success" | "danger"> = { assigned: "neutral", running: "info", done: "success", cancelled: "danger" };
export const QTY_RE = /^\d+(\.\d{1,3})?$/;

export type MachineIssue = "inactive" | "status" | "calibration" | "maintenance" | null;
/** نفس بوابة السيرفر (jobCardsCore.startGateError) لعرض تحذير قبل الضغط؛ التواريخ YYYY-MM-DD. */
export function machineIssue(m: Pick<MachineLite, "status" | "calibrationDueDate" | "maintenanceDueDate">, today: string): MachineIssue {
  if (m.status !== "available") return "status";
  if (m.calibrationDueDate && m.calibrationDueDate < today) return "calibration";
  if (m.maintenanceDueDate && m.maintenanceDueDate < today) return "maintenance";
  return null;
}

export interface AssignForm { batchId: string; operationNo: string; operationName: string; machineId: string; workerId: string; shiftCode: string; plannedQty: string }
export type AssignError = "batch" | "operation" | "name" | "machine" | "worker" | "qty" | null;
export function assignError(f: AssignForm, hasRouting: boolean): AssignError {
  if (!f.batchId) return "batch";
  if (!/^\d+$/.test(f.operationNo.trim()) || Number(f.operationNo) < 1) return "operation";
  if (!hasRouting && f.operationName.trim().length < 2) return "name";
  if (!f.machineId) return "machine";
  if (!f.workerId) return "worker";
  if (!QTY_RE.test(f.plannedQty.trim()) || Number(f.plannedQty) <= 0) return "qty";
  return null;
}
export function assignPayload(f: AssignForm, hasRouting: boolean) {
  const name = f.operationName.trim();
  const shift = f.shiftCode.trim();
  return { batchId: Number(f.batchId), operationNo: Number(f.operationNo), ...(!hasRouting && name ? { operationName: name } : {}), machineId: Number(f.machineId), workerId: Number(f.workerId), plannedQty: f.plannedQty.trim(), ...(shift ? { shiftCode: shift } : {}) };
}

export interface FinishForm { goodQty: string; scrapQty: string; reworkQty: string; scrapReasonCode: string }
export type FinishError = "qty" | "empty" | "scrapReason" | null;
export function finishError(f: FinishForm): FinishError {
  const parts = [f.goodQty, f.scrapQty, f.reworkQty].map((s) => s.trim());
  if (parts.some((s) => s !== "" && !QTY_RE.test(s))) return "qty";
  if (parts.every((s) => s === "" || Number(s) === 0)) return "empty";
  if (Number(parts[1] || 0) > 0 && !f.scrapReasonCode.trim()) return "scrapReason";
  return null;
}
export function finishPayload(f: FinishForm) {
  const q = (s: string) => (s.trim() === "" ? "0" : s.trim());
  const code = f.scrapReasonCode.trim();
  return { goodQty: q(f.goodQty), scrapQty: q(f.scrapQty), reworkQty: q(f.reworkQty), ...(Number(q(f.scrapQty)) > 0 && code ? { scrapReasonCode: code } : {}) };
}

/** الدقائق الفعلية بين البداية والنهاية (للعرض)، أو null. */
export function elapsedMin(startedAt: string | null, endedAt: string | null): number | null {
  if (!startedAt || !endedAt) return null;
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  return ms >= 0 ? Math.round(ms / 60000) : null;
}
/** أزرار الكارت المتاحة (المشرف يقدر يلغي؛ العامل بحسابه يبدأ وينهي بس). */
export function cardActions(status: CardStatus, canManage: boolean, openStoppageId: number | null = null): { start: boolean; stop: boolean; resume: boolean; finish: boolean; cancel: boolean } {
  const running = status === "running";
  const stopped = running && (openStoppageId ?? null) !== null;
  // الإنهاء والإلغاء ممنوعين طول ما فيه توقف مفتوح (السيرفر بيفرضها برضه)
  return { start: status === "assigned", stop: running && !stopped, resume: stopped, finish: running && !stopped, cancel: canManage && (status === "assigned" || (running && !stopped)) };
}
/** وقت التشغيل الصافي = الفعلي − التوقف. */
export function netMin(elapsed: number | null, stopMin: number): number | null {
  return elapsed === null ? null : Math.max(0, elapsed - Math.max(0, stopMin));
}

export interface MyCards { active: JobCard[]; next: JobCard[]; handover: JobCard[]; recent: JobCard[] }
/** صفحة «شغلي»: الشغّال الأول، المتوزّع بالأقدم، «محتاج تسليم» (خلص وفيه سليم ما اتسلّمش)، وآخر 5 اتسلّموا. الملغي مش بيظهر. */
export function splitMyCards(cards: readonly JobCard[]): MyCards {
  const byIdAsc = (a: JobCard, b: JobCard) => a.id - b.id;
  const done = cards.filter((c) => c.status === "done");
  return {
    active: cards.filter((c) => c.status === "running").sort(byIdAsc),
    next: cards.filter((c) => c.status === "assigned").sort(byIdAsc),
    handover: done.filter(canHandover).sort(byIdAsc),
    recent: done.filter((c) => !canHandover(c)).sort((a, b) => b.id - a.id).slice(0, 5),
  };
}

type HandCard = Pick<JobCard, "goodQty" | "handedQty">;
const milli = (v: string) => Math.round(Number(v) * 1000);
/** المتبقي للتسليم (milli): السليم − اللي اتسلّم. */
export const handoverRemainingMilli = (c: HandCard): number => Math.max(0, milli(c.goodQty) - milli(c.handedQty));
export const handoverRemaining = (c: HandCard): string => (handoverRemainingMilli(c) / 1000).toFixed(3);
/** التسليم متاح: الكارت خلص، وردية ما اتقفلتش، وفيه سليم متبقي. */
export const canHandover = (c: HandCard & Pick<JobCard, "status" | "shiftClosureId">): boolean => c.status === "done" && c.shiftClosureId === null && handoverRemainingMilli(c) > 0;

export type HandoverFormError = "warehouse" | "qty" | "exceeds" | null;
export function handoverFormError(f: { warehouseId: string; qty: string }, remainingMilli: number): HandoverFormError {
  if (!f.warehouseId) return "warehouse";
  if (!QTY_RE.test(f.qty.trim()) || milli(f.qty) <= 0) return "qty";
  if (milli(f.qty) > remainingMilli) return "exceeds";
  return null;
}
export const handoverPayload = (f: { warehouseId: string; qty: string; notes: string }) => ({ warehouseId: Number(f.warehouseId), qty: f.qty.trim(), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}) });
