/** @format */
// المخازن - المرحلة د: الجرد الدوري (ABC) والتسويات بموافقة (الهجرة 0113، المسارات، الدوال، الإعداد، القوايم). من غير قاعدة بيانات.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTING_DEFS } from "./domain/settings-registry";
import { getNavForRole } from "./lib/departments";

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const mig = read("migrations/0113_stock_counts.sql");
const code = mig.split("\n").filter((l) => !l.startsWith("--")).join("\n");
const routes = read("src/routes/stockCounts.ts");
const lib = read("src/lib/stockCounts.ts");

describe("الهجرة 0113", () => {
  it("بعد 0112 مباشرة، فيها Rollback، ومتوافقة للخلف (جداول جديدة بس)", () => {
    const files = readdirSync(resolve(root, "migrations")).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const i = files.indexOf("0113_stock_counts.sql");
    expect(i).toBeGreaterThan(0);
    expect(files[i - 1]).toMatch(/^0112_/);
    expect(mig).toMatch(/Rollback:/);
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "stock_counts"/);
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "stock_count_lines"/);
    expect(code).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM|ALTER TABLE/i);
  });
  it("القاعدة بتمنع: حالة غلط، فئة غلط، مستوى غلط، كمية معدودة سالبة، تكرار الصنف، وجردين مفتوحين لنفس المخزن", () => {
    expect(code).toContain(`CHECK ("status" IN ('open', 'submitted', 'approved', 'rejected', 'cancelled'))`);
    expect(code).toContain(`"abc_class" IN ('A', 'B', 'C')`);
    expect(code).toContain(`"approval_level" IN ('none', 'manager', 'top')`);
    expect(code).toContain(`"counted_qty" >= 0`);
    expect(code).toContain(`UNIQUE ("count_id", "item_id")`);
    expect(code).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_one_open_per_wh" ON "stock_counts" ("warehouse_id") WHERE "status" IN ('open', 'submitted')`);
  });
  it("السطور بتتمسح مع الجرد، والـtrigger بيمنع تعديل المقفول وتغيير المخزن والقفز من مفتوح لمعتمد", () => {
    expect(code).toMatch(/"count_id" integer NOT NULL REFERENCES "stock_counts"\("id"\) ON DELETE CASCADE/);
    expect(code).toContain("CREATE TRIGGER sc_guard_trg BEFORE UPDATE ON stock_counts");
    expect(code).toContain("SC_CLOSED");
    expect(code).toContain("SC_FLOW");
  });
});

describe("الإعداد: حد اعتماد التسوية", () => {
  it("stock.adjust_threshold رقم صحيح افتراضي 5000 وقابل للتعديل", () => {
    const d = SETTING_DEFS.find((x) => x.key === "stock.adjust_threshold");
    expect(d).toBeTruthy();
    expect(d!.type).toBe("int");
    expect(d!.default).toBe("5000");
    expect(routes).toContain('(await loadSettingValues())["stock.adjust_threshold"]');
  });
});

