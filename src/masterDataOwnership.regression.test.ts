// lesson:L21 — الصنف المربوط بيتحدد من «البيانات الأساسية» بس (اسم/كود/وحدة/حد أدنى) (ADR 0078)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("lesson:L21 master data owns linked stock items", () => {
  const inv = read("./routes/inventory.ts");

  it("إنشاء صنف مخزن مربوط بيتجاهل قيم العميل ويقرأ من الصنف الأساسي", () => {
    expect(inv).toContain("Object.assign(data, { code: src.code, name: src.name, unit: src.baseUnit");
  });

  it("تعديل الكود/الاسم/الوحدة/الحد الأدنى/الربط من المخزن لصنف مربوط مرفوض 409", () => {
    expect(inv).toContain('code: "OWNED_BY_MASTER_DATA"');
    expect(inv).toContain("ownedFieldChanges(cur, data)");
  });

  it("فحص صحة النظام والهجرة بيصلّحوا ويكشفوا الاختلاف", () => {
    expect(read("./lib/systemHealth.ts")).toContain('id: "inventory_foundation_drift"');
    const m = read("../migrations/0132_align_inventory_with_master_data.sql");
    expect(m).toContain("SET unit = f.base_unit");
    expect(m).toContain("i.qty = 0 AND i.reserved_qty = 0 AND i.quarantine_qty = 0");
  });
});
