/** @format */
// خطة مسار المخازن W2: حركات كل مخزن، التجميع للإدارة (movements.viewAll)، العكس بدل الحذف، وقفل الأمين غير المعيّن.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "./lib/actionRegistry";
import { getNavForRole } from "./lib/departments";
import { inScope, scopeFor } from "./lib/warehouseAccess";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const routes = strip(read("src/routes/movements.ts"));
const action = (k: string) => ACTION_REGISTRY.find((a) => a.key === k);

describe("W2 — الهجرة 0117", () => {
  const sql = strip(read("migrations/0117_stock_movements_reversal.sql").replace(/^--.*$/gm, ""));
  it("فهرس فريد جزئي للعكس وفهرس الرصيد، إضافات فقط", () => {
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_reversal_uniq"');
    expect(sql).toMatch(/\("reference_id"\) WHERE "reference_type" = 'reversal'/);
    expect(sql).toContain('"stock_movements_item_wh_idx"');
    expect(sql).not.toMatch(/DROP |TRUNCATE|DELETE FROM|ALTER TABLE/i);
  });
  it("الفحص الحي بيغطي 0117", () => {
    const c = read("scripts/check-warehouses.mjs");
    expect(c).toContain("هجرة 0117");
    expect(c).toContain("stock_movements_reversal_uniq");
  });
});

describe("W2 — الصلاحيات", () => {
  it("movements.viewAll للرئيس والمدير التنفيذي بس افتراضيًا، والغير بالمنح الفردي", () => {
    expect([...action("movements.viewAll")!.defaultRoles].sort()).toEqual(["chairman", "executive_manager"]);
  });
  it("movements.reverse مش للأمين، وحذف الحركة اتوصف إنه متوقف", () => {
    const r = [...action("movements.reverse")!.defaultRoles];
    expect(r).toContain("warehouse_manager");
    expect(r).not.toContain("storekeeper");
    expect(action("movements.delete")!.label).toContain("متوقف");
  });
  it("أمين من غير تعيين مايشوفش حاجة، والمعيّن يشوف مخازنه، والباقي الكل", () => {
    expect(scopeFor("storekeeper", [])).toEqual([]);
    expect(inScope(scopeFor("storekeeper", []), 1)).toBe(false);
    expect(scopeFor("storekeeper", [3])).toEqual([3]);
    expect(scopeFor("warehouse_manager", [])).toBe("all");
    expect(scopeFor("chairman", [])).toBe("all");
  });
});