describe("مسارات /stock-counts", () => {
  it("متركّبة في main، وكل مسار فيه requireAuth + requireRole", () => {
    expect(read("src/main.ts")).toContain("apiRouter.use(stockCountsRouter)");
    const defs = [...routes.matchAll(/router\.(get|post|patch|put|delete)\(\s*"([^"]+)",([^\n]*)/g)];
    expect(defs.length).toBe(9);
    for (const d of defs) {
      expect(d[3], `${d[1]} ${d[2]}`).toContain("requireAuth");
      expect(d[3], `${d[1]} ${d[2]}`).toContain("requireRole(");
    }
  });
  it("/abc قبل /:id (عشان abc مايتفسّرش رقم)", () => {
    expect(routes.indexOf('"/stock-counts/abc"')).toBeGreaterThan(0);
    expect(routes.indexOf('"/stock-counts/abc"')).toBeLessThan(routes.indexOf('router.get("/stock-counts/:id"'));
  });
  it("الاعتماد والرفض لمدير المخازن والإدارة بس (مش أمين المخزن)، والعدّ للأدوار الفاعلة", () => {
    for (const p of ["approve", "reject"]) {
      const line = routes.split("\n").find((l) => l.includes(`"/stock-counts/:id/${p}"`))!;
      expect(line).toContain('requireRole("chairman", "executive_manager", "warehouse_manager")');
      expect(line).not.toContain("storekeeper");
    }
    for (const p of ['"/stock-counts",', '"/stock-counts/:id/lines"', '"/stock-counts/:id/submit"', '"/stock-counts/:id/cancel"']) {
      const line = routes.split("\n").find((l) => l.includes(p) && /router\.(post|patch)\(/.test(l))!;
      expect(line, p).toContain("COUNT_ACT_ROLES");
    }
  });
  it("كل خطوة في معاملة، والإشعارات بعد الـcommit مش جواها", () => {
    expect((routes.match(/db\.transaction\(/g) ?? []).length).toBe(6);
    expect(routes).not.toMatch(/notify\w+\(tx/);
    expect(routes.indexOf("notifyRole(")).toBeGreaterThan(routes.indexOf("submitCount(tx,"));
  });
  it("قيم الفروق والتكلفة مخفية عن أمين المخزن (بتتفلتر في القايمة والتفاصيل والتسليم)", () => {
    expect(routes).toContain("COUNT_VALUE_ROLES");
    expect(routes).toContain("totalDiffValue: seesValue(role) ? r.totalDiffValue : null");
    expect(routes).toContain("unitCost: v ? l.unitCost : null");
    expect(routes).toContain("totalValue: seesValue(req.user!.role) ? r.totalValue : null");
  });
  it("الجرد ظاهر لنوع مخزنه ونطاق الأمين، وغيره 404", () => {
    expect(routes).toContain("(kindsFor(role) as string[]).includes(w.kind) && inScope(scope, w.id)");
    expect(routes).toContain('res.status(404).json({ error: { message: "الجرد غير موجود" } })');
  });
});

describe("منطق الدوال", () => {
  it("بدء الجرد: نطاق الأمين، مخزن نشط، جرد مفتوح واحد، لقطة الأرصدة، وسقف الأصناف", () => {
    expect(lib).toContain("inScope(a.scope, w.id)");
    expect(lib).toContain("w.active");
    expect(lib).toContain("فيه جرد لسه مفتوح على المخزن ده");
    expect(lib).toContain("MAX_COUNT_LINES");
    expect(lib).toContain("systemQty: b.qty");
  });
  it("كل خطوة بتقفل الجرد FOR UPDATE وبتراجع حالته", () => {
    expect(lib).toContain('.for("update")');
    expect(lib).toContain('c.status !== "submitted"');
    expect(lib).toContain('if (c.status !== "open")');
  });
  it("الاعتماد بيطبّق الفرق كحركة دخول/خروج في مخزن الجرد مربوطة بالجرد (مش رصيد مطلق)", () => {
    expect(lib).toContain('movementType: delta > 0 ? "in" : "out"');
    expect(lib).toContain("toMilli(l.countedQty) - toMilli(l.systemQty)");
    expect(lib).toContain('referenceType: "stock_count"');
    expect(lib).toContain("warehouseId: c.warehouseId");
    expect(lib).not.toContain("respectReserved"); // التسوية بتصحّح الفعلي حتى لو فيه محجوز
  });
  it("مستوى الاعتماد ومنع اعتماد اللي سلّم بنفسه من deciderAllowed، والرفض والإلغاء بسبب", () => {
    expect(lib).toContain("deciderAllowed(a.role, a.userId, c.submittedBy, level)");
    expect(lib).toContain("approvalLevel(plan.totalValue, plan.unknownCost, hasDiff, threshold)");
    expect(lib.match(/reasonProblem\(reason\)/g)?.length).toBe(2);
  });
  it("جرد من غير فروق بيتقفل معتمد من غير أي حركة", () => {
    const i = lib.indexOf('if (level === "none")');
    expect(i).toBeGreaterThan(0);
    const block = lib.slice(i, lib.indexOf("await tx.update(stockCountsTable).set({ status: \"submitted\", submittedBy: a.userId, submittedAt: now, totalDiffValue: plan"));
    expect(block).not.toContain("applyStockMovement");
    expect(block).toContain('status: "approved"');
  });
  it("تصنيف ABC من الاستهلاك (خروج) آخر 90 يوم بدون التحويلات وتسويات الجرد", () => {
    expect(lib).toContain("m.movement_type = 'out'");
    expect(lib).toContain("NOT LIKE 'warehouse_transfer%'");
    expect(lib).toContain("<> 'stock_count'");
    expect(lib).toContain("ABC_WINDOW_DAYS");
  });
  it("كل خطوة بتتسجّل في التدقيق جوه نفس المعاملة", () => {
    for (const k of ["created", "submitted", "approved", "rejected", "cancelled"]) expect(lib).toContain(`"stock_counts.${k}"`);
    expect(lib).toContain("executor: tx");
  });
});

describe("القوايم والصحة والتنظيف", () => {
  it("صفحة «الجرد والتسويات» في قسم إدارة المخازن لأدوار المخازن", () => {
    for (const role of ["chairman", "warehouse_manager", "storekeeper"] as const) {
      const d = getNavForRole(role).find((x) => x.id === "warehouse-mgmt");
      const sf = d?.subFunctions.find((s) => s.id === "wh-counts");
      expect(sf, role).toBeTruthy();
      expect(sf!.pages[0]!.href).toBe("/v2/staff/stock-counts");
    }
    expect(getNavForRole("hr").find((x) => x.id === "warehouse-mgmt")).toBeUndefined();
  });
  it("فحص الصحة للجرد المتأخر، ومسح البيانات يشمل الجرد", () => {
    expect(read("src/lib/systemHealth.ts")).toContain('id: "stock_counts_stale",\n    group: "stock",');
    const w = read("src/lib/wipe.ts");
    expect(w.indexOf('"stock_counts"')).toBeGreaterThan(0);
    expect(w.indexOf('"stock_counts"')).toBeLessThan(w.indexOf('wipe("stock_movements"'));
  });
});
