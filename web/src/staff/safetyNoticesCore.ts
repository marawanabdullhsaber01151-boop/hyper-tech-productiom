// إشعارات السلامة وتتبّع الدفعة (59): أنواع ومنطق نقي لشاشة الموظفين. الأرقام والحالات بتيجي محسوبة من السيرفر.
export const NOTICE_KINDS = ["recall", "safety", "info"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export type NoticeStatus = "draft" | "sent" | "closed";
export type RecipientState = "acknowledged" | "pending" | "overdue";
type Tone = "neutral" | "warn" | "danger" | "info" | "success";

export interface NoticeSummary {
  id: number; lot: string; kind: NoticeKind; title: string; status: NoticeStatus; createdAt: string; sentAt: string | null; ackHours: number;
  total: number; acknowledged: number; pending: number; overdue: number; pct: number;
}
export interface NoticePage { items: NoticeSummary[]; next: number | null }
export interface ManualOrder { orderNumber: string; customerName: string | null; customerPhone: string | null; productName: string }
export interface PreviewCompany { companyId: number; company: string; orderNumbers: string[] }
export interface Preview { lot: string; companies: PreviewCompany[]; manual: ManualOrder[]; held: string[]; totalOrders: number }
export interface RecipientRow {
  companyId: number; company: string; orderNumbers: string[]; state: RecipientState; notifiedAt: string; ackDueAt: string; ackedAt: string | null; ackedBy: string | null; taskId: number | null;
}
export interface NoticeDetail {
  id: number; lot: string; kind: NoticeKind; title: string; body: string; actionRequired: string | null; ackHours: number; status: NoticeStatus;
  createdAt: string; sentAt: string | null; closedAt: string | null; closeNote: string | null; manual: ManualOrder[]; recipients: RecipientRow[]; held: string[]; unnotified: number[];
}

export const KIND_TONE: Record<NoticeKind, Tone> = { recall: "danger", safety: "warn", info: "info" };
export const STATUS_TONE: Record<NoticeStatus, Tone> = { draft: "neutral", sent: "info", closed: "success" };
export const STATE_TONE: Record<RecipientState, Tone> = { acknowledged: "success", pending: "warn", overdue: "danger" };

export type FormProblem = "lot" | "title" | "body" | "action" | "hours";
export interface NoticeForm { lot: string; title: string; body: string; action: string; hours: string }

/** نفس حدود السيرفر (safetyCore): التشغيلة حتى 80، العنوان 3..150، النص 3..2000، الإجراء حتى 500، المهلة 1..168 (فاضية = من الإعدادات). */
export function noticeFormError(f: NoticeForm): FormProblem | null {
  const lot = f.lot.trim();
  if (!lot || lot.length > 80) return "lot";
  const title = f.title.trim();
  if (title.length < 3 || title.length > 150) return "title";
  const body = f.body.trim();
  if (body.length < 3 || body.length > 2000) return "body";
  if (f.action.trim().length > 500) return "action";
  const h = f.hours.trim();
  if (h !== "") {
    const n = Number(h);
    if (!Number.isInteger(n) || n < 1 || n > 168) return "hours";
  }
  return null;
}

/** صفحة جديدة + اللي اتحمّل بعدها من غير تكرار. */
export function mergeNotices(first: readonly NoticeSummary[], extra: readonly NoticeSummary[]): NoticeSummary[] {
  const seen = new Set(first.map((r) => r.id));
  return [...first, ...extra.filter((r) => !seen.has(r.id))];
}

/** اتصال يدوي لسه محتاج؟ أي أمر خرج لعميل من غير بوابة. */
export const needsManualCalls = (d: Pick<NoticeDetail, "manual">): boolean => d.manual.length > 0;
/** عملاء متأخرين في الإقرار (إشعار مُرسل بس). */
export const overdueCount = (d: Pick<NoticeDetail, "recipients" | "status">): number => (d.status === "sent" ? d.recipients.filter((r) => r.state === "overdue").length : 0);

/** فاصلة عربية بالـescape (مفيش حروف عربية ثابتة في ts/tsx). */
export const joinList = (xs: readonly string[]): string => xs.join("\u060C ");