describe("W2 — مسارات السيرفر", () => {
  it("التجميع بـrequirePermission(viewAll) مش requireRole (عشان المنح الفردي يشتغل)", () => {
    expect(routes).toMatch(/router\.get\("\/stock-movements", requireAuth, requirePermission\("movements\.viewAll"\)/);
    expect(routes).not.toContain("requireRole");
  });
  it("مفيش select مفتوح على كل الحركات، والاستعلام بترقيم وحد أقصى", () => {
    expect(routes).not.toMatch(/db\.select\(\)\.from\(stockMovementsTable\)\s*\.\$dynamic/);
    expect(routes).toContain("limit ${o.limit + 1}");
    const core = read("src/lib/movementsCore.ts");
    expect(core).toContain("MAX_LIMIT = 200");
  });
  it("حركات المخزن والتفاصيل بتفحص النطاق (BOLA)، والتفاصيل مابترجّعش السعر", () => {
    expect(routes).toContain('router.get("/warehouses/:id/movements"');
    expect(routes).toContain("readableWarehouses(req)");
    expect(routes).toMatch(/access\.all \|\| \(movement\.warehouseId \? access\.ids\.includes\(movement\.warehouseId\) : access\.legacyNull\)/);
    expect(routes).toContain("unitPrice: _hidden");
  });
  it("العكس: صلاحية، سبب، نفس المخزن، مرة واحدة، تدقيق، وتعامل مع التعارض", () => {
    expect(routes).toMatch(/router\.post\("\/stock-movements\/:id\/reverse", requireAuth, requirePermission\("movements\.reverse"\)/);
    expect(routes).toContain("reasonOk(reason)");
    expect(routes).toContain("warehouseId: m.warehouseId");
    expect(routes).toContain("referenceType: REVERSAL_REF");
    expect(routes).toContain('.for("update")');
    expect(routes).toContain('actionKey: "movements.reverse"');
    expect(routes).toContain('"23505"');
    expect(routes).toContain("respectReserved: true");
  });
  it("الحذف اتوقف (410) ومفيش مسار بيمسح الحركة أو بيرميها في السلة", () => {
    expect(routes).toMatch(/router\.delete\("\/stock-movements\/:id", requireAuth, \(_req, res\) => \{\s*res\.status\(410\)/);
    expect(routes).not.toContain("moveToTrash");
    expect(routes).not.toContain(".delete(stockMovementsTable)");
  });
  it("الحركة اليدوية: المخزن إجباري لما يبقى فيه أكتر من مخزن نشط", () => {
    expect(routes).toContain("warehouseRequired(n, data.warehouseId)");
  });
  it("/access بيتعرّف قبل /:id عشان مايتاخدش كرقم", () => {
    expect(routes.indexOf('"/stock-movements/access"')).toBeGreaterThan(-1);
    expect(routes.indexOf('"/stock-movements/access"')).toBeLessThan(routes.indexOf('"/stock-movements/:id"'));
  });
  it("لوحة الصحة بتنبّه على الأمناء غير المعيّنين", () => {
    expect(read("src/lib/systemHealth.ts")).toContain('id: "storekeepers_unassigned"');
  });
});

describe("W2 — الواجهة والقايمة", () => {
  const ui = ["web/src/staff/MovementsPanel.tsx", "web/src/staff/StockMovements.tsx", "web/src/staff/movementsCore.ts"];
  it("مفيش حرف عربي في كود الواجهة الجديد", () => {
    for (const f of ui) expect(strip(read(f)), f).not.toMatch(/[؀-ۿ]/);
  });
  it("StockMoves القديم (المسح) اتشال، والمخزون بيحوّل الرابط القديم ومفيش استدعاء DELETE للحركات", () => {
    expect(existsSync(resolve(__dirname, "..", "web/src/staff/StockMoves.tsx"))).toBe(false);
    const stock = read("web/src/staff/Stock.tsx");
    expect(stock).not.toContain("StockMoves");
    expect(stock).toContain('navigate("/staff/stock-movements"');
    for (const f of ui) expect(read(f)).not.toMatch(/api\.delete/);
  });
  it("تبويب الحركات جوه المخزن الواحد، وصفحة الحركات بحارس أدوار مطابق للقايمة", () => {
    expect(read("web/src/staff/Warehouses.tsx")).toContain('t("mvx.tab")');
    expect(read("web/src/app/App.tsx")).toContain("<RoleGuard roles={STOCK_MOVEMENT_PAGE_ROLES}>");
    const roles = read("web/src/staff/staffRoles.ts");
    const list = [...(/STOCK_MOVEMENT_PAGE_ROLES = \[([^\]]*)\]/.exec(roles)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(list).toEqual(["chairman", "executive_manager", "storekeeper", "warehouse_manager"]);
    for (const role of list) {
      const hit = getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).find((p) => p.id === "movements");
      expect(hit?.href, role).toBe("/v2/staff/stock-movements");
    }
    for (const role of ["buyer", "purchasing_manager", "sales_manager", "accountant"])
      expect(getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).some((p) => p.id === "movements"), role).toBe(false);
  });
  it("الواجهة بتستعمل مسارات السيرفر الجديدة بالظبط", () => {
    const p = read("web/src/staff/MovementsPanel.tsx");
    for (const s of ["/warehouses/${warehouseId}/movements", '"/stock-movements"', "/stock-movements/${rev.id}/reverse"]) expect(p, s).toContain(s);
    expect(read("web/src/staff/StockMovements.tsx")).toContain('"/stock-movements/access"');
  });
});
