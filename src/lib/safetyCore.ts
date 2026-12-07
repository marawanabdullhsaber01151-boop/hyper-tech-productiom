/** @format */
// إشعارات السلامة وتتبّع الدفعة (الخطوة 59): قواعد نقية من غير قاعدة بيانات.
// المرجع: ISO 22005:2007 / ISO 22000 §8.9.5 (استدعاء المنتج Withdrawal/Recall: تحديد التشغيلة والعملاء المستلمين وإبلاغهم)،
// GS1 Lot/Batch traceability (one-step-back / one-step-forward)، وFDA 21 CFR 7 (إقرار الاستلام بتاع المستلم في الاستدعاء).

export const NOTICE_KINDS = ["recall", "safety", "info"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export const DEFAULT_ACK_HOURS = 24;
export const TITLE_MAX = 150;
export const BODY_MAX = 2000;
export const ACTION_MAX = 500;
export const LOT_MAX = 80;

/** نوع إشعار البوابة، ونوع المهمة والمصدر: ثابتين عشان الشاشات والصحة تلاقيهم. */
export const PORTAL_NOTICE_TYPE = "safety_notice";
export const TASK_KIND = "safety_ack_followup";
export const SOURCE_TYPE = "safety_notice";
export const FOLLOWUP_ROLE = "sales_manager";

/** أدوار الإدارة (إنشاء وإرسال وإقفال) وأدوار المشاهدة (إدارة + مدير المبيعات اللي بيتابع الإقرارات). */
export const SAFETY_MANAGE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "quality_engineer"] as const;
export const SAFETY_VIEW_ROLES = [...SAFETY_MANAGE_ROLES, "sales_manager"] as const;

/** حالات أمر الإنتاج: اللي خرج للعميل أو في طريقه، واللي اتلغى. الباقي لسه في المصنع. */
export const SHIPPED_STATUSES: readonly string[] = ["delivery_pending_customer", "delivered_customer", "closed"];
export const CANCELLED_STATUSES: readonly string[] = ["cancelled"];

export type NoticeProblem = "lot" | "kind" | "title" | "body" | "action" | "hours";
export interface NoticeInput { lot?: unknown; kind?: unknown; title?: unknown; body?: unknown; actionRequired?: unknown; ackHours?: unknown }
export interface CleanNotice { lot: string; kind: NoticeKind; title: string; body: string; actionRequired: string | null; ackHours: number | null }

export const PROBLEM_TEXT: Record<NoticeProblem, string> = {
  lot: "رقم التشغيلة مطلوب (حتى 80 حرف)",
  kind: "نوع الإشعار غير صحيح",
  title: `العنوان من 3 لـ ${TITLE_MAX} حرف`,
  body: `نص الإشعار من 3 لـ ${BODY_MAX} حرف`,
  action: `الإجراء المطلوب حتى ${ACTION_MAX} حرف`,
  hours: "مهلة الإقرار من 1 لـ 168 ساعة",
};

const isKind = (x: unknown): x is NoticeKind => typeof x === "string" && (NOTICE_KINDS as readonly string[]).includes(x);
const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");

/** رقم التشغيلة بيتقارن من غير حساسية لحالة الحروف ولا مسافات الأطراف (نفس فهرس القاعدة). */
export const normalizeLot = (lot: string): string => lot.trim().toUpperCase();

export function cleanNotice(input: NoticeInput): { ok: true; value: CleanNotice } | { ok: false; problem: NoticeProblem } {
  const lot = str(input.lot);
  if (!lot || lot.length > LOT_MAX) return { ok: false, problem: "lot" };
  if (!isKind(input.kind)) return { ok: false, problem: "kind" };
  const title = str(input.title);
  if (title.length < 3 || title.length > TITLE_MAX) return { ok: false, problem: "title" };
  const body = str(input.body);
  if (body.length < 3 || body.length > BODY_MAX) return { ok: false, problem: "body" };
  const action = str(input.actionRequired);
  if (action.length > ACTION_MAX) return { ok: false, problem: "action" };
  let ackHours: number | null = null;
  if (input.ackHours !== undefined && input.ackHours !== null && input.ackHours !== "") {
    const n = Number(input.ackHours);
    if (!Number.isInteger(n) || n < 1 || n > 168) return { ok: false, problem: "hours" };
    ackHours = n;
  }
  return { ok: true, value: { lot, kind: input.kind, title, body, actionRequired: action === "" ? null : action, ackHours } };
}

/** مهلة الإقرار من الإعدادات: 1..168 ساعة، وإلا الافتراضي. */
export function ackHoursFrom(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 168 ? n : DEFAULT_ACK_HOURS;
}
export const ackDueAt = (now: Date, hours: number): Date => new Date(now.getTime() + hours * 3_600_000);

export interface TraceOrder {
  orderId: number; orderNumber: string; portalCustomerId: number | null; customerName: string | null; customerPhone: string | null;
  productName: string; qty: string; unit: string; status: string;
}
export interface ManualOrder { orderNumber: string; customerName: string | null; customerPhone: string | null; productName: string }
export interface AffectedGroup { companyId: number; orderNumbers: string[] }
export interface Affected {
  /** عملاء البوابة اللي اتسلّم لهم (أو في الطريق): بيوصلهم الإشعار. */
  companies: AffectedGroup[];
  /** أوامر خرجت لعميل مش على البوابة: اتصال يدوي. */
  manual: ManualOrder[];
  /** أوامر من نفس التشغيلة لسه في المصنع: لازم تتوقف/تتحجز. */
  held: string[];
  totalOrders: number;
}

