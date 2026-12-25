// lesson:L26
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeMaterialVariance, varianceSummary } from "./lib/materialVarianceCore";

const names = new Map([[1, "نحاس"], [2, "بلاستيك"], [3, "خامة غريبة"]]);
const frozen = [
  { inventoryItemId: 1, materialName: "نحاس", requestedQty: "100", unit: "كجم" },
  { inventoryItemId: 2, materialName: "بلاستيك", requestedQty: "50", unit: "كجم" },
];
const tr = (id: number, direction: string, quantity: string, status = "received") => ({ inventoryItemId: id, direction, quantity, status });
const base = { frozen, names, tolerancePct: 5, orderDone: false };

describe("materialVarianceCore — فرق الخامات الفعلي عن المجمّد (L26)", () => {
  it("زيادة فوق السماح تتعلّم over، وداخل السماح ok", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(1, "warehouse_to_operations", "110"), tr(2, "warehouse_to_operations", "52")] });
    expect(rows.find((r) => r.inventoryItemId === 1)).toMatchObject({ status: "over", varianceQty: "10.000", variancePctX100: 1000 });
    expect(rows.find((r) => r.inventoryItemId === 2)?.status).toBe("ok");
  });
  it("المرتجع بيتخصم من الصافي", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(1, "warehouse_to_operations", "120"), tr(1, "operations_to_warehouse", "18")] });
    expect(rows.find((r) => r.inventoryItemId === 1)).toMatchObject({ netQty: "102.000", status: "ok" });
  });
  it("المعلّق ما بيتحسبش في الصافي لكن بيظهر", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(1, "warehouse_to_operations", "100", "pending")] });
    expect(rows.find((r) => r.inventoryItemId === 1)).toMatchObject({ netQty: "0.000", pendingQty: "100.000", status: "pending" });
  });
  it("خامة اتصرفت من خارج الوصفة = unplanned", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(3, "warehouse_to_operations", "4")] });
    expect(rows[0]).toMatchObject({ inventoryItemId: 3, status: "unplanned" });
  });
  it("النقص يتعلّم under بعد انتهاء الأمر بس", () => {
    const t = [tr(1, "warehouse_to_operations", "80")];
    expect(computeMaterialVariance({ ...base, transfers: t }).find((r) => r.inventoryItemId === 1)?.status).toBe("ok");
    expect(computeMaterialVariance({ ...base, transfers: t, orderDone: true }).find((r) => r.inventoryItemId === 1)?.status).toBe("under");
  });
  it("قيمة الفرق بالجنيه من سعر الوحدة (4 خانات) والتقريب سليم، وبدون سعر = null", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(1, "warehouse_to_operations", "110.5")], unitCost: new Map([[1, "12.3456"]]) });
    expect(rows.find((r) => r.inventoryItemId === 1)?.costVariance).toBe("129.63"); // 10.5 × 12.3456
    const none = computeMaterialVariance({ ...base, transfers: [tr(1, "warehouse_to_operations", "110")] });
    expect(none.find((r) => r.inventoryItemId === 1)?.costVariance).toBeNull();
  });
  it("الترتيب: زيادة ثم خارج الوصفة ثم الباقي، والملخّص", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(3, "warehouse_to_operations", "1"), tr(1, "warehouse_to_operations", "200")] });
    expect(rows.map((r) => r.status)).toEqual(["over", "unplanned", "pending"]);
    expect(varianceSummary(rows)).toEqual({ over: 1, under: 0, unplanned: 1, total: 3 });
  });
  it("التحويلات اللي ملهاش أثر مخزني بتتجاهل", () => {
    const rows = computeMaterialVariance({ ...base, transfers: [tr(1, "operations_to_production", "999")] });
    expect(rows.find((r) => r.inventoryItemId === 1)?.status).toBe("pending");
  });
  it("حراسة الكود: المسار، التكلفة للأدوار المسموحة، ومصدر سعر استلام التحويل", () => {
    const route = readFileSync("src/routes/production-workflow.ts", "utf8");
    expect(route).toContain("/production-workflow/:id/material-variance");
    expect(route).toContain("canCost ? new Map(");
    const ops = readFileSync("src/routes/operations-control.ts", "utf8");
    expect(ops).toContain("Number(costRow.avgCost) > 0 ? String(costRow.avgCost)");
    expect(readFileSync("src/domain/settings-registry.ts", "utf8")).toContain("production.material_variance_tolerance_pct");
  });
});
