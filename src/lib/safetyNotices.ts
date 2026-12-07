/** @format */
// إشعارات السلامة وتتبّع الدفعة (الخطوة 59). كل دالة بتتنادى جوه معاملة المتصل: الإشعار + إشعارات البوابة + صندوق الصادر + مهام المتابعة
// بتتحفظ مع بعض أو مابتتحفظش. القفل: صف الإشعار (for update) بيرتّب أي إرسالين متزامنين، وصف المستلم بيرتّب أي إقرارين متزامنين.
import { sql } from "drizzle-orm";
import { writeAuditEvent } from "./governance";
import { createTask } from "./humanTasks";
import { enqueueOutbox } from "./outbox";
import { writePortalAudit } from "./portalAudit";
import { loadSettingValues } from "./settingsStore";
import {
  PORTAL_NOTICE_TYPE, PROBLEM_TEXT, FOLLOWUP_ROLE, SOURCE_TYPE, TASK_KIND, ackDueAt, ackHoursFrom, classifyOrders, cleanNotice, followupTaskText,
  normalizeLot, portalNoticeText, progressOf, recipientState, taskPriority,
  type Affected, type ManualOrder, type NoticeInput, type NoticeKind, type RecipientState, type TraceOrder,
} from "./safetyCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;
type Row = Record<string, string | number | boolean | null | string[]>;
const rowsOf = (r: unknown): Row[] => (r as { rows: Row[] }).rows;
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

export interface Actor { userId: number; username: string; ip?: string | null; userAgent?: string | null }

/** أوامر الإنتاج اللي طالع منها رقم التشغيلة، من جدول التتبّع. نفس المطابقة (حروف كبيرة، من غير مسافات الأطراف) كفهرس القاعدة. */
export async function findAffected(exec: Exec, lot: string): Promise<Affected> {
  const res = rowsOf(await exec.execute(sql`
    select distinct w.id as "orderId", w.order_number as "orderNumber", w.portal_customer_id as "portalCustomerId", w.customer_name as "customerName",
           w.customer_phone as "customerPhone", w.product_name as "productName", w.qty, w.unit, w.workflow_status as status
    from production_traceability t join production_workflow_orders w on w.id = t.workflow_order_id
    where upper(btrim(t.lot_number)) = ${normalizeLot(lot)}`));
  return classifyOrders(res.map((r): TraceOrder => ({
    orderId: Number(r.orderId), orderNumber: String(r.orderNumber), portalCustomerId: r.portalCustomerId === null ? null : Number(r.portalCustomerId),
    customerName: (r.customerName as string | null) ?? null, customerPhone: (r.customerPhone as string | null) ?? null,
    productName: String(r.productName), qty: String(r.qty), unit: String(r.unit), status: String(r.status),
  })));
}

/** معاينة قبل الإنشاء: العملاء بأسمائهم، واليدوي، والمحجوز في المصنع. */
export async function previewAffected(exec: Exec, lot: string) {
  const a = await findAffected(exec, lot);
  const names = a.companies.length
    ? rowsOf(await exec.execute(sql`select id, company_name as name from portal_customers where id in (${sql.join(a.companies.map((c) => sql`${c.companyId}`), sql`, `)})`))
    : [];
  const nameOf = new Map(names.map((n) => [Number(n.id), String(n.name)]));
  return { lot: lot.trim(), companies: a.companies.map((c) => ({ ...c, company: nameOf.get(c.companyId) ?? `#${c.companyId}` })), manual: a.manual, held: a.held, totalOrders: a.totalOrders };
}

