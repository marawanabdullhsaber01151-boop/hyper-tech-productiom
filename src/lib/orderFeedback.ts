/** @format */
// تقييم الطلب بعد التسليم (الخطوة 58). submitFeedback بتتنادى جوه معاملة المتصل: التقييم + مهمة الاتصال (لو منخفض) + سجل المراجعة بيتحفظوا مع بعض أو مايتحفظوش.
// القفل: صفوف أوامر الإرسالية (for update) بترتّب أي تقييمين متزامنين، والـUNIQUE على batch_ref هو الحَكَم النهائي.
import { sql } from "drizzle-orm";
import { writePortalAudit } from "./portalAudit";
import { createTask } from "./humanTasks";
import {
  CALLBACK_ROLE, PROBLEM_TEXT, SOURCE_TYPE, TASK_KIND, callbackTaskText, cleanFeedback, dueAtFrom, eligibility, followupState, isLow, lowStarsFrom,
  memberMayRate, replyHoursFrom, taskPriority, type FeedbackInput, type FollowupState, type Reason,
} from "./feedbackCore";
import { loadSettingValues } from "./settingsStore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;
type Row = Record<string, string | number | boolean | null | string[]>;
const rowsOf = (r: unknown): Row[] => (r as { rows: Row[] }).rows;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export interface RaterCtx { companyId: number; memberId: number; userId: number; canViewCompany: boolean; canViewOwn: boolean; ip?: string | null; userAgent?: string | null }

/** نفس تعريف الإرسالية في «طلباتي»: مرجع البيع، وإلا رقم الأمر. */
const BATCH_EXPR = sql`COALESCE(NULLIF(sales_order_ref, ''), order_number)`;

export async function submitFeedback(tx: Exec, ctx: RaterCtx, batchRef: string, input: FeedbackInput) {
  const settings = await loadSettingValues(tx);
  const lowStars = lowStarsFrom(settings["feedback.low_stars"]);
  const hours = replyHoursFrom(settings["feedback.reply_hours"]);
  const cleaned = cleanFeedback(input, lowStars);
  if (!cleaned.ok) throw fail(422, PROBLEM_TEXT[cleaned.problem]);
  const v = cleaned.value;

  const orders = rowsOf(await tx.execute(sql`
    select id, workflow_status as status, submitted_by_member_id as "submittedBy"
    from production_workflow_orders
    where portal_customer_id = ${ctx.companyId} and ${BATCH_EXPR} = ${batchRef}
    for update`));
  if (orders.length === 0) throw fail(404, "الطلب مش موجود");
  if (!memberMayRate({ canViewCompany: ctx.canViewCompany, canViewOwn: ctx.canViewOwn, memberId: ctx.memberId, submitters: orders.map((o) => (o.submittedBy === null ? null : Number(o.submittedBy))) })) throw fail(404, "الطلب مش موجود");
  const el = eligibility(orders.map((o) => String(o.status)));
  if (el === "no_items") throw fail(409, "الطلب ده اتلغى بالكامل ومينفعش يتقيّم");
  if (el === "not_delivered") throw fail(409, "تقدر تقيّم الطلب بعد ما كل أصنافه تتسلّم");

  const who = rowsOf(await tx.execute(sql`
    select u.full_name as name, u.phone as phone, c.company_name as company
    from portal_users u, portal_customers c where u.id = ${ctx.userId} and c.id = ${ctx.companyId}`))[0];
  if (!who) throw fail(401, "غير مصرح");

  const ins = rowsOf(await tx.execute(sql`
    insert into order_feedback (batch_ref, company_id, member_id, rated_by_name, stars, reasons, comment, is_low)
    values (${batchRef}, ${ctx.companyId}, ${ctx.memberId}, ${String(who.name)}, ${v.stars}, ${sql`ARRAY[${sql.join(v.reasons.map((r) => sql`${r}`), sql`, `)}]::text[]`}, ${v.comment}, ${isLow(v.stars, lowStars)})
    on conflict (batch_ref) do nothing
    returning id`))[0];
  if (!ins) throw fail(409, "الطلب ده اتقيّم قبل كده");
  const id = Number(ins.id);

  let taskId: number | null = null;
  if (isLow(v.stars, lowStars)) {
    const text = callbackTaskText({ batchRef, company: String(who.company), rater: String(who.name), phone: who.phone === null ? null : String(who.phone), stars: v.stars, reasons: v.reasons, comment: v.comment, hours });
    const { task } = await createTask(
      { kind: TASK_KIND, title: text.title, description: text.description, priority: taskPriority(v.stars), assigneeRole: CALLBACK_ROLE, dueAt: dueAtFrom(new Date(), hours), sourceType: SOURCE_TYPE, sourceId: id, dedupeKey: `feedback:${batchRef}` },
      null, undefined, tx,
    );
    taskId = task.id;
    await tx.execute(sql`update order_feedback set task_id = ${taskId} where id = ${id}`);
  }
  await writePortalAudit(tx, { companyId: ctx.companyId, actorMemberId: ctx.memberId, actorLabel: String(who.name), action: "order.feedback", targetType: "order_feedback", targetId: id, after: { batchRef, stars: v.stars, reasons: v.reasons, followupTask: taskId }, ip: ctx.ip, userAgent: ctx.userAgent });
  return { id, stars: v.stars, isLow: isLow(v.stars, lowStars), taskId, replyHours: hours };
}

