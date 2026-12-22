// lesson:L17 — تحويلات الوحدات: مسح/تعديل/إيقاف بأمان، وحساب صحيح بدون فاصلة عائمة (ADR 0074)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L17 unit conversions", () => {
  const routes = read("./routes/foundation.ts");

  it("الراوتات: تعديل وإيقاف ومسح، والمسح ممنوع لو مستخدم", () => {
    expect(routes).toContain('router.patch("/foundation/items/:id/conversions/:cid"');
    expect(routes).toContain('router.delete("/foundation/items/:id/conversions/:cid"');
    expect(routes).toContain("canHardDelete(usage)");
    expect(routes).toContain('code: "CONVERSION_USED"');
    expect(routes).toContain('code: "REASON_REQUIRED"');
  });

  it("كل تغيير في تحويل بيتسجّل في التدقيق جوّه نفس الـtransaction (قبل/بعد)", () => {
    for (const action of ['"created"', '"deleted"', '"reactivated"', '"deactivated"', '"updated"']) expect(routes).toContain(action);
    const del = routes.slice(routes.indexOf('router.delete("/foundation/items/:id/conversions/:cid"'));
    expect(del.indexOf("db.transaction")).toBeLessThan(del.indexOf('"deleted", null, row'));
  });

  it("الإضافة بتنضّف الأسماء وبتتحقق (أخطاء مانعة + تحذيرات بتأكيد صريح)", () => {
    expect(routes).toContain("normalizeUnitName(parsed.fromUnit)");
    expect(routes).toContain("validateConversion(data, existing, item.baseUnit)");
    expect(routes).toContain("confirmWarnings");
  });

  it("كل أماكن قراءة التحويل للكرتونة بتتجاهل الموقوف", () => {
    for (const f of ["./lib/cartonLookup.ts", "./routes/portal.ts", "./routes/price-inquiries.ts"]) {
      expect(read(f)).toContain("foundationUnitConversionsTable.active, true");
    }
  });

  it("الهجرة 0131: عمود الإيقاف وقيد العامل الموجب", () => {
    const m = read("../migrations/0131_unit_conversions_flex.sql");
    expect(m).toContain('"active" boolean NOT NULL DEFAULT true');
    expect(m).toContain("foundation_unit_conversions_factor_pos");
    expect(read("./db/schema/foundation.ts")).toContain('active: boolean("active").notNull().default(true)');
  });

  it("الحساب بـBigInt مش Number (مفيش فاصلة عائمة)", () => {
    const core = read("./lib/unitConversionCore.ts");
    expect(core).toContain("FACTOR_SCALE = 100_000_000n");
    expect(core).not.toMatch(/parseFloat|Number\(/);
  });
});