export async function createNotice(tx: Exec, actor: Actor, input: NoticeInput) {
  const cleaned = cleanNotice(input);
  if (!cleaned.ok) throw fail(422, PROBLEM_TEXT[cleaned.problem]);
  const v = cleaned.value;
  const a = await findAffected(tx, v.lot);
  if (a.totalOrders === 0) throw fail(404, "مفيش تشغيلة بالرقم ده في التتبّع", "LOT_NOT_FOUND");
  const hours = v.ackHours ?? ackHoursFrom((await loadSettingValues(tx))["safety.ack_hours"]);
  const row = rowsOf(await tx.execute(sql`
    insert into safety_notices (lot_number, kind, title, body, action_required, ack_hours, created_by)
    values (${v.lot}, ${v.kind}, ${v.title}, ${v.body}, ${v.actionRequired}, ${hours}, ${actor.userId}) returning id`))[0]!;
  const id = Number(row.id);
  await writeAuditEvent({ actorUserId: actor.userId, actorName: actor.username, actionKey: "safety.notice.create", resourceType: "safety_notice", resourceId: id, afterData: { lot: v.lot, kind: v.kind, companies: a.companies.length, manual: a.manual.length, held: a.held.length }, ipAddress: actor.ip, userAgent: actor.userAgent, executor: tx });
  return { id };
}

/** مسح مسودة بس (المُرسل ثابت بتريجر). */
export async function deleteDraft(tx: Exec, actor: Actor, id: number) {
  const n = rowsOf(await tx.execute(sql`select id, status, lot_number as lot from safety_notices where id = ${id} for update`))[0];
  if (!n) throw fail(404, "الإشعار مش موجود");
  if (n.status !== "draft") throw fail(409, "الإشعار اتبعت قبل كده ومينفعش يتمسح");
  await tx.execute(sql`delete from safety_notices where id = ${id}`);
  await writeAuditEvent({ actorUserId: actor.userId, actorName: actor.username, actionKey: "safety.notice.delete_draft", resourceType: "safety_notice", resourceId: id, beforeData: { lot: n.lot }, ipAddress: actor.ip, userAgent: actor.userAgent, executor: tx });
}

/**
 * الإرسال المضمون: كل العملاء المتأثرين بيتحسبوا هنا (مش وقت الإنشاء) عشان أي أمر اتسلّم بعد المسودة يتحسب.
 * لكل شركة: صف مستلم + إشعار بوابة + صندوق صادر لأصحاب الشركة + مهمة متابعة. أي فشل بيلغي الكل ومفيش إرسال نص نص.
 */
export async function sendNotice(tx: Exec, actor: Actor, id: number) {
  const n = rowsOf(await tx.execute(sql`select id, status, lot_number as lot, kind, title, body, action_required as action, ack_hours as hours from safety_notices where id = ${id} for update`))[0];
  if (!n) throw fail(404, "الإشعار مش موجود");
  if (n.status !== "draft") throw fail(409, "الإشعار اتبعت قبل كده");
  const kind = n.kind as NoticeKind;
  const hours = Number(n.hours);
  const a = await findAffected(tx, String(n.lot));
  if (a.companies.length === 0 && a.manual.length === 0) throw fail(409, "مفيش عملاء استلموا من التشغيلة دي، فمفيش حد يتبلّغ", "NO_RECIPIENTS");
  const now = new Date();
  const due = ackDueAt(now, hours);
  const names = a.companies.length
    ? rowsOf(await tx.execute(sql`select id, company_name as name from portal_customers where id in (${sql.join(a.companies.map((c) => sql`${c.companyId}`), sql`, `)})`))
    : [];
  const nameOf = new Map(names.map((x) => [Number(x.id), String(x.name)]));
  let queued = 0;
  for (const c of a.companies) {
    const company = nameOf.get(c.companyId) ?? `#${c.companyId}`;
    const rec = rowsOf(await tx.execute(sql`
      insert into safety_notice_recipients (notice_id, company_id, order_numbers, notified_at, ack_due_at)
      values (${id}, ${c.companyId}, ${sql`ARRAY[${sql.join(c.orderNumbers.map((o) => sql`${o}`), sql`, `)}]::text[]`}, ${now.toISOString()}::timestamptz, ${due.toISOString()}::timestamptz)
      returning id`))[0]!;
    const text = portalNoticeText({ kind, title: String(n.title), body: String(n.body), actionRequired: (n.action as string | null) ?? null, lot: String(n.lot), orderNumbers: c.orderNumbers, hours });
    await tx.execute(sql`
      insert into portal_notifications (portal_customer_id, type, title, body, reference_type, reference_id)
      values (${c.companyId}, ${PORTAL_NOTICE_TYPE}, ${text.title}, ${text.body}, 'safety_notice', ${id})`);
    const owners = rowsOf(await tx.execute(sql`select user_id as "userId" from portal_members where company_id = ${c.companyId} and is_owner = true and status = 'active'`));
    for (const o of owners) {
      const q = await enqueueOutbox(tx, { type: "portal.notice", payload: { userId: Number(o.userId), companyId: c.companyId, type: PORTAL_NOTICE_TYPE, title: text.title, body: text.body.slice(0, 2000) }, dedupeKey: `safety:${id}:${Number(o.userId)}` });
      if (!q.duplicate) queued += 1;
    }
    const tt = followupTaskText({ kind, title: String(n.title), lot: String(n.lot), company, orderNumbers: c.orderNumbers, hours });
    const { task } = await createTask(
      { kind: TASK_KIND, title: tt.title, description: tt.description, priority: taskPriority(kind), assigneeRole: FOLLOWUP_ROLE, dueAt: due, sourceType: SOURCE_TYPE, sourceId: id, dedupeKey: `safety:${id}:${c.companyId}` },
      null, undefined, tx,
    );
    await tx.execute(sql`update safety_notice_recipients set task_id = ${task.id} where id = ${Number(rec.id)}`);
  }
  await tx.execute(sql`update safety_notices set status = 'sent', sent_by = ${actor.userId}, sent_at = ${now.toISOString()}::timestamptz, manual_orders = ${JSON.stringify(a.manual)}::jsonb where id = ${id}`);
  await writeAuditEvent({ actorUserId: actor.userId, actorName: actor.username, actionKey: "safety.notice.send", resourceType: "safety_notice", resourceId: id, afterData: { lot: n.lot, companies: a.companies.length, manual: a.manual.length, held: a.held.length, externalQueued: queued }, ipAddress: actor.ip, userAgent: actor.userAgent, executor: tx });
  return { id, companies: a.companies.length, manual: a.manual.length, held: a.held, ackDueAt: due.toISOString() };
}

