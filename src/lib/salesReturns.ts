/** @format */
// مرتجعات العملاء وإشعار الدائن (57أ). كل دالة بتتنادى جوه معاملة المتصل (tx)، والمخزون والقيد والإشعار والفاتورة مع بعض أو لا شيء.
// الأقفال: صف أمر البيع (for update) بيرتّب أي طلبين على نفس الأمر، فمجموع المرتجعات مايعدّيش المشحون ولا إجمالي الفاتورة أبدًا.
import { sql } from "drizzle-orm";
import { writeAuditEvent } from "./governance";
import { nextPhase0Number } from "./phase0";
import { applyStockMovement } from "./stock";
import { postJournalEntry } from "./ledger";
import { getAutoPostingStart } from "./ledgerAuto";
import { SOURCE_SALES_COGS, SOURCE_SALES_INVOICE } from "./ledgerAutoCore";
import { accountIds, alreadyPosted } from "./stockLedger";
import { centsToString, toCents } from "./money";
import { todayCairo } from "./operationsCapacityCore";
import { toMilli } from "./warehouseCore";
import { inScope } from "./warehouseAccess";
import { keyIdOf, sealOf, SEAL_VERSION, vatInclusive, type InvoiceData } from "./invoiceSealCore";
import { requireSealKey } from "./salesInvoices";
import {
  SOURCE_CREDIT_NOTE, cancelAllowed, creditCentsForLine, creditNoteAccountCodes, creditNoteLines, deciderAllowed, goodCostCents, inspectProblem, orderReturnable,
  reasonOk, receiveProblem, requestProblem, returnableMilli, warehouseStepAllowed, withinInvoice, type InspectLine, type ReceiveLine, type RequestLine,
} from "./salesReturnCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;
export interface ReturnActor { userId: number; username: string; role: string; scope: "all" | number[]; ip?: string | null; userAgent?: string | null }

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const signed = (v: string): bigint => (v.startsWith("-") ? -toCents(v.slice(1)) : toCents(v));
type Row = Record<string, string | number | null>;
const rowsOf = (r: unknown): Row[] => (r as { rows: Row[] }).rows;

async function audit(tx: Exec, a: ReturnActor, actionKey: string, id: number, afterData: unknown, reason: string | null = null) {
  await writeAuditEvent({ executor: tx, actorUserId: a.userId, actorName: a.username, actionKey, resourceType: "sales_return", resourceId: id, afterData, reason, ipAddress: a.ip ?? null, userAgent: a.userAgent ?? null });
}

const PROBLEM_TEXT = {
  bad_reason: "اكتب سبب المرتجع (3 حروف على الأقل)", no_lines: "اختار صنف واحد على الأقل", too_many: "عدد الأصناف أكبر من المسموح", dup: "الصنف اتكرر في الطلب", bad_qty: "الكمية لازم تكون رقم أكبر من صفر بحد أقصى 3 خانات عشرية",
  none_received: "لازم يتستلم صنف واحد على الأقل", over: "المستلم أكتر من المطلوب في المرتجع", split_mismatch: "السليم + التالف لازم يساووا المستلم بالظبط", scrap_note: "اكتب سبب التالف (3 حروف على الأقل)",
} as const;

async function lockedReturn(tx: Exec, id: number): Promise<Row> {
  const res = await tx.execute(sql`select * from sales_returns where id = ${id} for update`);
  const r = rowsOf(res)[0];
  if (!r) throw fail(404, "المرتجع مش موجود");
  return r;
}
async function lockedOrder(tx: Exec, orderId: number): Promise<Row> {
  const res = await tx.execute(sql`select id, order_number, status, contact_id, subtotal::text as subtotal, total::text as total from sales_orders where id = ${orderId} for update`);
  const r = rowsOf(res)[0];
  if (!r) throw fail(404, "أمر البيع مش موجود");
  return r;
}
async function linesOf(tx: Exec, id: number): Promise<Row[]> {
  return rowsOf(await tx.execute(sql`
    select id, order_item_id as "orderItemId", item_id as "itemId", description, qty_requested::text as "qtyRequested", qty_received::text as "qtyReceived",
           qty_good::text as "qtyGood", qty_scrap::text as "qtyScrap", unit_price::text as "unitPrice", unit_cost::text as "unitCost", credit_amount::text as "creditAmount", note
    from sales_return_lines where return_id = ${id} order by id`));
}
async function creditedCents(tx: Exec, orderId: number): Promise<bigint> {
  const r = rowsOf(await tx.execute(sql`select coalesce(sum(total), 0)::text as s from sales_credit_notes where order_id = ${orderId}`))[0];
  return signed(String(r?.s ?? "0"));
}

