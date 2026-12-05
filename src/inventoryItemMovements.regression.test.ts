import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

// الحادثة: درج الصنف في شاشة المخزون بيعمل «الصفحة وقفت». W2 حوّل GET /stock-movements لشكل {items,next} ولصلاحية movements.viewAll،
// والدرج كان لسه بيعامله كمصفوفة (.slice على object). الحل: مسار مخصوص بنطاق الدور، والدرج مابيلمسش مسار التجميع.
describe("حركات الصنف في درج المخزون", () => {
  const route = read("src/routes/movements.ts");
  const drawer = read("web/src/staff/StockDialogs.tsx");
  it("مسار /inventory/:id/recent-movements موجود، بيحترم نطاق الدور، ومحدود بـ8", () => {
    const i = route.indexOf('router.get("/inventory/:id/recent-movements"');
    expect(i > 0).toBe(true);
    const body = route.slice(i, route.indexOf("// GET /api/v1/stock-movements/access"));
    expect(body).toContain("requireAuth");
    expect(body).toContain("readableWarehouses(req)");
    expect(body).toContain("access.all ? null : access.ids");
    expect(body).toContain("limit: 8");
  });
  it("الدرج بيقرا المسار ده ومابيطلبش /stock-movements ولا بيعامل الرد كمصفوفة", () => {
    expect(drawer).toContain("/recent-movements");
    expect(drawer).not.toMatch(/api\.get<[^>]*>\("\/stock-movements"/);
    expect(drawer).toContain("recent.data?.items");
  });
});