/** إقفال بعد المتابعة (إقرار الكل أو اتصال بالباقي). المهام المفتوحة بتتلغي، والإقفال بسبب مكتوب. */
export async function closeNotice(tx: Exec, actor: Actor, id: number, note: unknown) {
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length < 3 || text.length > 500) throw fail(422, "اكتب سبب الإقفال (3 لـ 500 حرف)");
  const n = rowsOf(await tx.execute(sql`select id, status, lot_number as lot from safety_notices where id = ${id} for update`))[0];
  if (!n) throw fail(404, "الإشعار مش موجود");
  if (n.status !== "sent") throw fail(409, n.status === "closed" ? "الإشعار اتقفل قبل كده" : "الإشعار لسه مسودة");
  const open = rowsOf(await tx.execute(sql`
    select t.id from human_tasks t join safety_notice_recipients r on r.task_id = t.id
    where r.notice_id = ${id} and r.status = 'pending' and t.status in ('open', 'in_progress') for update of t`));
  for (const t of open) {
    await tx.execute(sql`update human_tasks set status = 'cancelled', result_note = ${`اتقفل إشعار السلامة: ${text}`}, next_escalation_at = null, updated_at = now() where id = ${Number(t.id)}`);
    await tx.execute(sql`insert into human_task_events (task_id, event, actor_user_id, detail) values (${Number(t.id)}, 'cancelled', ${actor.userId}, ${`اتقفل إشعار السلامة: ${text}`})`);
  }
  await tx.execute(sql`update safety_notices set status = 'closed', closed_by = ${actor.userId}, closed_at = now(), close_note = ${text} where id = ${id}`);
  await writeAuditEvent({ actorUserId: actor.userId, actorName: actor.username, actionKey: "safety.notice.close", resourceType: "safety_notice", resourceId: id, afterData: { lot: n.lot, cancelledTasks: open.length }, reason: text, ipAddress: actor.ip, userAgent: actor.userAgent, executor: tx });
  return { id, cancelledTasks: open.length };
}

export interface NoticeSummary {
  id: number; lot: string; kind: NoticeKind; title: string; status: string; createdAt: string; sentAt: string | null; ackHours: number;
  total: number; acknowledged: number; pending: number; overdue: number; pct: number;
}