/** تصنيف أوامر التشغيلة: بوابة / يدوي / لسه في المصنع. الملغي بيتتجاهل. الترتيب ثابت (رقم الشركة ثم رقم الأمر). */
export function classifyOrders(rows: readonly TraceOrder[]): Affected {
  const seen = new Set<number>();
  const byCompany = new Map<number, Set<string>>();
  const manual: ManualOrder[] = [];
  const held: string[] = [];
  for (const r of rows) {
    if (seen.has(r.orderId)) continue;
    seen.add(r.orderId);
    if (CANCELLED_STATUSES.includes(r.status)) continue;
    if (!SHIPPED_STATUSES.includes(r.status)) { held.push(r.orderNumber); continue; }
    if (r.portalCustomerId === null) { manual.push({ orderNumber: r.orderNumber, customerName: r.customerName, customerPhone: r.customerPhone, productName: r.productName }); continue; }
    const set = byCompany.get(r.portalCustomerId) ?? new Set<string>();
    set.add(r.orderNumber);
    byCompany.set(r.portalCustomerId, set);
  }
  const companies = [...byCompany.entries()].sort((a, b) => a[0] - b[0]).map(([companyId, s]) => ({ companyId, orderNumbers: [...s].sort() }));
  manual.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
  held.sort();
  return { companies, manual, held, totalOrders: companies.reduce((n, c) => n + c.orderNumbers.length, 0) + manual.length + held.length };
}

export type RecipientState = "acknowledged" | "pending" | "overdue";
export function recipientState(status: string, dueAt: Date | null, now: Date): RecipientState {
  if (status === "acknowledged") return "acknowledged";
  return dueAt !== null && dueAt.getTime() < now.getTime() ? "overdue" : "pending";
}

export interface Progress { total: number; acknowledged: number; pending: number; overdue: number; pct: number }
export function progressOf(rows: ReadonlyArray<{ status: string; dueAt: Date | null }>, now: Date): Progress {
  let acknowledged = 0, overdue = 0;
  for (const r of rows) {
    const s = recipientState(r.status, r.dueAt, now);
    if (s === "acknowledged") acknowledged += 1;
    else if (s === "overdue") overdue += 1;
  }
  const total = rows.length;
  return { total, acknowledged, pending: total - acknowledged - overdue, overdue, pct: total === 0 ? 0 : Math.round((acknowledged / total) * 100) };
}

export const KIND_LABEL: Record<NoticeKind, string> = { recall: "استدعاء منتج", safety: "تنبيه سلامة", info: "إشعار معلومات" };

/** نص الإشعار اللي بيوصل العميل (داخل البوابة وعلى القنوات الخارجية). */
export function portalNoticeText(n: { kind: NoticeKind; title: string; body: string; actionRequired: string | null; lot: string; orderNumbers: readonly string[]; hours: number }): { title: string; body: string } {
  const lines = [n.body, `التشغيلة: ${n.lot}`, `طلباتك المتأثرة: ${n.orderNumbers.join("، ")}`];
  if (n.actionRequired) lines.push(`المطلوب منك: ${n.actionRequired}`);
  lines.push(`من فضلك أقرّ بالاستلام من البوابة خلال ${n.hours} ساعة.`);
  return { title: `${KIND_LABEL[n.kind]}: ${n.title}`.slice(0, 300), body: lines.join("\n") };
}

export function followupTaskText(n: { kind: NoticeKind; title: string; lot: string; company: string; orderNumbers: readonly string[]; hours: number }): { title: string; description: string } {
  return {
    title: `متابعة إقرار «${n.company}» على ${KIND_LABEL[n.kind]} (${n.lot})`,
    description: `${n.title}\nالتشغيلة: ${n.lot}\nالطلبات: ${n.orderNumbers.join("، ")}\nلو العميل ما أقرّش بالاستلام من البوابة خلال ${n.hours} ساعة، اتصل بيه وسجّل النتيجة هنا. الاستدعاء بيتقفل بالإقرار.`,
  };
}

/** الاستدعاء والتنبيه عاجل، والمعلومات عادي. */
export const taskPriority = (kind: NoticeKind): "urgent" | "high" | "normal" => (kind === "recall" ? "urgent" : kind === "safety" ? "high" : "normal");

/**
 * أدوار الأرضية (مدير الإنتاج، مهندس الجودة...) بتتحجب عنها هوية العملاء في أوامر الإنتاج (fieldMasking). نفس القاعدة هنا:
 * بتشوف التشغيلة وعدد العملاء والأوامر والحالة، من غير اسم العميل ولا تليفونه ولا اسم اللي أقرّ.
 */
export const maskedCompany = (index: number): string => `عميل ${index + 1}`;

export function maskManual<T extends { customerName: string | null; customerPhone: string | null }>(rows: readonly T[], masked: boolean): T[] {
  return rows.map((r) => (masked ? { ...r, customerName: null, customerPhone: null } : r));
}

export function maskCompanies<T extends { company: string }>(rows: readonly T[], masked: boolean): T[] {
  return rows.map((r, i) => (masked ? { ...r, company: maskedCompany(i) } : r));
}