/**
 * صنف المخزون اللي بند أمر البيع بيرجع له. بنود طلبات البوابة بتتعمل من غير `inventory_item_id` (علشان البيع ما يحجزش ولا يخصم مخزون
 * لمنتج اتصنّع للعميل)، فبنوصل للصنف من أمر الإنتاج: وصفة التصنيع ← صنف البيانات الأساسية ← صنف المخزون المربوط بيه.
 * بيرجّع صنف واحد بس؛ لو مفيش ربط أو فيه أكتر من صنف يبقى NULL (ومينفعش يتعمل له مرتجع).
 */
export const returnItemSql = (alias: string) => sql.raw(`coalesce(${alias}.inventory_item_id, (
  select min(ii.id) from production_workflow_orders w
  join bom_recipes b on b.id = w.bom_recipe_id and b.foundation_item_id is not null
  join inventory_items ii on ii.foundation_item_id = b.foundation_item_id
  where w.sales_order_id = ${alias}.order_id and w.product_name = ${alias}.description
  having count(distinct ii.id) = 1
))`);

export async function createReturn(tx: Exec, a: ReturnActor, input: { orderId: number; reason: string; lines: RequestLine[] }) {
  const problem = requestProblem(input.reason, input.lines);
  if (problem) throw fail(422, PROBLEM_TEXT[problem]);
  const order = await lockedOrder(tx, input.orderId);
  if (!orderReturnable(String(order.status))) throw fail(409, "المرتجع بيتعمل لأمر مشحون أو مسدد بس");
  const inv = rowsOf(await tx.execute(sql`select id from sales_invoices where order_id = ${input.orderId}`))[0];
  if (!inv) throw fail(409, "الأمر ده من غير فاتورة. أصدر الفاتورة الأول وبعدين اعمل المرتجع");

  const ids = input.lines.map((l) => l.orderItemId);
  const items = rowsOf(await tx.execute(sql`
    select soi.id, ${returnItemSql("soi")} as "itemId", soi.description, soi.qty::text as qty, soi.unit_price::text as "unitPrice"
    from sales_order_items soi where soi.order_id = ${input.orderId} and soi.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
  const byId = new Map(items.map((i) => [Number(i.id), i]));
  const committed = rowsOf(await tx.execute(sql`
    select l.order_item_id as "itemId", r.status, l.qty_requested::text as requested, l.qty_received::text as received
    from sales_return_lines l join sales_returns r on r.id = l.return_id
    where r.order_id = ${input.orderId} and l.order_item_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
  for (const l of input.lines) {
    const it = byId.get(l.orderItemId);
    if (!it) throw fail(422, "فيه صنف مش تابع للأمر ده");
    if (!it.itemId) throw fail(422, `الصنف "${it.description}" مش مربوط بصنف مخزون ومينفعش يتعمل له مرتجع`);
    const room = returnableMilli(String(it.qty), committed.filter((c) => Number(c.itemId) === l.orderItemId).map((c) => ({ status: String(c.status), requested: String(c.requested), received: c.received === null ? null : String(c.received) })));
    if (toMilli(l.qty) > room) throw fail(409, `الكمية المرتجعة للصنف "${it.description}" أكبر من المتاح للإرجاع (${room / 1000})`);
  }
  const number = await nextPhase0Number(tx, "sales_return");
  const created = rowsOf(await tx.execute(sql`
    insert into sales_returns (number, order_id, invoice_id, contact_id, reason, requested_by)
    values (${number}, ${input.orderId}, ${inv.id}, ${order.contact_id}, ${input.reason.trim()}, ${a.userId}) returning id`))[0]!;
  const id = Number(created.id);
  for (const l of input.lines) {
    const it = byId.get(l.orderItemId)!;
    await tx.execute(sql`
      insert into sales_return_lines (return_id, order_item_id, item_id, description, qty_requested, unit_price, note)
      values (${id}, ${l.orderItemId}, ${it.itemId}, ${it.description}, ${l.qty.trim()}::numeric, ${it.unitPrice}::numeric, ${l.note?.trim() || null})`);
  }
  await audit(tx, a, "sales_returns.requested", id, { number, orderId: input.orderId, lines: input.lines.length });
  return { id, number, orderNumber: String(order.order_number) };
}

async function checkWarehouseStep(a: ReturnActor, r: Row) {
  if (!warehouseStepAllowed(a.role, a.userId, r.requested_by === null ? null : Number(r.requested_by))) throw fail(403, "ماتقدرش تنفّذ الخطوة دي: اللي طلب المرتجع مايستلمهوش ولا يفحصه");
}

export async function receiveReturn(tx: Exec, a: ReturnActor, id: number, input: { warehouseId: number; lines: Array<{ lineId: number; qtyReceived: string }> }) {
  const r = await lockedReturn(tx, id);
  if (r.status !== "requested") throw fail(409, "الاستلام بيتعمل لمرتجع مطلوب وماتستلمش قبل كده");
  await checkWarehouseStep(a, r);
  const w = rowsOf(await tx.execute(sql`select id, kind, active from warehouses where id = ${input.warehouseId}`))[0];
  if (!w) throw fail(404, "المخزن مش موجود");
  if (w.kind !== "finished") throw fail(422, "المرتجع بيتستلم في مخزن منتج تام");
  if (!w.active) throw fail(409, "المخزن موقوف");
  if (!inScope(a.scope, input.warehouseId)) throw fail(403, "المخزن ده برّه نطاقك");
  const lines = await linesOf(tx, id);
  if (input.lines.length !== lines.length || new Set(input.lines.map((l) => l.lineId)).size !== lines.length || !input.lines.every((l) => lines.some((x) => Number(x.id) === l.lineId))) throw fail(422, "لازم تدخل المستلم لكل أصناف المرتجع");
  const rl: ReceiveLine[] = input.lines.map((l) => ({ lineId: l.lineId, qtyReceived: l.qtyReceived, requested: String(lines.find((x) => Number(x.id) === l.lineId)!.qtyRequested) }));
  const problem = receiveProblem(rl);
  if (problem) throw fail(422, PROBLEM_TEXT[problem]);
  for (const l of input.lines) await tx.execute(sql`update sales_return_lines set qty_received = ${l.qtyReceived.trim()}::numeric where id = ${l.lineId} and return_id = ${id}`);
  await tx.execute(sql`update sales_returns set status = 'received', warehouse_id = ${input.warehouseId}, received_by = ${a.userId}, received_at = now() where id = ${id}`);
  await audit(tx, a, "sales_returns.received", id, { number: r.number, warehouseId: input.warehouseId });
}

export async function inspectReturn(tx: Exec, a: ReturnActor, id: number, input: { lines: Array<{ lineId: number; qtyGood: string; qtyScrap: string; note?: string | null }> }) {
  const r = await lockedReturn(tx, id);
  if (r.status !== "received") throw fail(409, "الفحص بيتعمل لمرتجع اتستلم وماتفحصش");
  await checkWarehouseStep(a, r);
  const order = await lockedOrder(tx, Number(r.order_id));
  const lines = await linesOf(tx, id);
  const received = lines.filter((l) => toMilli(String(l.qtyReceived)) > 0);
  const given = new Map(input.lines.map((l) => [l.lineId, l]));
  if (received.some((l) => !given.has(Number(l.id)))) throw fail(422, "لازم تحدد سليم وتالف لكل صنف اتستلم");
  const il: InspectLine[] = received.map((l) => { const g = given.get(Number(l.id))!; return { lineId: Number(l.id), qtyReceived: String(l.qtyReceived), qtyGood: g.qtyGood, qtyScrap: g.qtyScrap, note: g.note }; });
  const problem = inspectProblem(il);
  if (problem) throw fail(422, PROBLEM_TEXT[problem]);

  const subtotal = signed(String(order.subtotal));
  const total = signed(String(order.total));
  let credit = 0n;
  for (const l of lines) {
    const g = given.get(Number(l.id));
    const got = String(l.qtyReceived);
    const cents = toMilli(got) > 0 ? creditCentsForLine(got, String(l.unitPrice), subtotal, total) : 0n;
    credit += cents;
    await tx.execute(sql`update sales_return_lines set qty_good = ${toMilli(got) > 0 ? g!.qtyGood.trim() : "0"}::numeric, qty_scrap = ${toMilli(got) > 0 ? g!.qtyScrap.trim() : "0"}::numeric,
                         note = coalesce(${g?.note?.trim() || null}, note), credit_amount = ${centsToString(cents)}::numeric where id = ${l.id}`);
  }
  const inv = rowsOf(await tx.execute(sql`select total::text as total from sales_invoices where id = ${r.invoice_id}`))[0]!;
  const already = await creditedCents(tx, Number(r.order_id));
  const open = rowsOf(await tx.execute(sql`
    select coalesce(sum(credit_total), 0)::text as s from sales_returns where order_id = ${r.order_id} and status = 'inspected' and id <> ${id}`))[0]!;
  if (!withinInvoice(already + signed(String(open.s)), credit, signed(String(inv.total)) + 2n)) throw fail(409, "إجمالي المرتجعات هيعدّي قيمة الفاتورة");
  await tx.execute(sql`update sales_returns set status = 'inspected', credit_total = ${centsToString(credit)}::numeric, inspected_by = ${a.userId}, inspected_at = now() where id = ${id}`);
  await audit(tx, a, "sales_returns.inspected", id, { number: r.number, credit: centsToString(credit) });
  return { creditTotal: centsToString(credit) };
}

export interface CreditNoteResult { creditNoteId: number; creditNoteNumber: string; total: string; ledger: { posted: boolean; entryNumber: string | null }; stockBooked: boolean }

export async function approveReturn(tx: Exec, a: ReturnActor, id: number, note: string | null, env: Record<string, string | undefined> = process.env): Promise<CreditNoteResult & { orderId: number; requestedBy: number | null; number: string }> {
  if (!deciderAllowed(a.role)) throw fail(403, "اعتماد إشعار الدائن للإدارة العليا بس");
  const key = requireSealKey(env);
  const r = await lockedReturn(tx, id);
  if (r.status !== "inspected") throw fail(409, "الاعتماد بيتعمل لمرتجع اتفحص وماتقررش فيه");
  const orderId = Number(r.order_id);
  const order = await lockedOrder(tx, orderId);
  const invoice = rowsOf(await tx.execute(sql`select id, invoice_number, tax_rate::text as "taxRate", total::text as total from sales_invoices where id = ${r.invoice_id}`))[0]!;
  const lines = (await linesOf(tx, id)).filter((l) => toMilli(String(l.qtyReceived)) > 0);
  let total = lines.reduce((s, l) => s + signed(String(l.creditAmount ?? "0")), 0n);
  const already = await creditedCents(tx, orderId);
  const room = signed(String(invoice.total)) - already;
  if (total > room + 2n) throw fail(409, "إجمالي المرتجعات هيعدّي قيمة الفاتورة");
  if (total > room) total = room; // فرق تقريب سنتات على آخر مرتجع كامل
  if (total <= 0n) throw fail(422, "مفيش قيمة تتخصم");

  // المخزون: السليم بس بيدخل مخزن الاستلام، بتكلفة المتوسط اللحظة دي (لقطة على السطر).
  const warehouseId = Number(r.warehouse_id);
  const wk = rowsOf(await tx.execute(sql`select kind from warehouses where id = ${warehouseId}`))[0];
  const costed: Array<{ qtyGood: string; unitCost: string | null }> = [];
  let stockBooked = false;
  for (const l of lines) {
    const costRow = rowsOf(await tx.execute(sql`select avg_cost::text as c from inventory_items where id = ${l.itemId}`))[0];
    const cost = String(costRow?.c ?? "0");
    await tx.execute(sql`update sales_return_lines set unit_cost = ${cost}::numeric where id = ${l.id}`);
    costed.push({ qtyGood: String(l.qtyGood), unitCost: cost });
    if (toMilli(String(l.qtyGood)) > 0) {
      await applyStockMovement(tx, { inventoryItemId: Number(l.itemId), movementType: "in", qty: String(l.qtyGood), warehouseId, referenceType: "sales_return", referenceId: id, notes: `مرتجع ${r.number}` });
      stockBooked = true;
    }
  }

  // إشعار الدائن المختوم.
  const issueDate = todayCairo(new Date());
  const period = rowsOf(await tx.execute(sql`select status from gl_periods where starts_on <= ${issueDate}::date and ends_on >= ${issueDate}::date limit 1`))[0];
  if (period && period.status !== "open") throw fail(422, "الفترة المحاسبية دي مقفولة ومينفعش تصدر فيها إشعار دائن");
  const cust = rowsOf(await tx.execute(sql`select i.customer_name as name, i.order_number as "orderNumber" from sales_invoices i where i.id = ${invoice.id}`))[0]!;
  const rate = Number(invoice.taxRate);
  const vat = rate > 0 ? vatInclusive(centsToString(total), rate) : { taxRate: "0.00", taxAmount: "0.00" };
  const cnNumber = await nextPhase0Number(tx, "credit_note");
  const noteLines = lines.map((l) => ({ description: String(l.description), qty: String(l.qtyReceived), unitPrice: String(l.unitPrice), total: String(l.creditAmount) }));
  const data: InvoiceData = {
    invoiceNumber: cnNumber, orderNumber: String(cust.orderNumber), issueDate, customerName: String(cust.name),
    subtotal: centsToString(total - toCents(vat.taxAmount)), taxRate: vat.taxRate, taxAmount: vat.taxAmount, total: centsToString(total), lines: noteLines,
  };
  const seal = sealOf(data, key);
  const cn = rowsOf(await tx.execute(sql`
    insert into sales_credit_notes (credit_note_number, return_id, order_id, invoice_id, invoice_number, order_number, contact_id, customer_name, issue_date, subtotal, tax_rate, tax_amount, total, lines, seal, seal_key_id, seal_version, issued_by, issued_by_name)
    values (${cnNumber}, ${id}, ${orderId}, ${invoice.id}, ${invoice.invoice_number}, ${data.orderNumber}, ${order.contact_id}, ${data.customerName}, ${issueDate}::date, ${data.subtotal}::numeric, ${data.taxRate}::numeric, ${data.taxAmount}::numeric, ${data.total}::numeric,
            ${JSON.stringify(noteLines)}::jsonb, ${seal}, ${keyIdOf(key)}, ${SEAL_VERSION}, ${a.userId}, ${a.username}) returning id`))[0]!;
  const creditNoteId = Number(cn.id);

  // الدفتر: بس لو الترحيل شغّال وإيراد/تكلفة الأمر متقيّدين أصلًا (مايتقيّدش عكس لحاجة ماتقيّدتش).
  let posted = false;
  let entryNumber: string | null = null;
  const start = await getAutoPostingStart(tx);
  if (start && issueDate >= start && !(await alreadyPosted(tx, SOURCE_CREDIT_NOTE, String(creditNoteId)))) {
    const revenuePosted = Number(rowsOf(await tx.execute(sql`select count(*)::int as n from gl_journal_entries where source_type = ${SOURCE_SALES_INVOICE} and source_id like ${`${orderId}:%`}`))[0]!.n) > 0;
    const cogsPosted = Number(rowsOf(await tx.execute(sql`select count(*)::int as n from gl_journal_entries where source_type = ${SOURCE_SALES_COGS} and source_id like ${`${orderId}:%`}`))[0]!.n) > 0;
    const kind = String(wk?.kind ?? "finished");
    const good = goodCostCents(costed);
    const ids = await accountIds(tx, creditNoteAccountCodes(kind));
    const glLines = creditNoteLines(ids, { totalCents: total, revenuePosted, goodCostCents: good.cents, cogsPosted, stockKind: kind }, cnNumber);
    if (glLines.length) {
      const je = await postJournalEntry(tx, { entryDate: issueDate, description: `إشعار دائن ${cnNumber} (مرتجع ${r.number})`, lines: glLines, sourceType: SOURCE_CREDIT_NOTE, sourceId: String(creditNoteId), createdBy: a.userId, createdByName: a.username });
      posted = true;
      entryNumber = je.entryNumber;
    }
  }

  await tx.execute(sql`update sales_returns set status = 'approved', credit_note_id = ${creditNoteId}, decision_note = ${note?.trim() || null}, decided_by = ${a.userId}, decided_at = now() where id = ${id}`);

  // الأمر المشحون وبقى مسدّد بعد الخصم ← مدفوع.
  if (order.status === "shipped") {
    const paid = signed(String(rowsOf(await tx.execute(sql`
      select coalesce(sum(al.amount), 0)::text as s from payment_allocations al join customer_payments p on p.id = al.payment_id
      where al.sales_order_id = ${orderId} and p.status = 'posted'`))[0]!.s));
    const net = signed(String(order.total)) - (already + total);
    if (paid >= net) {
      await tx.execute(sql`update sales_orders set status = 'paid', updated_at = now() where id = ${orderId}`);
      await audit(tx, a, "sales_returns.order_auto_paid", id, { orderId, creditNote: cnNumber }, "الأمر اتسدّد بعد خصم المرتجع");
    }
  }
  await audit(tx, a, "sales_returns.approved", id, { number: r.number, creditNote: cnNumber, total: centsToString(total), stockBooked, ledger: { posted, entryNumber } }, note?.trim() || null);
  return { creditNoteId, creditNoteNumber: cnNumber, total: centsToString(total), ledger: { posted, entryNumber }, stockBooked, orderId, requestedBy: r.requested_by === null ? null : Number(r.requested_by), number: String(r.number) };
}

export async function rejectReturn(tx: Exec, a: ReturnActor, id: number, reason: string) {
  if (!deciderAllowed(a.role)) throw fail(403, "رفض المرتجع للإدارة العليا بس");
  if (!reasonOk(reason)) throw fail(422, "اكتب سبب الرفض (3 حروف على الأقل)");
  const r = await lockedReturn(tx, id);
  if (r.status !== "inspected") throw fail(409, "الرفض بيتعمل لمرتجع اتفحص وماتقررش فيه");
  await tx.execute(sql`update sales_returns set status = 'rejected', decision_note = ${reason.trim()}, decided_by = ${a.userId}, decided_at = now() where id = ${id}`);
  await audit(tx, a, "sales_returns.rejected", id, { number: r.number }, reason.trim());
  return { requestedBy: r.requested_by === null ? null : Number(r.requested_by), number: String(r.number) };
}

export async function cancelReturn(tx: Exec, a: ReturnActor, id: number, reason: string) {
  if (!reasonOk(reason)) throw fail(422, "اكتب سبب الإلغاء (3 حروف على الأقل)");
  const r = await lockedReturn(tx, id);
  if (!cancelAllowed(a.role, a.userId, r.requested_by === null ? null : Number(r.requested_by), String(r.status))) throw fail(409, "مينفعش تلغي المرتجع ده (بعد الفحص بيتقرر فيه بالاعتماد أو الرفض)");
  await tx.execute(sql`update sales_returns set status = 'cancelled', decision_note = ${reason.trim()}, decided_by = ${a.userId}, decided_at = now() where id = ${id}`);
  await audit(tx, a, "sales_returns.cancelled", id, { number: r.number }, reason.trim());
}

const HEAD = sql`
  select r.id, r.number, r.status, r.reason, r.order_id as "orderId", o.order_number as "orderNumber", i.invoice_number as "invoiceNumber", c.name as "customerName",
         r.warehouse_id as "warehouseId", w.name as "warehouseName", r.credit_total::text as "creditTotal", r.decision_note as "decisionNote",
         cn.credit_note_number as "creditNoteNumber", r.credit_note_id as "creditNoteId", r.requested_by as "requestedBy", r.requested_at::text as "requestedAt", r.received_at::text as "receivedAt",
         r.inspected_at::text as "inspectedAt", r.decided_at::text as "decidedAt",
         (select count(*)::int from sales_return_lines l where l.return_id = r.id) as lines
  from sales_returns r join sales_orders o on o.id = r.order_id join sales_invoices i on i.id = r.invoice_id
  left join contacts c on c.id = r.contact_id left join warehouses w on w.id = r.warehouse_id left join sales_credit_notes cn on cn.id = r.credit_note_id`;

export async function listReturns(exec: Exec, opts: { status?: string; limit: number }) {
  const status = opts.status ?? null;
  return rowsOf(await exec.execute(sql`${HEAD} where (${status}::text is null or r.status = ${status}) order by r.id desc limit ${opts.limit}`));
}
export async function getReturn(exec: Exec, id: number) {
  const head = rowsOf(await exec.execute(sql`${HEAD} where r.id = ${id}`))[0];
  if (!head) return null;
  return { ...head, lines: await linesOf(exec, id) };
}
export async function getCreditNote(exec: Exec, id: number) {
  return rowsOf(await exec.execute(sql`
    select id, credit_note_number as "creditNoteNumber", return_id as "returnId", invoice_number as "invoiceNumber", order_number as "orderNumber", customer_name as "customerName",
           issue_date::text as "issueDate", subtotal::text as subtotal, tax_rate::text as "taxRate", tax_amount::text as "taxAmount", total::text as total, lines, seal, seal_key_id as "sealKeyId", issued_by_name as "issuedByName", issued_at::text as "issuedAt"
    from sales_credit_notes where id = ${id}`))[0] ?? null;
}
