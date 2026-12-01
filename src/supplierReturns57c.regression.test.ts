import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const mig = read("migrations/0116_supplier_returns.sql");
const lib = read("src/lib/supplierReturns.ts");
const route = read("src/routes/supplierReturns.ts");

describe("57ج: الهجرة 0116", () => {
  it("الجداول والترقيم والحمايات", () => {
    for (const t of ["supplier_returns", "supplier_return_lines", "supplier_debit_notes"]) expect(mig).toContain(`CREATE TABLE IF NOT EXISTS "${t}"`);
    expect(mig).toContain("'supplier_return', 'RTV-'");
    expect(mig).toContain("'debit_note', 'DN-'");
    expect(mig).toContain("UNIQUE (\"return_id\", \"receipt_line_id\")");
    expect(mig).toContain('"return_id" integer NOT NULL UNIQUE REFERENCES "supplier_returns"');
    expect(mig).toContain("EXECUTE FUNCTION inv_immutable()");
    expect(mig).toContain("RTV_NO_DELETE");
    expect(mig).toContain("RTV_CLOSED");
    expect(mig).toContain("RTV_FLOW");
    expect(mig).toContain("Rollback");
  });
  it("مسار الحالات في التريجر زي الكود بالظبط", () => {
    expect(mig).toContain("OLD.status = 'requested' AND NEW.status IN ('approved','rejected','cancelled')");
    expect(mig).toContain("OLD.status = 'approved'  AND NEW.status IN ('dispatched','cancelled')");
    expect(mig).toContain("OLD.status IN ('dispatched','rejected','cancelled')");
  });
  it("الكمية والسعر والسبب بقيود في القاعدة", () => {
    expect(mig).toContain('"qty" numeric(14,3) NOT NULL CHECK ("qty" > 0)');
    expect(mig).toContain('char_length(btrim("reason")) >= 3');
    expect(mig).toContain('CHECK ("total" > 0)');
  });
  it("الهجرة backward-compatible: مفيش DROP ولا تعديل على جداول موجودة", () => {
    const body = mig.split("\n").filter((l) => !l.startsWith("--")).join("\n");
    expect(body).not.toMatch(/\bALTER TABLE\b/);
    expect(body).not.toMatch(/DROP (TABLE|COLUMN)/);
  });
});

describe("57ج: الخدمة (lib)", () => {
  it("الطلب والصرف في نفس معاملة المتصل مع قفل أمر الشراء", () => {
    expect(lib).toContain("from purchase_orders where id = ${rc.po_id} for update");
    expect(lib).toContain("from purchase_orders where id = ${r.po_id} for update");
    expect(lib).toContain("from supplier_returns where id = ${id} for update");
    expect(lib).toContain("from purchase_order_items where po_id = ${po.id} for update");
    expect(lib).not.toContain("db.transaction");
  });
  it("الصرف: خروج مخزون + تعديل المستلم على الأمر + إشعار مدين + قيد عكسي بنفس سعر الاستلام", () => {
    expect(lib).toContain('movementType: "out"');
    expect(lib).toContain('referenceType: "supplier_return"');
    expect(lib).toContain("update purchase_order_items set received_qty");
    expect(lib).toContain('"partially_received"');
    expect(lib).toContain("insert into supplier_debit_notes");
    expect(lib).toContain("alreadyPosted(tx, SOURCE_PURCHASE_RECEIPT, String(r.receipt_id))");
    expect(lib).toContain("debitNoteEntryLines(");
  });
  it("الفصل بين الطالب والمعتمد والصارف، وفحص الفترة المقفولة، ونطاق المخزن", () => {
    expect(lib).toContain("deciderAllowed(a.role, a.userId");
    expect(lib).toContain("dispatcherAllowed(a.role, a.userId");
    expect(lib).toContain("gl_periods");
    expect(lib).toContain("inScope(a.scope, warehouseId)");
  });
  it("كل خطوة بتتسجّل في الـaudit", () => {
    for (const k of ["requested", "approved", "rejected", "cancelled", "dispatched"]) expect(lib).toContain(`supplier_returns.${k}`);
  });
  it("الإرجاع مقيّد بالمقبول من الإيصال (مش بإجمالي الأمر) ويحسب الطلبات الشغالة", () => {
    expect(lib).toContain("returnableMilli(");
    expect(lib).toContain("الكمية أكبر من المتاح للإرجاع");
    expect(lib).toContain('rc.status !== "accepted" && rc.status !== "partially_accepted"');
  });
});

describe("57ج: الراوتر", () => {
  it("كل مسار ليه حارس أدوار، والـ9 مسارات موجودة", () => {
    const paths = [...route.matchAll(/router\.(get|post)\("([^"]+)"/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`);
    expect(paths.sort()).toEqual([
      "GET /debit-notes/:id", "GET /supplier-returns", "GET /supplier-returns/:id", "GET /supplier-returns/receipt/:receiptId", "POST /supplier-returns",
      "POST /supplier-returns/:id/approve", "POST /supplier-returns/:id/cancel", "POST /supplier-returns/:id/dispatch", "POST /supplier-returns/:id/reject",
    ]);
    expect(route.match(/requireRole\(/g)!.length).toBeGreaterThanOrEqual(8);
  });
  it("مسار receipt بيتعرّف قبل :id، ومركّب في main.ts", () => {
    expect(route.indexOf('"/supplier-returns/receipt/:receiptId"')).toBeLessThan(route.indexOf('"/supplier-returns/:id"'));
    expect(read("src/main.ts")).toContain("apiRouter.use(supplierReturnsRouter)");
  });
  it("الإشعارات بعد الـcommit ورسائل التريجر بتتحوّل لـ409", () => {
    expect(route).toContain('dbMessageHas(e, "RTV_CLOSED")');
    expect(route.indexOf("db.transaction")).toBeLessThan(route.indexOf("await notifyRole"));
  });
});

describe("57ج: الدفتر وفحص الصحة والفحص الحي", () => {
  it("مصدر القيد debit_note ظاهر في دفتر الأستاذ", () => {
    expect(read("web/src/staff/Ledger.tsx")).toContain('"debit_note"');
    expect(read("web/src/copy/ledger.ts")).toContain("lg.src.debit_note");
  });
  it("فحص الصحة وfحص check-warehouses بيغطّوا 0116", () => {
    expect(read("src/lib/systemHealth.ts")).toContain('id: "supplier_returns_stale"');
    expect(read("scripts/check-warehouses.mjs")).toContain("هجرة 0116");
  });
});
