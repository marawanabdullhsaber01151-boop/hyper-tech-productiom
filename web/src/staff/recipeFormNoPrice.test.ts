import { describe, expect, it } from "vitest";
import { recipeError, recipePayload } from "./recipesCore";

describe("نموذج الوصفة من غير سعر مرجعي ولا مدة تصنيع", () => {
  const f = { foundationItemId: "5", description: "", outputQty: "1" };
  it("الحمولة ما فيهاش referencePrice ولا expectedProductionDays", () => {
    const body = recipePayload(f, true);
    expect(body).not.toHaveProperty("referencePrice");
    expect(body).not.toHaveProperty("expectedProductionDays");
    expect(body.outputQty).toBe("1");
  });
  it("التحقق بيعتمد على المنتج والكمية بس", () => {
    expect(recipeError(f, true)).toBeNull();
    expect(recipeError({ ...f, foundationItemId: "" }, true)).toBe("product");
    expect(recipeError({ ...f, outputQty: "0" }, true)).toBe("outputQty");
  });
});
