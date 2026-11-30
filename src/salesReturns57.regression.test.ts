import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("57أ: مرتجعات العملاء وإشعار الدائن", () => {
  const mig = read("migrations/0115_sales_returns.sql");
  it("الهجرة: جداول جديدة بس، قيود في القاعدة، إشعار الدائن ثابت، مسار الحالات محروس، ومعاها Rollback", () => {
    for (const t of ["sales_returns", "sales_return_lines", "sales_credit_notes"]) expect(mig).toContain(`CREATE TABLE IF NOT EXISTS "${t}"`);
    expect(mig).toContain("EXECUTE FUNCTION inv_immutable()");
    expect(mig).toContain("SR_FLOW");
    expect(mig).toContain("SR_CLOSED");
    expect(mig).toContain("sales_return_lines_split_chk");
    expect(mig).toContain("\"return_id\" integer NOT NULL UNIQUE REFERENCES \"sales_returns\"(\"id\")");
    expect(mig).toContain("'sales_return'");
    expect(mig).toContain("'credit_note'");
    expect(mig).toContain("Rollback");
    expect(mig).not.toMatch(/DROP TABLE IF EXISTS "?(sales_orders|sales_invoices|inventory_items)/);
    expect(mig).not.toMatch(/ALTER TABLE "?(sales_orders|sales_invoices|inventory_items)/);
  });
  const lib = read("src/lib/salesReturns.ts");
  it("كل الدوال بتاخد tx والقفل على صف الأمر قبل أي حساب تراكمي", () => {
    for (const fn of ["createReturn", "receiveReturn", "inspectReturn", "approveReturn", "rejectReturn", "cancelReturn"]) expect(lib).toMatch(new RegExp(`export async function ${fn}\\(tx: Exec`));
    expect(lib).toContain("from sales_orders where id = ${orderId} for update");
    expect(lib).toContain("from sales_returns where id = ${id} for update");
    expect(lib).not.toContain("db.transaction(");
  });
  it("الاعتماد: الإدارة العليا بس، مفتاح الختم مطلوب، والمخزون والإشعار والقيد في نفس الدالة", () => {
    const approve = lib.slice(lib.indexOf("export async function approveReturn"), lib.indexOf("export async function rejectReturn"));
    expect(approve.indexOf("deciderAllowed(a.role)")).toBeLessThan(approve.indexOf("requireSealKey(env)"));
    expect(approve.indexOf("requireSealKey(env)")).toBeLessThan(approve.indexOf("lockedReturn"));
    expect(approve).toContain("applyStockMovement(tx");
    expect(approve).toContain("insert into sales_credit_notes");
    expect(approve).toContain("postJournalEntry(tx");
    expect(approve).toContain("alreadyPosted(tx, SOURCE_CREDIT_NOTE");
    // السليم بس بيدخل المخزن
    expect(approve).toContain('toMilli(String(l.qtyGood)) > 0');
    expect(approve).toContain('qty: String(l.qtyGood)');
  });
  it("المرتجع بيتحجّز على الفاتورة: لازم فاتورة، وإجمالي الإشعارات ≤ إجمالي الفاتورة", () => {
    expect(lib).toContain("الأمر ده من غير فاتورة");
    expect(lib).toContain("withinInvoice(");
    expect(lib).toContain("إجمالي المرتجعات هيعدّي قيمة الفاتورة");
  });
  const route = read("src/routes/salesReturns.ts");
  it("المسارات: الاعتماد والرفض للإدارة العليا، والاستلام والفحص للمخازن، والطلب للمبيعات", () => {
    expect(route).toMatch(/\/sales-returns\/:id\/approve", requireAuth, requireRole\(\.\.\.RETURN_DECIDE_ROLES\)/);
    expect(route).toMatch(/\/sales-returns\/:id\/reject", requireAuth, requireRole\(\.\.\.RETURN_DECIDE_ROLES\)/);
    expect(route).toMatch(/\/sales-returns\/:id\/receive", requireAuth, requireRole\(\.\.\.RETURN_WAREHOUSE_ROLES\)/);
    expect(route).toMatch(/\/sales-returns\/:id\/inspect", requireAuth, requireRole\(\.\.\.RETURN_WAREHOUSE_ROLES\)/);
    expect(route).toMatch(/router\.post\("\/sales-returns", requireAuth, requireRole\(\.\.\.RETURN_REQUEST_ROLES\)/);
    expect(read("src/main.ts")).toContain("apiRouter.use(salesReturnsRouter)");
  });
  it("المديونية: الفواتير المفتوحة والأعمار بتخصم إشعارات الدائن، وكشف الحساب فيه حركة إشعار، والرصيد الدائن بيتحسب سلفة", () => {
    expect(read("src/lib/payments.ts")).toContain("from sales_credit_notes cn where cn.order_id = o.id");
    expect(read("src/lib/payments.ts")).toContain("creditedByOrder(tx, orderIds)");
    expect(read("src/lib/receivables.ts")).toContain("from sales_credit_notes cn where cn.order_id = o.id");
    expect(read("src/lib/receivables.ts")).toContain('kind: "credit_note"');
    expect(read("src/lib/receivables.ts")).toContain("overpaidByContact(exec)");
    expect(read("src/lib/credit.ts")).toContain("overpaidByContact(exec, contactId)");
    expect(read("src/lib/receivablesCore.ts")).toContain('"invoice" | "credit_note" | "payment"');
  });
  it("الفحص الصحي والتصنيف", () => {
    expect(read("src/lib/systemHealth.ts")).toContain('id: "sales_returns_stale"');
    expect(read("docs/api-routes-allowlist.json")).not.toContain("backlog: واجهة المرتجعات"); // اتشالت في 57ب
  });
});
