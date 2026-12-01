/** @format */
// مرتجعات الموردين وإشعار المدين (57ج). كل دالة بتتنادى جوه معاملة المتصل (tx): المخزون وأمر الشراء والإشعار والقيد يتعدّلوا معًا أو لا شيء.
// القفل: صف أمر الشراء (for update) بيرتّب أي طلبين على نفس الأمر، فمجموع المرتجعات مايعدّيش المقبول.
import { sql } from "drizzle-orm";
import { writeAuditEvent } from "./governance";
import { nextPhase0Number } from "./phase0";
import { applyStockMovement, defaultWarehouseId } from "./stock";
import { postJournalEntry } from "./ledger";
import { getAutoPostingStart } from "./ledgerAuto";
import { SOURCE_PURCHASE_RECEIPT, stockAccountCode } from "./ledgerAutoCore";
import { accountIds, alreadyPosted } from "./stockLedger";
import { centsToString } from "./money";
import { todayCairo } from "./operationsCapacityCore";
import { toMilli } from "./warehouseCore";
import { inScope } from "./warehouseAccess";
import {
  SOURCE_DEBIT_NOTE, SUPPLIERS_ACCOUNT, cancelAllowed, debitNoteEntryLines, deciderAllowed, dispatcherAllowed, lineCents, poReturnable, reasonOk,
  requestProblem, requesterAllowed, returnableMilli, totalCents, type RtvLineInput,
} from "./supplierReturnCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;
export interface RtvActor { userId: number; username: string; role: string; scope: "all" | number[]; ip?: string | null; userAgent?: string | null }

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
type Row = Record<string, string | number | null>;
const rowsOf = (r: unknown): Row[] => (r as { rows: Row[] }).rows;
const PROBLEM_TEXT = {
  bad_reason: "اكتب سبب المرتجع (3 حروف على الأقل)", no_lines: "اختار صنف واحد على الأقل", too_many: "عدد الأصناف أكبر من المسموح",
  dup: "الصنف متكرر في الطلب", bad_qty: "كمية غلط (أكبر من صفر و3 أرقام عشرية بالكتير)",
} as const;

