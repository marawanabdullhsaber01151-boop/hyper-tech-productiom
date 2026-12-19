import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(p, "utf8");
const route = src("src/routes/wipItems.ts");

describe("W7-2: بيانات الوسيط", () => {
  it("المسار متسجّل في main وبصلاحية قراءة الإنتاج", () => {
    expect(src("src/main.ts")).toMatch(/apiRouter\.use\(wipItemsRouter\)/);
    expect(route).toMatch(/requireRole\(\.\.\.ACCESS\.productionWorkflowRead\)/);
  });
  it("قراءة بس ومن غير سعر ولا تكلفة", () => {
    expect(route).not.toMatch(/router\.(post|patch|put|delete)/);
    expect(route).not.toMatch(/unit_cost|unitCost|price|cost/i);
  });
  it("الرصيد من صنف مخزون واحد بس (مفيش تكرار صفوف) والاستخدام من وصفات تامة فعّالة بس", () => {
    expect(route).toMatch(/left join lateral/);
    expect(route).toMatch(/limit 1\) inv on true/);
    expect(route).toMatch(/rf\.item_type = 'finished_good'/);
    expect(route).toMatch(/r2\.is_active/);
  });
  it("أعمدة SQL موجودة فعلًا في السكيما", () => {
    const bom = src("src/db/schema/bom.ts");
    expect(bom).toMatch(/"is_active"/);
    expect(bom).toMatch(/"foundation_item_id"/);
    expect(bom).toMatch(/"inventory_item_id"/);
    expect(src("src/db/schema/inventory.ts")).toMatch(/"foundation_item_id"/);
    expect(src("src/db/schema/foundation.ts")).toMatch(/"min_stock"/);
  });
});

describe("W7-3: اقتراح إنتاج الوسيط عند النقص", () => {
  const wf = src("src/routes/production-workflow.ts");
  const lib = src("src/lib/wipItems.ts");
  it("فحص الخامات بيرجّع وصفة الوسيط لكل خامة", () => {
    expect(wf).toMatch(/wipSuggestionsFor\(db, materials\.map/);
    // ADR 0072: الاقتراح بيتقري مرة وبيتضاف له الأوامر الجارية والنقص الصافي
    expect(wf).toMatch(/const sug = wipSuggestions\.get\(m\.inventoryItemId\) \?\? null/);
    expect(wf).toMatch(/wip: sug \? \{ \.\.\.sug, openOrders: kids/);
  });
  it("الاقتراح من أصناف فئتها وسيط ووصفة فعّالة بس، والأحدث أولًا", () => {
    expect(lib).toMatch(/eq\(inventoryItemsTable\.category, WIP_INVENTORY_CATEGORY\)/);
    expect(lib).toMatch(/eq\(bomRecipesTable\.isActive, true\)/);
    expect(lib).toMatch(/orderBy\(desc\(bomRecipesTable\.id\)\)/);
  });
});
