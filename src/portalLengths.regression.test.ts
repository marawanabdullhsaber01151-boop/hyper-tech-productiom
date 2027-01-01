// lesson:L33
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { portalLengthError } from "./lib/portalLengthCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("ظهور المنتج في البوابة واختيار الطول (L33، ADR 0091)", () => {
  const portal = read("./routes/portal.ts");
  const vis = read("./lib/recipeVisibility.ts");
  const mig = read("../migrations/0140_portal_visibility_lengths.sql");

  it("علامة الظهور داخلة في قاعدة البيع للعميل (مستقلة عن التفعيل) وبتتفحص في كل مسارات البوابة", () => {
    expect(vis).toContain("bomRecipesTable.portalVisible");
    expect(portal.split("recipeSellableToCustomer()").length - 1).toBe(5);
    expect(portal).toContain("${bomRecipesTable.isActive} and ${bomRecipesTable.portalVisible}"); // السلة: مخفي = مش متاح
  });
  it("الطول بيتفحص في السيرفر عند السلة والطلب (مش في الواجهة بس) وبيتنقل لأمر الإنتاج", () => {
    expect((portal.match(/portalLengthError\(/g) ?? []).length).toBe(2);
    expect(portal).toContain("lengthM: orderLength");
    expect(portal).toContain("if (!quoteCtx)"); // طلب عرض السعر مالوش طول، الموظف بيحدده
  });
  it("نفس الموديل بطولين = سطرين في السلة (الفهرس والـON CONFLICT متطابقين)", () => {
    expect(mig).toContain("(COALESCE(\"length_m\", 0))");
    expect(portal).toContain("(COALESCE(length_m, 0))");
    expect(read("./db/schema/portal-cart.ts")).toContain("portal_cart_items_member_recipe_length_unique");
  });
  it("الطول المبعوت لموديل مالوش أطوال بيترفض، والإجباري لو فيه أطوال", () => {
    expect(portalLengthError([], "3")?.code).toBe("LENGTH_NOT_OFFERED");
    expect(portalLengthError(["3.000"], null)?.code).toBe("LENGTH_REQUIRED");
  });
  it("تعديل الأطوال بصلاحية bom.edit وتحت قفل صف الوصفة وبسجل تدقيق", () => {
    const bom = read("./routes/bom.ts");
    expect(bom).toContain('router.put("/bom/:id/lengths", requireAuth, requirePermission("bom.edit")');
    expect(bom).toContain("bom.recipe.lengths");
  });
});
