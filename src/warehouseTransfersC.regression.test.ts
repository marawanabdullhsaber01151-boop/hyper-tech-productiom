/** @format */
// المخازن - المرحلة ج: التحويلات بين المخازن بتأكيد الطرفين (الهجرة 0112، المسارات، الدالة، القوايم، الصحة). من غير قاعدة بيانات.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getNavForRole } from "./lib/departments";

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const mig = read("migrations/0112_warehouse_transfers.sql");
const code = mig.split("\n").filter((l) => !l.startsWith("--")).join("\n");
const routes = read("src/routes/warehouseTransfers.ts");
const lib = read("src/lib/warehouseTransfers.ts");

describe("الهجرة 0112", () => {
  it("بعد 0111 مباشرة، فيها Rollback، ومتوافقة للخلف (جداول جديدة بس)", () => {
    const files = readdirSync(resolve(root, "migrations")).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const i = files.indexOf("0112_warehouse_transfers.sql");
    expect(i).toBeGreaterThan(0);
    expect(files[i - 1]).toMatch(/^0111_/);
    expect(mig).toMatch(/Rollback:/);
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "warehouse_transfers"/);
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "warehouse_transfer_lines"/);
    expect(code).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM|ALTER TABLE/i);
  });
  it("القاعدة نفسها بتمنع: نفس المخزن، حالة غلط، كمية صفر، استلام أكتر من المرسل، تكرار الصنف", () => {
    expect(code).toContain(`CHECK ("status" IN ('sent', 'received', 'rejected', 'cancelled'))`);
    expect(code).toContain(`CHECK ("from_warehouse_id" <> "to_warehouse_id")`);
    expect(code).toContain(`CHECK ("qty_sent" > 0)`);
    expect(code).toContain(`"qty_received" <= "qty_sent"`);
    expect(code).toContain(`UNIQUE ("transfer_id", "item_id")`);
  });
  it("السطور بتتمسح مع التحويل، والتحويل المقفول ماينفعش يتعدّل (trigger)", () => {
    expect(code).toMatch(/"transfer_id" integer NOT NULL REFERENCES "warehouse_transfers"\("id"\) ON DELETE CASCADE/);
    expect(code).toContain("CREATE TRIGGER wt_guard_trg BEFORE UPDATE ON warehouse_transfers");
    expect(code).toContain("WT_CLOSED");
  });
});

