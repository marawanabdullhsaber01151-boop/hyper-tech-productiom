/** @format */
// ADR 0066: إلغاء فاتورة أمر بيع لما العميل يلغي. الفاتورة ثابتة (مفيش تعديل ولا حذف)، فالإلغاء سجل عكسي ثابت في sales_invoice_cancellations.
// الفاتورة بتغطي أمر بيع كامل، فبنلغيها لما كل أسطر الأمر تبقى ملغية (ملغي عادي أو ملغي من العميل). لو لسه فيه أسطر شغالة، ده إلغاء جزئي
// ومحتاج إشعار دائن بالسطر ده (مسار المرتجعات الموجود)، فبنرجّع "partial" والمتصل ينبّه المحاسب.
import { sql } from "drizzle-orm";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;

export type InvoiceCancelOutcome = "no_invoice" | "partial" | "cancelled" | "already";

/** قرار صافي (قابل للاختبار): هل كل الأسطر ملغية؟ */
export function invoiceCancelDecision(input: { hasInvoice: boolean; alreadyCancelled: boolean; liveSiblings: number }): InvoiceCancelOutcome {
  if (!input.hasInvoice) return "no_invoice";
  if (input.alreadyCancelled) return "already";
  return input.liveSiblings > 0 ? "partial" : "cancelled";
}

/** لازم تتنادى جوه نفس معاملة تسجيل الإلغاء على سطر الإنتاج (بعد ما العلامة اتكتبت). */
export async function cancelInvoiceForSalesOrder(
  tx: Exec,
  salesOrderId: number | null | undefined,
  info: { source: "customer_late_cancel" | "customer_cancel"; productionOrderId: number; reason: string | null; actorName: string | null },
): Promise<InvoiceCancelOutcome> {
  if (!salesOrderId) return "no_invoice";
  const inv = (await tx.execute(sql`
    select i.id, exists (select 1 from sales_invoice_cancellations c where c.invoice_id = i.id) as cancelled
    from sales_invoices i where i.order_id = ${salesOrderId} for update`)) as { rows: Array<{ id: number; cancelled: boolean }> };
  const row = inv.rows[0];
  const live = (await tx.execute(sql`
    select count(*)::int as n from production_workflow_orders
    where sales_order_id = ${salesOrderId} and workflow_status <> 'cancelled' and customer_cancelled_at is null`)) as { rows: Array<{ n: number }> };
  const outcome = invoiceCancelDecision({ hasInvoice: !!row, alreadyCancelled: !!row?.cancelled, liveSiblings: live.rows[0]?.n ?? 0 });
  if (outcome === "cancelled" && row) {
    await tx.execute(sql`
      insert into sales_invoice_cancellations (invoice_id, order_id, source, production_order_id, reason, cancelled_by_name)
      values (${row.id}, ${salesOrderId}, ${info.source}, ${info.productionOrderId}, ${info.reason}, ${info.actorName})
      on conflict (invoice_id) do nothing`);
  }
  return outcome;
}
