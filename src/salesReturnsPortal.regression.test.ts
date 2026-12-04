/** @format */
// مرتجع فاتورة طلب بوابة: بنود البوابة من غير inventory_item_id، والصنف بيتحدد من أمر الإنتاج ووصفة التصنيع وصنف البيانات الأساسية.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const lib = read("src/lib/salesReturns.ts");
const route = read("src/routes/salesReturns.ts");

describe("مرتجع طلب البوابة", () => {
  it("المحدد المشترك بيمشي الوصفة ← صنف البيانات الأساسية ← صنف المخزون", () => {
    const i = lib.indexOf("export const returnItemSql");
    const body = lib.slice(i, i + 900);
    expect(body).toContain("coalesce(${alias}.inventory_item_id");
    expect(body).toContain("production_workflow_orders");
    expect(body).toContain("bom_recipes");
    expect(body).toContain("ii.foundation_item_id = b.foundation_item_id");
    expect(body).toContain("sales_order_id = ${alias}.order_id");
    expect(body).toContain("count(distinct ii.id) = 1");
  });
  it("شاشة البحث وإنشاء المرتجع بيستخدموا نفس المحدد", () => {
    expect(route).toContain('returnItemSql("soi")} is not null');
    expect(lib).toContain('${returnItemSql("soi")} as "itemId"');
  });
  it("مفيش تغيير في حجز/خصم مخزون بيع البوابة (البند يفضل من غير ربط)", () => {
    const portal = read("src/routes/portal-orders.ts");
    const i = portal.indexOf("insert(salesOrderItemsTable).values({");
    expect(portal.slice(i, i + 300)).not.toContain("inventoryItemId");
  });
});
