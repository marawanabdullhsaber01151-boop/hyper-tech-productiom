/** @format */
// تقييم الطلب بعد التسليم والشكاوى (الخطوة 58): قواعد نقية من غير قاعدة بيانات.
// المرجع: ISO 10002:2018 (معالجة الشكاوى: استلام، إقرار، تقييم، رد في مهلة معلنة) وفكرة الإقرار السريع (acknowledge) فيها.

export const STARS = [1, 2, 3, 4, 5] as const;
export const REASONS = ["late", "damaged", "quantity", "quality", "packaging", "service"] as const;
export type Reason = (typeof REASONS)[number];
export const COMMENT_MAX = 1000;

export const DEFAULT_LOW_STARS = 3;
export const DEFAULT_REPLY_HOURS = 24;
/** نوع المهمة في human_tasks ونوع المصدر: ثابتين عشان الشاشات والصحة تلاقيهم. */
export const TASK_KIND = "complaint_callback";
export const SOURCE_TYPE = "order_feedback";
/** الدور المسؤول عن الاتصال أول مرة، والتصعيد الافتراضي للمدير التنفيذي (من المهام البشرية). */
export const CALLBACK_ROLE = "sales_manager";
/** حالات أمر الإنتاج اللي معناها «اتسلّم للعميل». */
export const DELIVERED_STATUSES: readonly string[] = ["delivered_customer", "closed"];

/** الأدوار اللي بتشوف شاشة التقييمات والشكاوى. */
export const FEEDBACK_VIEW_ROLES = ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"] as const;

export type FeedbackProblem = "bad_stars" | "bad_reason" | "too_many_reasons" | "comment_too_long" | "low_needs_detail";
export interface FeedbackInput { stars?: unknown; reasons?: unknown; comment?: unknown }
export interface CleanFeedback { stars: number; reasons: Reason[]; comment: string | null }

const isReason = (x: unknown): x is Reason => typeof x === "string" && (REASONS as readonly string[]).includes(x);

