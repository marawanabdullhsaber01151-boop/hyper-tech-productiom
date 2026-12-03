/** @format */
// خطة مسار المخازن W5: فحوصات الصحة والتقفيل.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OPS_TRANSFER_STALE_DAYS } from "./lib/productionSourceCore";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("W5 — فحوصات الصحة والتقفيل", () => {
  const health = read("src/lib/systemHealth.ts");
  it("فحص تحويلات التشغيل المتأخرة موجود ومربوط بحد الأيام", () => {
    expect(health).toContain('id: "ops_transfers_stale"');
    expect(health).toContain("OPS_TRANSFER_STALE_DAYS");
    expect(OPS_TRANSFER_STALE_DAYS).toBeGreaterThan(0);
  });
  it("فحص مصدر التحويل الغلط موجود وحالته bad", () => {
    const i = health.indexOf('id: "ops_transfer_wrong_source"');
    expect(i).toBeGreaterThan(0);
    expect(health.slice(i, i + 1800)).toContain('status: "bad"');
  });
  it("الفحصين بيقروا بس (SELECT) ومالهمش كتابة", () => {
    const a = health.indexOf('id: "ops_transfers_stale"');
    const b = health.indexOf('id: "storekeepers_unassigned"');
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(health.slice(a, b)).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });
  it("ADR الخطة الثلاثة موجودة", () => {
    for (const f of ["0058-stock-movements-scope-reversal", "0059-production-materials-known-warehouse", "0060-wip-warehouse-intermediate-only"]) {
      expect(read(`docs/adr/${f}.md`).length).toBeGreaterThan(500);
    }
  });
});