describe("مسارات /warehouse-transfers", () => {
  it("متركّبة في main، وكل مسار فيه requireAuth + requireRole", () => {
    expect(read("src/main.ts")).toContain("apiRouter.use(warehouseTransfersRouter)");
    const defs = [...routes.matchAll(/router\.(get|post|patch|put|delete)\(\s*"([^"]+)",([^\n]*)/g)];
    expect(defs.length).toBe(6);
    for (const d of defs) {
      expect(d[3], `${d[1]} ${d[2]}`).toContain("requireAuth");
      expect(d[3], `${d[1]} ${d[2]}`).toContain("requireRole(");
    }
  });
  it("الكتابة (إرسال/استلام/رفض/إلغاء) محصورة في أدوار التحويل، والقراءة في أدوار المخازن", () => {
    for (const p of ['"/warehouse-transfers",', '"/warehouse-transfers/:id/receive"', '"/warehouse-transfers/:id/reject"', '"/warehouse-transfers/:id/cancel"']) {
      const line = routes.split("\n").find((l) => l.includes(`router.post(${p}`) || l.includes(`router.post(\n${p}`));
      expect(line, p).toContain("TRANSFER_ACT_ROLES");
    }
    expect(routes).toContain("requireRole(...WAREHOUSE_VIEW_ROLES)");
  });
  it("كل خطوة في معاملة واحدة، والإشعارات بعد الـcommit مش جواها", () => {
    expect((routes.match(/db\.transaction\(/g) ?? []).length).toBe(4);
    for (const fn of ["sendTransfer", "receiveTransfer", "rejectTransfer", "cancelTransfer"]) expect(routes).toContain(`${fn}(tx,`);
    const post = routes.indexOf('router.post("/warehouse-transfers",');
    expect(routes.indexOf("await notifyReceivers(r.to.id", post)).toBeGreaterThan(routes.indexOf("sendTransfer(tx,", post));
    expect(routes).not.toMatch(/notify\w+\(tx/);
  });
  it("التحويل بيظهر لنوع أي طرف ونطاقه، ومخزن مش في نطاق الأمين = 404 مش تسريب", () => {
    expect(routes).toContain("const visible =");
    expect(routes).toContain("kinds.includes(f.kind) || kinds.includes(t.kind)");
    expect(routes).toContain("inScope(scope, f.id) || inScope(scope, t.id)");
    expect(routes).toContain('res.status(404).json({ error: { message: "التحويل غير موجود" } })');
  });
  it("إيقاف مخزن عليه تحويل مفتوح = 409", () => {
    const w = read("src/routes/warehouses.ts");
    expect(w).toContain("openTransfersCount(tx, id)");
    expect(w).toMatch(/data\.active === false && before\.active && \(await openTransfersCount/);
  });
});

describe("منطق الدوال", () => {
  it("التسليم: خروج من المتاح بس، ترتيب ثابت للأصناف (deadlock)، وفحص نوع الصنف عند المستلم", () => {
    expect(lib).toContain("respectReserved: true");
    expect(lib).toContain(".sort((x, y) => x.itemId - y.itemId)");
    expect(lib).toContain("kindAllowed(it.category, to.kind)");
    expect(lib).toContain("routeProblem(");
    expect(lib).toContain("inScope(a.scope, from.id)");
  });
  it("الاستلام/الرفض/الإلغاء: قفل التحويل FOR UPDATE، بحالة مُرسَل بس، والنقص بيرجع للمرسل", () => {
    expect(lib).toContain('.for("update")');
    expect(lib).toContain('t.status !== "sent"');
    expect(lib).toContain('referenceType: "warehouse_transfer_return"');
    expect(lib).toContain("receiverAllowed(");
    expect(lib).toContain("cancelAllowed(");
    expect(lib).toContain("planReceipt(");
  });
  it("كل خطوة بتتسجّل في التدقيق جوه نفس المعاملة", () => {
    for (const k of ["sent", "received", "rejected", "cancelled"]) expect(lib).toMatch(new RegExp(`warehouse_transfers\\.(\\$\\{status\\}|${k})`));
    expect(lib).toContain("executor: tx");
  });
  it("respectReserved موجود في stock.ts وبيخصم المحجوز", () => {
    const s = read("src/lib/stock.ts");
    expect(s).toContain("respectReserved?: boolean");
  });
});

describe("القوايم والصحة والتنظيف", () => {
  it("صفحة التحويلات في قسم إدارة المخازن لكل أدوار المخازن، وبعد قوايم الأنواع", () => {
    for (const role of ["chairman", "warehouse_manager", "storekeeper", "buyer", "sales_manager"] as const) {
      const d = getNavForRole(role).find((x) => x.id === "warehouse-mgmt");
      const ids = d?.subFunctions.map((s) => s.id) ?? [];
      expect(ids.filter((x) => x !== "wh-returns").slice(-2), role).toEqual(["wh-transfers", "wh-counts"]);
      expect(d!.subFunctions.find((s) => s.id === "wh-transfers")!.pages[0]!.href).toBe("/v2/staff/warehouse-transfers");
    }
    expect(getNavForRole("hr").find((x) => x.id === "warehouse-mgmt")).toBeUndefined();
    expect(read("src/routes/nav.ts")).toContain('if (sf.id === "wh-transfers" || sf.id === "wh-counts" || sf.id === "wh-returns") return sf;');
  });
  it("فحص صحة النظام للتحويلات المتأخرة موجود في مجموعة المخزون", () => {
    const h = read("src/lib/systemHealth.ts");
    expect(h).toContain('id: "transfers_stuck",\n    group: "stock",');
    expect(h).toContain("TRANSFER_STUCK_HOURS");
  });
  it("مسح البيانات بيشمل التحويلات قبل الحركات، وreset-test-data بيحمي تعيينات الأمناء", () => {
    const w = read("src/lib/wipe.ts");
    expect(w.indexOf('"warehouse_transfers"')).toBeGreaterThan(0);
    expect(w.indexOf('"warehouse_transfers"')).toBeLessThan(w.indexOf('wipe("stock_movements"'));
    expect(read("scripts/reset-test-data.mjs")).toContain("warehouse_keepers");
  });
});
