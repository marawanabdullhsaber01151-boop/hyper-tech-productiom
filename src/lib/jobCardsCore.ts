/**
 * T4-A (ADR 0086): منطق كارت التشغيل الصافي — انتقالات الحالة، بوابة بدء الماكينة، والصلاحية على الكارت.
 * الكميات نصوص بثلاث منازل وبتتقارن بـBigInt (milli) بدون float.
 */
export type JobCardStatus = "assigned" | "running" | "done" | "cancelled";

export const JOB_CARD_TRANSITIONS: Record<JobCardStatus, readonly JobCardStatus[]> = {
  assigned: ["running", "cancelled"],
  running: ["done", "cancelled"],
  done: [],
  cancelled: [],
};
export const canTransition = (from: JobCardStatus, to: JobCardStatus): boolean => JOB_CARD_TRANSITIONS[from].includes(to);

export interface MachineGateInput {
  active: boolean;
  status: string;
  calibrationDueDate: string | null;
  maintenanceDueDate: string | null;
}
export type StartGateCode = "MACHINE_INACTIVE" | "MACHINE_NOT_AVAILABLE" | "MACHINE_CALIBRATION_OVERDUE" | "MACHINE_MAINTENANCE_OVERDUE" | "TOOLS_NOT_CHECKED";

/**
 * بوابة بدء الشغل على ماكينة: لازم تكون مفعّلة ومتاحة، معايرتها وصيانتها مش متأخرة (استحقاق اليوم نفسه مقبول)،
 * والعامل يؤكد فحص الأدوات. التواريخ YYYY-MM-DD فمقارنة النص كافية.
 */
export function startGateError(m: MachineGateInput, toolsChecked: boolean, today: string): { code: StartGateCode; message: string } | null {
  if (!m.active) return { code: "MACHINE_INACTIVE", message: "الماكينة موقوفة" };
  if (m.status !== "available") return { code: "MACHINE_NOT_AVAILABLE", message: "الماكينة مش متاحة دلوقتي (صيانة أو عطل) — غيّر الحالة الأول" };
  if (m.calibrationDueDate && m.calibrationDueDate < today) return { code: "MACHINE_CALIBRATION_OVERDUE", message: `معايرة الماكينة متأخرة (كانت مستحقة ${m.calibrationDueDate})` };
  if (m.maintenanceDueDate && m.maintenanceDueDate < today) return { code: "MACHINE_MAINTENANCE_OVERDUE", message: `صيانة الماكينة متأخرة (كانت مستحقة ${m.maintenanceDueDate})` };
  if (!toolsChecked) return { code: "TOOLS_NOT_CHECKED", message: "أكّد فحص أدوات الماكينة قبل البدء" };
  return null;
}

const MILLI = /^(\d+)(?:\.(\d{1,3}))?$/;
const milli = (s: string): bigint | null => {
  const m = MILLI.exec(s.trim());
  return m ? BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0") || "0") : null;
};
export type FinishError = "QTY_INVALID" | "QTY_EMPTY" | "SCRAP_REASON_REQUIRED";
/** نهاية الكارت: كميات صالحة، واحدة منها على الأقل > 0، والهالك لازم له سبب. */
export function finishQtyError(q: { goodQty: string; scrapQty: string; reworkQty: string; scrapReasonCode?: string | null }): FinishError | null {
  const parts = [q.goodQty, q.scrapQty, q.reworkQty].map(milli);
  if (parts.some((p) => p === null)) return "QTY_INVALID";
  if (parts.every((p) => p === 0n)) return "QTY_EMPTY";
  if (parts[1]! > 0n && !(q.scrapReasonCode ?? "").trim()) return "SCRAP_REASON_REQUIRED";
  return null;
}

/**
 * مين يقدر يتصرف في الكارت: المشرف (إجراء productionWorkflow.execute) على أي كارت،
 * والعامل المربوط بحساب (jobCards.own) على كروته هو بس.
 */
export function canActOnCard(a: { canManage: boolean; canOwn: boolean; actorUserId: number }, workerUserId: number | null): boolean {
  if (a.canManage) return true;
  return a.canOwn && workerUserId !== null && workerUserId === a.actorUserId;
}

/** الدقائق الفعلية بين البداية والنهاية (للعرض). */
export function elapsedMinutes(startedAt: Date | string | null, endedAt: Date | string | null): number | null {
  if (!startedAt || !endedAt) return null;
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  return ms >= 0 ? Math.round(ms / 60000) : null;
}

/**
 * توقف الماكينة على الكارت (T4-B): الكارت لازم يكون «شغّال»، وماينفعش توقف مفتوح على الكارت أو الماكينة.
 * وإنهاء/إلغاء الكارت ممنوع طول ما فيه توقف مفتوح عليه (لازم يتقفل بالاستئناف الأول عشان الدقايق تتحسب صح).
 */
export type StoppageGateCode = "JOB_CARD_STATE" | "STOPPAGE_ALREADY_OPEN";
export function stoppageStartError(status: JobCardStatus, cardHasOpenStoppage: boolean): { code: StoppageGateCode; message: string } | null {
  if (status !== "running") return { code: "JOB_CARD_STATE", message: "التوقف بيتسجّل على كارت «شغّال» بس" };
  if (cardHasOpenStoppage) return { code: "STOPPAGE_ALREADY_OPEN", message: "فيه توقف مفتوح على الكارت ده — استأنف الأول" };
  return null;
}
export function openStoppageBlocksClose(cardHasOpenStoppage: boolean): { code: "STOPPAGE_OPEN"; message: string } | null {
  return cardHasOpenStoppage ? { code: "STOPPAGE_OPEN", message: "فيه توقف مفتوح على الكارت — استأنف الشغل الأول" } : null;
}
/** وقت التشغيل الصافي = الوقت الفعلي − دقايق التوقف (مايقلش عن صفر). */
export function netRunMinutes(elapsed: number | null, stoppageMinutes: number): number | null {
  return elapsed === null ? null : Math.max(0, elapsed - Math.max(0, stoppageMinutes));
}