export interface FeedbackRow {
  id: number; batchRef: string; companyId: number; company: string; ratedBy: string; stars: number; reasons: Reason[]; comment: string | null;
  isLow: boolean; createdAt: string; taskId: number | null; followup: FollowupState; dueAt: string | null; resultNote: string | null;
}

/** قايمة التقييمات للموظفين (الأحدث أولًا). المتابعة بتتحسب من المهمة المربوطة. */
export async function listFeedback(exec: Exec, o: { onlyLow?: boolean; limit: number; before: number | null }): Promise<{ items: FeedbackRow[]; next: number | null; stars: number[] }> {
  const conds = [o.onlyLow ? sql`f.is_low` : null, o.before ? sql`f.id < ${o.before}` : null].filter((x): x is ReturnType<typeof sql> => x !== null);
  const where = conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
  const res = rowsOf(await exec.execute(sql`
    select f.id, f.batch_ref as "batchRef", f.company_id as "companyId", c.company_name as company, f.rated_by_name as "ratedBy", f.stars, f.reasons, f.comment,
           f.is_low as "isLow", f.created_at as "createdAt", f.task_id as "taskId", t.status as "taskStatus", t.due_at as "dueAt", t.result_note as "resultNote"
    from order_feedback f join portal_customers c on c.id = f.company_id left join human_tasks t on t.id = f.task_id
    ${where} order by f.id desc limit ${o.limit + 1}`));
  const page = res.slice(0, o.limit);
  const now = new Date();
  const items = page.map((r): FeedbackRow => ({
    id: Number(r.id), batchRef: String(r.batchRef), companyId: Number(r.companyId), company: String(r.company), ratedBy: String(r.ratedBy), stars: Number(r.stars),
    reasons: (r.reasons as Reason[]) ?? [], comment: (r.comment as string | null) ?? null, isLow: Boolean(r.isLow), createdAt: new Date(String(r.createdAt)).toISOString(),
    taskId: r.taskId === null ? null : Number(r.taskId),
    followup: followupState(Boolean(r.isLow), r.taskId === null ? null : { status: String(r.taskStatus), dueAt: r.dueAt === null ? null : new Date(String(r.dueAt)) }, now),
    dueAt: r.dueAt === null ? null : new Date(String(r.dueAt)).toISOString(), resultNote: (r.resultNote as string | null) ?? null,
  }));
  const all = rowsOf(await exec.execute(sql`select stars from order_feedback`)).map((r) => Number(r.stars));
  return { items, next: res.length > o.limit ? Number(page[page.length - 1]!.id) : null, stars: all };
}

/** تقييم إرسالية واحدة لشاشة العميل (أو null). */
export async function feedbackOf(exec: Exec, companyId: number, batchRefs: string[]): Promise<Map<string, { stars: number; comment: string | null; createdAt: string }>> {
  if (!batchRefs.length) return new Map();
  const r = rowsOf(await exec.execute(sql`
    select batch_ref as "batchRef", stars, comment, created_at as "createdAt" from order_feedback
    where company_id = ${companyId} and batch_ref in (${sql.join(batchRefs.map((b) => sql`${b}`), sql`, `)})`));
  return new Map(r.map((x) => [String(x.batchRef), { stars: Number(x.stars), comment: (x.comment as string | null) ?? null, createdAt: new Date(String(x.createdAt)).toISOString() }]));
}