async function audit(tx: Exec, a: RtvActor, actionKey: string, id: number, afterData: unknown, reason: string | null = null) {
  await writeAuditEvent({ executor: tx, actorUserId: a.userId, actorName: a.username, actionKey, resourceType: "supplier_return", resourceId: id, afterData, reason, ipAddress: a.ip ?? null, userAgent: a.userAgent ?? null });
}
async function lockedReturn(tx: Exec, id: number): Promise<Row> {
  const r = rowsOf(await tx.execute(sql`select * from supplier_returns where id = ${id} for update`))[0];
  if (!r) throw fail(404, "المرتجع مش موجود");
  return r;
}
async function linesOf(exec: Exec, id: number): Promise<Row[]> {
  return rowsOf(await exec.execute(sql`
    select id, receipt_line_id as "receiptLineId", po_item_id as "poItemId", inventory_item_id as "itemId", description, qty::text as qty, unit_price::text as "unitPrice", amount::text as amount
    from supplier_return_lines where return_id = ${id} order by id`));
}
const nullableId = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function createReturn(tx: Exec, a: RtvActor, input: { receiptId: number; reason: string; lines: RtvLineInput[] }) {
  if (!requesterAllowed(a.role)) throw fail(403, "طلب مرتجع للمورد للمشتريات والإدارة العليا بس");
  const problem = requestProblem(input.reason, input.lines);
  if (problem) throw fail(422, PROBLEM_TEXT[problem]);
  const rc = rowsOf(await tx.execute(sql`select id, po_id, status, warehouse_id, receipt_number from purchase_receipts where id = ${input.receiptId}`))[0];
  if (!rc) throw fail(404, "إيصال الاستلام مش موجود");
  if (rc.status !== "accepted" && rc.status !== "partially_accepted") throw fail(409, "المرتجع بيتعمل على استلام اتقبل منه كمية بعد الفحص");
  const po = rowsOf(await tx.execute(sql`select id, po_number, status, supplier_id from purchase_orders where id = ${rc.po_id} for update`))[0]!;
  if (!poReturnable(String(po.status))) throw fail(409, "أمر الشراء ده مفيهوش استلام يتعمل عليه مرتجع");
  const rl = rowsOf(await tx.execute(sql`
    select l.id, l.po_item_id, l.inventory_item_id, l.description, l.qty_accepted::text as accepted, i.unit_price::text as price
    from purchase_receipt_lines l join purchase_order_items i on i.id = l.po_item_id where l.receipt_id = ${input.receiptId}`));
  const byId = new Map(rl.map((l) => [Number(l.id), l]));
  const priced: Array<{ l: Row; qty: string; amount: bigint }> = [];
  for (const line of input.lines) {
    const l = byId.get(line.receiptLineId);
    if (!l) throw fail(422, "بند مش تابع للإيصال ده");
    const committed = rowsOf(await tx.execute(sql`
      select r.status, x.qty::text as qty from supplier_return_lines x join supplier_returns r on r.id = x.return_id where x.receipt_line_id = ${line.receiptLineId}`));
    const room = returnableMilli(String(l.accepted ?? "0"), committed.map((c) => ({ status: String(c.status), qty: String(c.qty) })));
    if (toMilli(Number(line.qty)) > room) throw fail(422, `الكمية أكبر من المتاح للإرجاع في "${l.description}"`);
    priced.push({ l, qty: line.qty.trim(), amount: lineCents(line.qty.trim(), String(l.price)) });
  }
  const whId = rc.warehouse_id === null ? await defaultWarehouseId(tx, "raw_material") : Number(rc.warehouse_id);
  const total = priced.reduce((s, p) => s + p.amount, 0n);
  const number = await nextPhase0Number(tx, "supplier_return");
  const ins = rowsOf(await tx.execute(sql`
    insert into supplier_returns (return_number, po_id, receipt_id, warehouse_id, reason, debit_total, requested_by, requested_by_name)
    values (${number}, ${po.id}, ${input.receiptId}, ${whId}, ${input.reason.trim()}, ${centsToString(total)}::numeric, ${a.userId}, ${a.username}) returning id`))[0]!;
  const id = Number(ins.id);
  for (const p of priced) {
    await tx.execute(sql`
      insert into supplier_return_lines (return_id, receipt_line_id, po_item_id, inventory_item_id, description, qty, unit_price, amount)
      values (${id}, ${p.l.id}, ${p.l.po_item_id}, ${p.l.inventory_item_id}, ${p.l.description}, ${p.qty}::numeric, ${p.l.price}::numeric, ${centsToString(p.amount)}::numeric)`);
  }
  await audit(tx, a, "supplier_returns.requested", id, { number, poNumber: po.po_number, receipt: rc.receipt_number, total: centsToString(total) }, input.reason.trim());
  return { id, number, poNumber: String(po.po_number) };
}

export async function approveReturn(tx: Exec, a: RtvActor, id: number, note: string | null) {
  const r = await lockedReturn(tx, id);
  if (!deciderAllowed(a.role, a.userId, nullableId(r.requested_by))) throw fail(403, "ماتقدرش تعتمد المرتجع ده (اعتماد مدير المشتريات أو الإدارة العليا، ومش لطلبك بنفسك)");
  if (r.status !== "requested") throw fail(409, "الاعتماد بيتعمل لمرتجع مطلوب وماتقررش فيه");
  await tx.execute(sql`update supplier_returns set status = 'approved', decision_note = ${note?.trim() || null}, decided_by = ${a.userId}, decided_at = now(), updated_at = now() where id = ${id}`);
  await audit(tx, a, "supplier_returns.approved", id, { number: r.return_number }, note?.trim() || null);
  return { requestedBy: nullableId(r.requested_by), number: String(r.return_number), warehouseId: Number(r.warehouse_id) };
}