/** تنضيف وتحقق. التقييم المنخفض لازم يبقى فيه سبب أو تعليق (عشان اللي هيتصل يعرف يتصل بخصوص إيه). */
export function cleanFeedback(input: FeedbackInput, lowStars: number): { ok: true; value: CleanFeedback } | { ok: false; problem: FeedbackProblem } {
  const stars = Number(input.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { ok: false, problem: "bad_stars" };
  const rawReasons = input.reasons === undefined || input.reasons === null ? [] : input.reasons;
  if (!Array.isArray(rawReasons) || !rawReasons.every(isReason)) return { ok: false, problem: "bad_reason" };
  const reasons = [...new Set(rawReasons)] as Reason[];
  if (reasons.length > REASONS.length) return { ok: false, problem: "too_many_reasons" };
  const text = typeof input.comment === "string" ? input.comment.trim() : "";
  if (text.length > COMMENT_MAX) return { ok: false, problem: "comment_too_long" };
  const comment = text === "" ? null : text;
  if (isLow(stars, lowStars) && reasons.length === 0 && comment === null) return { ok: false, problem: "low_needs_detail" };
  return { ok: true, value: { stars, reasons, comment } };
}

export const isLow = (stars: number, lowStars: number): boolean => stars <= lowStars;

/** الحد من الإعدادات: عدد صحيح 1..4 (5 معناها كل التقييمات شكاوى فمرفوضة)، وإلا الافتراضي. */
export function lowStarsFrom(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : DEFAULT_LOW_STARS;
}
/** مهلة الرد بالساعات: 1..168، وإلا الافتراضي. */
export function replyHoursFrom(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 168 ? n : DEFAULT_REPLY_HOURS;
}
export const dueAtFrom = (now: Date, hours: number): Date => new Date(now.getTime() + hours * 3_600_000);

/** أول نجمة: 1 نجمة = عاجل، 2–حد = عالي. */
export const taskPriority = (stars: number): "urgent" | "high" => (stars <= 1 ? "urgent" : "high");

export type Eligibility = "ok" | "no_items" | "not_delivered";
/** الإرسالية تتقيّم لما فيها صنف واحد على الأقل مش ملغي وكل غير الملغي اتسلّم. */
export function eligibility(itemStatuses: readonly string[]): Eligibility {
  const live = itemStatuses.filter((s) => s !== "cancelled");
  if (live.length === 0) return "no_items";
  return live.every((s) => DELIVERED_STATUSES.includes(s)) ? "ok" : "not_delivered";
}

/** العضو يقيّم الإرسالية لو بيشوف طلبات الشركة كلها، أو هو اللي بعتها (أي صنف فيها). */
export function memberMayRate(opts: { canViewCompany: boolean; canViewOwn: boolean; memberId: number; submitters: ReadonlyArray<number | null> }): boolean {
  if (opts.canViewCompany) return true;
  return opts.canViewOwn && opts.submitters.some((s) => s === opts.memberId);
}

export type FollowupState = "none" | "waiting" | "overdue" | "in_progress" | "done" | "cancelled";
/** حالة المتابعة بتتحسب من المهمة (مفيش حالة متخزنة). تقييم مش منخفض = none. */
export function followupState(isLowRating: boolean, task: { status: string; dueAt: Date | string | null } | null, now: Date): FollowupState {
  if (!isLowRating) return "none";
  if (!task) return "waiting";
  if (task.status === "done") return "done";
  if (task.status === "cancelled") return "cancelled";
  const late = task.dueAt !== null && new Date(task.dueAt).getTime() < now.getTime();
  if (late) return "overdue";
  return task.status === "in_progress" ? "in_progress" : "waiting";
}

export interface FeedbackSummary { count: number; average: number | null; low: number; distribution: Record<1 | 2 | 3 | 4 | 5, number> }
export function summarize(stars: readonly number[], lowStars: number): FeedbackSummary {
  const distribution: FeedbackSummary["distribution"] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let sum = 0;
  let low = 0;
  for (const s of stars) {
    if (!Number.isInteger(s) || s < 1 || s > 5) continue;
    distribution[s as 1 | 2 | 3 | 4 | 5] += 1;
    sum += s;
    if (isLow(s, lowStars)) low += 1;
  }
  const count = stars.filter((s) => Number.isInteger(s) && s >= 1 && s <= 5).length;
  return { count, average: count ? Math.round((sum / count) * 10) / 10 : null, low, distribution };
}

export const PROBLEM_TEXT: Record<FeedbackProblem, string> = {
  bad_stars: "التقييم لازم يكون من 1 لـ 5 نجوم",
  bad_reason: "سبب التقييم غير معروف",
  too_many_reasons: "أسباب التقييم أكتر من اللازم",
  comment_too_long: `التعليق أطول من ${COMMENT_MAX} حرف`,
  low_needs_detail: "ساعدنا نفهم: اختار سبب أو اكتب تعليق قصير",
};

export const REASON_LABELS: Record<Reason, string> = {
  late: "تأخير في التسليم",
  damaged: "بضاعة تالفة",
  quantity: "كمية ناقصة أو غلط",
  quality: "جودة المنتج",
  packaging: "التغليف",
  service: "التعامل والخدمة",
};

/** نص المهمة اللي بتتفتح للاتصال بالعميل (عنوان ووصف). */
export function callbackTaskText(o: { batchRef: string; company: string; rater: string; phone: string | null; stars: number; reasons: readonly Reason[]; comment: string | null; hours: number }): { title: string; description: string } {
  const lines = [
    `العميل: ${o.company}`,
    `اللي قيّم: ${o.rater}${o.phone ? ` — ${o.phone}` : ""}`,
    `التقييم: ${o.stars} من 5`,
    o.reasons.length ? `الأسباب: ${o.reasons.map((r) => REASON_LABELS[r]).join("، ")}` : null,
    o.comment ? `تعليقه: ${o.comment}` : null,
    `المطلوب: اتصل بالعميل خلال ${o.hours} ساعة، اسمع المشكلة، وسجّل النتيجة هنا.`,
  ].filter((x): x is string => x !== null);
  return { title: `اتصل بالعميل ${o.company} بخصوص طلب ${o.batchRef} (${o.stars} نجوم)`, description: lines.join("\n") };
}
