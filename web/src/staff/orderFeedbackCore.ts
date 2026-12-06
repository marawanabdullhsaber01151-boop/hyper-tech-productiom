// شاشة شكاوى وتقييمات العملاء (58): أنواع ومنطق نقي. حالة المتابعة بتيجي محسوبة من السيرفر (من المهمة المربوطة).
export type Followup = "none" | "waiting" | "overdue" | "in_progress" | "done" | "cancelled";
export type FeedbackReason = "late" | "damaged" | "quantity" | "quality" | "packaging" | "service";

export interface FeedbackRow {
  id: number;
  batchRef: string;
  companyId: number;
  company: string;
  ratedBy: string;
  stars: number;
  reasons: FeedbackReason[];
  comment: string | null;
  isLow: boolean;
  createdAt: string;
  taskId: number | null;
  followup: Followup;
  dueAt: string | null;
  resultNote: string | null;
}
export interface FeedbackSummary { count: number; average: number | null; low: number; distribution: Record<"1" | "2" | "3" | "4" | "5", number> }
export interface FeedbackPage { items: FeedbackRow[]; next: number | null; summary: FeedbackSummary; lowStars: number; replyHours: number }

export const FOLLOWUP_TONE: Record<Followup, "neutral" | "warn" | "danger" | "info" | "success"> = {
  none: "neutral", waiting: "warn", overdue: "danger", in_progress: "info", done: "success", cancelled: "neutral",
};

/** أحدث صفحة + الصفحات اللي اتحمّلت بعدها، من غير تكرار (لو الصفحة الأولى اتحدّثت). */
export function mergeFeedback(first: readonly FeedbackRow[], extra: readonly FeedbackRow[]): FeedbackRow[] {
  const seen = new Set(first.map((r) => r.id));
  return [...first, ...extra.filter((r) => !seen.has(r.id))];
}

/** نسبة عمود التوزيع من أكبر عمود (1..100)، والصفر يفضل صفر. */
export function barPct(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(4, Math.round((count / max) * 100));
}

export const FEEDBACK_REASONS: readonly FeedbackReason[] = ["late", "damaged", "quantity", "quality", "packaging", "service"];