export async function rejectReturn(tx: Exec, a: RtvActor, id: number, reason: string) {
  if (!reasonOk(reason)) throw fail(422, "اكتب سبب الرفض (3 حروف على الأقل)");
  const r = await lockedReturn(tx, id);
  if (!deciderAllowed(a.role, a.userId, nullableId(r.requested_by))) throw fail(403, "ماتقدرش ترفض المرتجع ده");
  if (r.status !== "requested") throw fail(409, "الرفض بيتعمل لمرتجع مطلوب وماتقررش فيه");
  await tx.execute(sql`update supplier_returns set status = 'rejected', decision_note = ${reason.trim()}, decided_by = ${a.userId}, decided_at = now(), updated_at = now() where id = ${id}`);
  await audit(tx, a, "supplier_returns.rejected", id, { number: r.return_number }, reason.trim());
  return { requestedBy: nullableId(r.requested_by), number: String(r.return_number) };
}

export async function cancelReturn(tx: Exec, a: RtvActor, id: number, reason: string) {
  if (!reasonOk(reason)) throw fail(422, "اكتب سبب الإلغاء (3 حروف على الأقل)");
  const r = await lockedReturn(tx, id);
  if (!cancelAllowed(a.role, a.userId, nullableId(r.requested_by), String(r.status))) throw fail(409, "مينفعش تلغي المرتجع ده (بعد الصرف أو بعد القرار النهائي مفيش إلغاء)");
  await tx.execute(sql`update supplier_returns set status = 'cancelled', decision_note = ${reason.trim()}, decided_by = ${a.userId}, decided_at = now(), updated_at = now() where id = ${id}`);
  await audit(tx, a, "supplier_returns.cancelled", id, { number: r.return_number }, reason.trim());
}

export interface DispatchResult { debitNoteId: number; debitNoteNumber: string; total: string; poStatus: string; ledger: { posted: boolean; entryNumber: string | null }; requestedBy: number | null; number: string }

