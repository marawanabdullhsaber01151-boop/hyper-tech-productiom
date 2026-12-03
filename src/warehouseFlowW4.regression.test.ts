/** @format */
// خطة مسار المخازن W4 (قرار Q1=أ): الخامة من مخزن الخامات للإنتاج مباشرة، وتحت التشغيل للمنتجات الوسيطة فقط.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_KIND_OF } from "./lib/warehouseCore";
import { sourceKindOf } from "./lib/productionSourceCore";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("W4 — تحت التشغيل للمنتجات الوسيطة فقط", () => {
  it("مصدر الخامة دايمًا مخزن الخامات، من غير نقل لتحت التشغيل", () => {
    expect(sourceKindOf("raw_material")).toBe("raw");
    expect(DEFAULT_KIND_OF.raw_material).toBe("raw");
  });
  it("المنتج الوسيط مصدره تحت التشغيل", () => expect(sourceKindOf("wip")).toBe("wip"));
  it("مرشحو المصدر بيتحددوا بفئة الصنف مش بنوع ثابت", () => {
    const src = strip(read("src/lib/productionSources.ts"));
    expect(src).toMatch(/sourceKindOf\(r\.category\)/);
    expect(src).not.toMatch(/eq\(warehousesTable\.kind, "raw"\)/);
  });
  it("التحويل والرجوع بيتحققوا من نوع المخزن حسب فئة الصنف", () => {
    const oc = strip(read("src/routes/operations-control.ts"));
    expect(oc).toMatch(/sourceKindOf\(item\?\.category/);
    expect(oc).toMatch(/defaultWarehouseOfKind\(await itemSourceKind\(/);
  });
  it("تأكيد استلام المنتج الوسيط بيدخل تحت التشغيل الافتراضي (من غير مخزن صريح) والتام تام", () => {
    expect(DEFAULT_KIND_OF.wip).toBe("wip");
    expect(DEFAULT_KIND_OF.finished_good).toBe("finished");
  });
  it("الواجهة بتختار مخزن الرجوع حسب فئة الصنف", () => {
    const web = strip(read("web/src/staff/OperationsTransfers.tsx"));
    expect(web).toMatch(/category=\{target\.itemCategory \?\? "raw_material"\}/);
  });
});
