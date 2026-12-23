// lesson:L19 — تعديل الصنف الأساسي لازم يوصل المخزن والوصفات (مش أوامر الإنتاج الشغالة) والوحدة محمية (ADR 0076)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L19 foundation → stock/recipes sync", () => {
  const routes = read("./routes/foundation.ts");
  const sync = read("./lib/foundationSync.ts");

  it("التعديل المباشر والاعتماد الاتنين بيزامنوا جوّه نفس الـtransaction", () => {
    expect(routes.match(/syncFoundationItemToStock\(tx, id, snap\(before\), snap\(row!\)\)/g)?.length).toBe(2);
    expect(routes).toContain("syncFoundationItemToStock(tx, id, snap(before), snap(row!))");
    expect(routes).toContain('"synced_to_stock"');
  });

  it("المزامنة بتحدّث المخزن والوصفات وأسماء المكوّنات ومابتلمسش أوامر الإنتاج", () => {
    for (const s of ["inventoryItemsTable", "bomRecipesTable", "bomRecipeItemsTable"]) expect(sync).toContain(`.update(${s})`);
    expect(sync).not.toMatch(/update\(productionWorkflowOrdersTable|update\(productionOrdersTable/);
  });

  it("تغيير الوحدة ممنوع مع رصيد أو شراء مفتوح أو إنتاج شغّال", () => {
    expect(sync).toContain('code: "UNIT_CHANGE_BLOCKED"');
    for (const r of ["STOCK_ON_HAND", "OPEN_PURCHASE", "OPEN_PRODUCTION"]) expect(sync).toContain(r);
    expect(sync).toContain("UNIT_CHANGE_BLOCKED");
    expect(sync).toContain('code: "CODE_TAKEN_IN_STOCK"');
  });
});
