// lesson:L32
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findAction } from "./lib/actionRegistry";
import { DEPARTMENTS } from "./lib/departments";
import { cartonCodeOf, cartonPayload, verifyCartonScan } from "./lib/cartonCore";
import { CARTON_PACK_PAGE_ROLES, CARTON_RECEIVE_PAGE_ROLES } from "../web/src/staff/cartonCore";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const roles = (k: string): readonly string[] => findAction(k)?.defaultRoles ?? [];
const KEY = "k".repeat(40);

describe("كراتين QR (L32، ADR 0090)", () => {
  const r = read("./routes/cartons.ts");
  const mig = read("../migrations/0139_cartons.sql");

  it("الاستلام سجل عهدة بس: مفيش حركة مخزون (المخزون بيدخل مرة واحدة عند تأكيد تسليم الأمر)", () => {
    expect(r).not.toContain("applyStockMovement");
    expect(read("./routes/production-workflow.ts")).toContain("applyStockMovement(tx");
  });
  it("التعبئة تحت قفل صف الأمر وبفحص نقي، والاستلام والإلغاء تحت قفل صف الكرتونة", () => {
    expect(r).toContain("packError({ orderStatus: o.status");
    expect(r).toContain("receiveError({ status: c.status");
    expect(r).toContain("voidCartonError({ status: c.status");
    expect((r.match(/\.for\("update"\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(r).not.toMatch(/delete\(productionCartonsTable\)/);
  });
  it("الصلاحيات: تعبئة/استلام/إدارة منفصلة", () => {
    expect(r).toContain('requirePermission("cartons.pack")');
    expect(r).toContain('requirePermission("cartons.receive")');
    expect(r).toContain('requirePermission("cartons.manage")');
    expect(roles("cartons.receive")).not.toContain("production_operator");
    expect(roles("cartons.pack")).not.toContain("storekeeper");
  });
  it("الـQR متوقّع: النسخة المزوّرة والكود الغلط بيترفضوا، وإعادة الطباعة بتدّي نفس الكود", () => {
    const p = cartonPayload(cartonCodeOf(123), KEY);
    expect(cartonCodeOf(123)).toBe("CT-000123");
    expect(verifyCartonScan(p, KEY)).toEqual({ ok: true, code: "CT-000123" });
    expect(cartonPayload(cartonCodeOf(123), KEY)).toBe(p);
    expect(verifyCartonScan(p.replace("CT-000123", "CT-000124"), KEY)).toMatchObject({ ok: false });
    expect(verifyCartonScan(p, "j".repeat(40))).toMatchObject({ ok: false });
  });
  it("عدّاد الكراتين معلومة مساعدة بس: بيتقرا من مسار التجميع ومش بيدخل في كمية التأكيد تلقائيًا", () => {
    expect(r).toContain('router.get("/cartons/tally/:orderId"');
    expect(read("./routes/shift-closures.ts")).toContain("productionCartonsTable");
    expect(read("../web/src/staff/ProductionOrders.tsx")).toContain("setReceived(String(ct.receivedPieces))");
    expect(read("../web/src/staff/ProductionOrders.tsx")).not.toMatch(/useState\(ct\./);
  });
  it("المايجريشن: قيود الحالة والاستلام والإلغاء", () => {
    expect(mig).toContain("production_cartons_status_check");
    expect(mig).toContain("production_cartons_received_check");
    expect(mig).toContain("production_cartons_void_check");
  });
  it("صفحات القايمة والراوتر متطابقة الأدوار", () => {
    const pages = DEPARTMENTS.flatMap((d) => (d.subFunctions ?? []).flatMap((s) => s.pages));
    const pageRoles = (id: string) => [...(pages.find((p) => p.id === id)?.roles ?? [])].sort();
    expect(pageRoles("packing")).toEqual([...CARTON_PACK_PAGE_ROLES].sort());
    expect(pageRoles("carton-receive")).toEqual([...CARTON_RECEIVE_PAGE_ROLES].sort());
  });
});