export async function dispatchReturn(tx: Exec, a: RtvActor, id: number): Promise<DispatchResult> {
  const r = await lockedReturn(tx, id);
  if (!dispatcherAllowed(a.role, a.userId, nullableId(r.requested_by))) throw fail(403, "الصرف لأمين/مدير المخازن، واللي طلب المرتجع مايصرفوش بنفسه");
  if (r.status !== "approved") throw fail(409, "الصرف بيتم لمرتجع معتمد وماتصرفش قبل كده");
  const warehouseId = Number(r.warehouse_id);
  const w = rowsOf(await tx.execute(sql`select kind, active from warehouses where id = ${warehouseId}`))[0];
  if (!w || w.kind !== "raw") throw fail(422, "المرتجع للمورد بيطلع من مخزن خامات");
  if (!inScope(a.scope, warehouseId)) throw fail(403, "المخزن ده برّه نطاقك");
  const po = rowsOf(await tx.execute(sql`select id, po_number, status, supplier_id from purchase_orders where id = ${r.po_id} for update`))[0]!;
  if (!poReturnable(String(po.status))) throw fail(409, "حالة أمر الشراء اتغيّرت ومينفعش يتصرف المرتجع");
  const lines = await linesOf(tx, id);
  const items = rowsOf(await tx.execute(sql`select id, qty::text as qty, received_qty::text as received from purchase_order_items where po_id = ${po.id} for update`));
  const itemById = new Map(items.map((i) => [Number(i.id), i]));

  const issueDate = todayCairo(new Date());
  const period = rowsOf(await tx.execute(sql`select status from gl_periods where starts_on <= ${issueDate}::date and ends_on >= ${issueDate}::date limit 1`))[0];
  if (period && period.status !== "open") throw fail(422, "الفترة المحاسبية دي مقفولة ومينفعش تصدر فيها إشعار مدين");

  const byAccount = new Map<string, bigint>();
  const cats = rowsOf(await tx.execute(sql`select id, category from inventory_items where id in (${sql.join(lines.map((l) => sql`${Number(l.itemId)}`), sql`, `)})`));
  const catOf = new Map(cats.map((c) => [Number(c.id), c.category === null ? null : String(c.category)]));
  let totalC = 0n;
  const received = new Map<number, number>();
  for (const l of lines) {
    // خروج من المخزن بنفس شرط الرصيد (مينفعش يطلع أكتر من المتاح).
    await applyStockMovement(tx, { inventoryItemId: Number(l.itemId), movementType: "out", qty: String(l.qty), warehouseId, referenceType: "supplier_return", referenceId: id, notes: `مرتجع مورد ${r.return_number}` });
    const it = itemById.get(Number(l.poItemId));
    if (!it) throw fail(409, "بند أمر الشراء مش موجود");
    const cur = received.get(Number(l.poItemId)) ?? toMilli(Number(it.received));
    received.set(Number(l.poItemId), Math.max(0, cur - toMilli(Number(l.qty))));
    const c = lineCents(String(l.qty), String(l.unitPrice));
    totalC += c;
    const code = stockAccountCode(catOf.get(Number(l.itemId)));
    byAccount.set(code, (byAccount.get(code) ?? 0n) + c);
  }
  if (totalC <= 0n) throw fail(422, "مفيش قيمة تتخصم");
  // الكمية المرجّعة بترجع متبقية على الأمر (للتعويض)، والحالة بتتحسب من جديد.
  for (const [itemId, milli] of received) await tx.execute(sql`update purchase_order_items set received_qty = ${(milli / 1000).toFixed(3)}::numeric where id = ${itemId}`);
  const now = items.map((i) => ({ qty: toMilli(Number(i.qty)), got: received.get(Number(i.id)) ?? toMilli(Number(i.received)) }));
  const poStatus = now.every((n) => n.got >= n.qty) ? "received" : now.some((n) => n.got > 0) ? "partially_received" : "approved";
  await tx.execute(sql`update purchase_orders set status = ${poStatus}, updated_at = now() where id = ${po.id}`);

  // إشعار المدين (ثابت، ترقيم بلا فجوات).
  const dnNumber = await nextPhase0Number(tx, "debit_note");
  const noteLines = lines.map((l) => ({ description: String(l.description), qty: String(l.qty), unitPrice: String(l.unitPrice), total: String(l.amount) }));
  const dn = rowsOf(await tx.execute(sql`
    insert into supplier_debit_notes (debit_note_number, return_id, po_id, supplier_id, issue_date, total, lines, issued_by, issued_by_name)
    values (${dnNumber}, ${id}, ${po.id}, ${po.supplier_id}, ${issueDate}::date, ${centsToString(totalC)}::numeric, ${JSON.stringify(noteLines)}::jsonb, ${a.userId}, ${a.username}) returning id`))[0]!;
  const debitNoteId = Number(dn.id);

  // الدفتر: بس لو الترحيل شغّال واستلام الإيصال نفسه متقيّد (مايتقيّدش عكس لحاجة ماتقيّدتش).
  let posted = false;
  let entryNumber: string | null = null;
  const start = await getAutoPostingStart(tx);
  if (start && issueDate >= start && (await alreadyPosted(tx, SOURCE_PURCHASE_RECEIPT, String(r.receipt_id))) && !(await alreadyPosted(tx, SOURCE_DEBIT_NOTE, String(debitNoteId)))) {
    const ids = await accountIds(tx, [SUPPLIERS_ACCOUNT, ...byAccount.keys()]);
    const je = await postJournalEntry(tx, {
      entryDate: issueDate, description: `إشعار مدين ${dnNumber} (مرتجع مورد ${r.return_number})`,
      lines: debitNoteEntryLines(ids, byAccount, `${po.po_number} / ${dnNumber}`, centsToString), sourceType: SOURCE_DEBIT_NOTE, sourceId: String(debitNoteId), createdBy: a.userId, createdByName: a.username,
    });
    posted = true;
    entryNumber = je.entryNumber;
  }
  await tx.execute(sql`update supplier_returns set status = 'dispatched', debit_note_id = ${debitNoteId}, dispatched_by = ${a.userId}, dispatched_at = now(), updated_at = now() where id = ${id}`);
  await audit(tx, a, "supplier_returns.dispatched", id, { number: r.return_number, debitNote: dnNumber, total: centsToString(totalC), poStatus, ledger: { posted, entryNumber } });
  return { debitNoteId, debitNoteNumber: dnNumber, total: centsToString(totalC), poStatus, ledger: { posted, entryNumber }, requestedBy: nullableId(r.requested_by), number: String(r.return_number) };
}