export async function listNotices(exec: Exec, o: { limit: number; before: number | null }): Promise<{ items: NoticeSummary[]; next: number | null }> {
  const where = o.before ? sql`where n.id < ${o.before}` : sql``;
  const res = rowsOf(await exec.execute(sql`
    select n.id, n.lot_number as lot, n.kind, n.title, n.status, n.created_at as "createdAt", n.sent_at as "sentAt", n.ack_hours as hours
    from safety_notices n ${where} order by n.id desc limit ${o.limit + 1}`));
  const page = res.slice(0, o.limit);
  const ids = page.map((r) => Number(r.id));
  const recs = ids.length ? rowsOf(await exec.execute(sql`select notice_id as "noticeId", status, ack_due_at as "dueAt" from safety_notice_recipients where notice_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) : [];
  const now = new Date();
  const items = page.map((r): NoticeSummary => {
    const mine = recs.filter((x) => Number(x.noticeId) === Number(r.id)).map((x) => ({ status: String(x.status), dueAt: x.dueAt === null ? null : new Date(String(x.dueAt)) }));
    // الإشعار المقفول مابيتحسبش متأخر
    const p = progressOf(mine, now);
    const closed = r.status === "closed";
    return {
      id: Number(r.id), lot: String(r.lot), kind: r.kind as NoticeKind, title: String(r.title), status: String(r.status), createdAt: new Date(String(r.createdAt)).toISOString(),
      sentAt: r.sentAt === null ? null : new Date(String(r.sentAt)).toISOString(), ackHours: Number(r.hours),
      total: p.total, acknowledged: p.acknowledged, pending: closed ? p.pending + p.overdue : p.pending, overdue: closed ? 0 : p.overdue, pct: p.pct,
    };
  });
  return { items, next: res.length > o.limit ? Number(page[page.length - 1]!.id) : null };
}

export interface RecipientRow {
  companyId: number; company: string; orderNumbers: string[]; state: RecipientState; notifiedAt: string; ackDueAt: string; ackedAt: string | null; ackedBy: string | null; taskId: number | null;
}

export async function getNotice(exec: Exec, id: number) {
  const n = rowsOf(await exec.execute(sql`
    select id, lot_number as lot, kind, title, body, action_required as action, ack_hours as hours, status, manual_orders as manual, created_at as "createdAt", sent_at as "sentAt",
           closed_at as "closedAt", close_note as "closeNote" from safety_notices where id = ${id}`))[0];
  if (!n) return null;
  const recs = rowsOf(await exec.execute(sql`
    select r.company_id as "companyId", c.company_name as company, r.order_numbers as orders, r.status, r.notified_at as "notifiedAt", r.ack_due_at as "dueAt",
           r.acked_at as "ackedAt", r.acked_by_name as "ackedBy", r.task_id as "taskId"
    from safety_notice_recipients r join portal_customers c on c.id = r.company_id where r.notice_id = ${id} order by c.company_name, r.id`));
  const now = new Date();
  const recipients = recs.map((r): RecipientRow => ({
    companyId: Number(r.companyId), company: String(r.company), orderNumbers: (r.orders as string[]) ?? [],
    state: n.status === "closed" && r.status !== "acknowledged" ? "pending" : recipientState(String(r.status), new Date(String(r.dueAt)), now),
    notifiedAt: new Date(String(r.notifiedAt)).toISOString(), ackDueAt: new Date(String(r.dueAt)).toISOString(),
    ackedAt: r.ackedAt === null ? null : new Date(String(r.ackedAt)).toISOString(), ackedBy: (r.ackedBy as string | null) ?? null, taskId: r.taskId === null ? null : Number(r.taskId),
  }));
  const live = await findAffected(exec, String(n.lot));
  return {
    id: Number(n.id), lot: String(n.lot), kind: n.kind as NoticeKind, title: String(n.title), body: String(n.body), actionRequired: (n.action as string | null) ?? null,
    ackHours: Number(n.hours), status: String(n.status), createdAt: new Date(String(n.createdAt)).toISOString(), sentAt: n.sentAt === null ? null : new Date(String(n.sentAt)).toISOString(),
    closedAt: n.closedAt === null ? null : new Date(String(n.closedAt)).toISOString(), closeNote: (n.closeNote as string | null) ?? null,
    manual: ((n.manual as unknown as ManualOrder[]) ?? []), recipients,
    // أوامر لسه في المصنع من نفس التشغيلة (لازم تتحجز)، حيّة مش لقطة
    held: live.held,
    // شركات استلمت من التشغيلة بعد الإرسال ولسه ماتبلّغتش (عشان الموظف يعمل إشعار جديد)
    unnotified: live.companies.filter((c) => !recipients.some((r) => r.companyId === c.companyId)).map((c) => c.companyId),
  };
}

/** إشعارات السلامة الموجّهة لشركة (البوابة). */
export async function portalNotices(exec: Exec, companyId: number) {
  const res = rowsOf(await exec.execute(sql`
    select n.id, n.lot_number as lot, n.kind, n.title, n.body, n.action_required as action, r.order_numbers as orders, r.status, r.notified_at as "notifiedAt",
           r.ack_due_at as "dueAt", r.acked_at as "ackedAt", r.acked_by_name as "ackedBy"
    from safety_notice_recipients r join safety_notices n on n.id = r.notice_id
    where r.company_id = ${companyId} order by (r.status = 'pending') desc, n.id desc limit 100`));
  const now = new Date();
  return res.map((r) => ({
    id: Number(r.id), lot: String(r.lot), kind: r.kind as NoticeKind, title: String(r.title), body: String(r.body), actionRequired: (r.action as string | null) ?? null,
    orderNumbers: (r.orders as string[]) ?? [], state: recipientState(String(r.status), new Date(String(r.dueAt)), now), notifiedAt: new Date(String(r.notifiedAt)).toISOString(),
    ackDueAt: new Date(String(r.dueAt)).toISOString(), ackedAt: r.ackedAt === null ? null : new Date(String(r.ackedAt)).toISOString(), ackedBy: (r.ackedBy as string | null) ?? null,
  }));
}

export interface AckCtx { companyId: number; memberId: number; userId: number; ip?: string | null; userAgent?: string | null }

/** إقرار العميل بالاستلام. مرة واحدة (التكرار بيرجّع نفس النتيجة من غير أثر)، وبيقفل مهمة المتابعة. */
export async function ackNotice(tx: Exec, ctx: AckCtx, noticeId: number) {
  const r = rowsOf(await tx.execute(sql`
    select r.id, r.status, r.task_id as "taskId" from safety_notice_recipients r
    where r.notice_id = ${noticeId} and r.company_id = ${ctx.companyId} for update`))[0];
  if (!r) throw fail(404, "الإشعار مش موجود");
  if (r.status === "acknowledged") return { id: noticeId, alreadyAcknowledged: true };
  const who = rowsOf(await tx.execute(sql`select full_name as name from portal_users where id = ${ctx.userId}`))[0];
  if (!who) throw fail(401, "غير مصرح");
  const name = String(who.name);
  await tx.execute(sql`update safety_notice_recipients set status = 'acknowledged', acked_at = now(), acked_by_member_id = ${ctx.memberId}, acked_by_name = ${name} where id = ${Number(r.id)}`);
  if (r.taskId !== null) {
    const note = `أقرّ العميل (${name}) بالاستلام من البوابة`;
    const done = rowsOf(await tx.execute(sql`
      update human_tasks set status = 'done', completed_at = now(), result_note = ${note}, next_escalation_at = null, updated_at = now()
      where id = ${Number(r.taskId)} and status in ('open', 'in_progress') returning id`));
    if (done.length) await tx.execute(sql`insert into human_task_events (task_id, event, actor_user_id, detail) values (${Number(r.taskId)}, 'completed', null, ${note})`);
  }
  await writePortalAudit(tx, { companyId: ctx.companyId, actorMemberId: ctx.memberId, actorLabel: name, action: "safety.notice.ack", targetType: "safety_notice", targetId: noticeId, after: { acknowledged: true }, ip: ctx.ip, userAgent: ctx.userAgent });
  return { id: noticeId, alreadyAcknowledged: false };
}
