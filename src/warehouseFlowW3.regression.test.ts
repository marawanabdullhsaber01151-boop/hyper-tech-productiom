/** @format */
// خطة مسار المخازن W3: الخامات والتحويلات بمخزن معروف.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const wf = strip(read("src/routes/production-workflow.ts"));
const oc = strip(read("src/routes/operations-control.ts"));

describe("W3 — مخزن معروف في الإنتاج", () => {
  it("الهجرة 0118 إضافة فقط وبعمود اختياري", () => {
    const m = read("migrations/0118_operation_transfers_warehouse.sql");
    expect(m).toMatch(/ADD COLUMN IF NOT EXISTS "warehouse_id" integer REFERENCES "warehouses"/);
    expect(m).not.toMatch(/NOT NULL|DROP TABLE|DELETE FROM/i);
    expect(m).toMatch(/Rollback/);
  });
  it("تجهيز المخزن بيحدد مخزن لكل خامة ويخزنه على التحويل", () => {
    expect(wf).toMatch(/pickSource\(/);
    expect(wf).toMatch(/warehouseId: sourceByItem\.get\(item\.inventoryItemId\)/);
    expect(wf).toMatch(/source_\$\{pick\.code\}/);
  });
  it("مسار مدير التشغيل بيصرف من المخزن الصريح لو اتبعت", () => {
    expect((wf.match(/warehouseId: explicitSource\.get\(inventoryId\)/g) ?? []).length).toBe(2);
  });
  it("فحص الخامات بيرجّع مخازن كل خامة في نطاق المستخدم", () => {
    expect(wf).toMatch(/suggestedWarehouseId: suggestSource/);
    expect(wf).toMatch(/visibleCandidates\(/);
  });
  it("استلام التحويل: الصرف من مخزن التحويل والرجوع بمخزن محدد أو افتراضي", () => {
    expect(oc).toMatch(/warehouseId: received\.warehouseId \?\? undefined/);
    expect(oc).toMatch(/defaultWarehouseOfKind\(/);
    expect(oc).toMatch(/warehouse_required/);
    expect(oc).toMatch(/transferWarehouseProblem\(moveWarehouse/);
  });
  it("تأكيد التسليم بيقبل مخزن اختياري داخل النطاق", () => {
    expect(wf).toMatch(/finishedWarehouseId && !inScope\(/);
    expect(wf).toMatch(/warehouseId: finishedWarehouseId/);
  });
});