const HEAD = sql`
  select r.id, r.return_number as number, r.status, r.reason, r.po_id as "poId", p.po_number as "poNumber", r.receipt_id as "receiptId", rc.receipt_number as "receiptNumber",
         c.name as "supplierName", r.warehouse_id as "warehouseId", w.name as "warehouseName", r.debit_total::text as "debitTotal", r.decision_note as "decisionNote",
         d.debit_note_number as "debitNoteNumber", r.debit_note_id as "debitNoteId", r.requested_by as "requestedBy", r.requested_at::text as "requestedAt",
         r.decided_at::text as "decidedAt", r.dispatched_at::text as "dispatchedAt",
         (select count(*)::int from supplier_return_lines l where l.return_id = r.id) as lines
  from supplier_returns r join purchase_orders p on p.id = r.po_id join purchase_receipts rc on rc.id = r.receipt_id
  left join contacts c on c.id = p.supplier_id left join warehouses w on w.id = r.warehouse_id left join supplier_debit_notes d on d.id = r.debit_note_id`;

export async function listReturns(exec: Exec, opts: { status?: string; limit: number }) {
  const status = opts.status ?? null;
  return rowsOf(await exec.execute(sql`${HEAD} where (${status}::text is null or r.status = ${status}) order by r.id desc limit ${opts.limit}`));
}
export async function getReturn(exec: Exec, id: number) {
  const head = rowsOf(await exec.execute(sql`${HEAD} where r.id = ${id}`))[0];
  if (!head) return null;
  return { ...head, lines: await linesOf(exec, id) };
}
/** بنود إيصال متاحة للإرجاع (لشاشة الطلب). */
export async function receiptReturnable(exec: Exec, receiptId: number) {
  const rc = rowsOf(await exec.execute(sql`
    select rc.id, rc.receipt_number as "receiptNumber", rc.status, p.id as "poId", p.po_number as "poNumber", p.status as "poStatus", c.name as "supplierName"
    from purchase_receipts rc join purchase_orders p on p.id = rc.po_id left join contacts c on c.id = p.supplier_id where rc.id = ${receiptId}`))[0];
  if (!rc) return null;
  const lines = rowsOf(await exec.execute(sql`
    select l.id, l.description, l.unit, l.qty_accepted::text as accepted, i.unit_price::text as "unitPrice",
           coalesce((select sum(x.qty) from supplier_return_lines x join supplier_returns r on r.id = x.return_id
                     where x.receipt_line_id = l.id and r.status in ('requested','approved','dispatched')), 0)::text as committed
    from purchase_receipt_lines l join purchase_order_items i on i.id = l.po_item_id
    where l.receipt_id = ${receiptId} and coalesce(l.qty_accepted, 0) > 0 order by l.id`));
  return { receipt: rc, lines: lines.map((l) => ({ ...l, returnable: (returnableMilli(String(l.accepted), [{ status: "requested", qty: String(l.committed) }]) / 1000).toFixed(3) })) };
}
export async function getDebitNote(exec: Exec, id: number) {
  return rowsOf(await exec.execute(sql`
    select d.id, d.debit_note_number as "debitNoteNumber", d.return_id as "returnId", p.po_number as "poNumber", c.name as "supplierName", d.issue_date::text as "issueDate",
           d.total::text as total, d.lines, d.issued_by_name as "issuedByName", d.issued_at::text as "issuedAt"
    from supplier_debit_notes d join purchase_orders p on p.id = d.po_id left join contacts c on c.id = d.supplier_id where d.id = ${id}`))[0] ?? null;
}
export { totalCents };
