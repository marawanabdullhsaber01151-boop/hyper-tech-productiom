import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const h = readFileSync("src/lib/systemHealth.ts", "utf8");
const block = (id: string) => {
  const i = h.indexOf(`id: "${id}"`);
  expect(i).toBeGreaterThan(0);
  return h.slice(i, h.indexOf("\n  {\n    id:", i + 10));
};

describe("T3: فحوص صحة تكشف آثار الانتقالات اللي عدّت من غير أثر المخزون", () => {
  it("أمر ملغي خاماته ماترجعتش", () => {
    const b = block("cancelled_deduction_not_reversed");
    expect(b).toMatch(/group: "stock"/);
    expect(b).toMatch(/reference_type = 'production'/);
    expect(b).toMatch(/workflow_status = 'cancelled'/);
    expect(b).toMatch(/HAVING SUM\(CASE WHEN m\.movement_type = 'out'/);
    expect(b).toMatch(/status: "bad"/);
  });
  it("مسلّم للمخزن من غير دخول ناتج", () => {
    const b = block("delivered_without_stock_in");
    expect(b).toMatch(/workflow_status = 'delivered_warehouse'/);
    expect(b).toMatch(/pending_delivery_add_to_inventory = true/);
    expect(b).toMatch(/NOT EXISTS/);
    expect(b).toMatch(/movement_type = 'in'/);
  });
  it("دخل الإنتاج من غير أي خصم خامات (تحذير مش خطأ، لاحتمال أوامر من غير خامات)", () => {
    const b = block("produced_without_deduction");
    expect(b).toMatch(/bom_recipe_items/);
    expect(b).toMatch(/movement_type = 'out'/);
    expect(b).toMatch(/status: "warn"/);
  });
});
