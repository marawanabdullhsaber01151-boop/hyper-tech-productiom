/** @format */
// خطة مسار المخازن W1: قسم «المخزن» القديم اتدمج في «إدارة المخازن» من غير ما أي رابط أو صلاحية تتغير.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getNavForRole } from "./lib/departments";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const ALL_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper", "purchasing_manager", "buyer", "sales_manager", "online_seller", "offline_seller", "production_manager", "production_controller", "supervisor", "operations_manager", "hr", "hr_manager", "accountant", "raw_material_quality_controller", "quality_engineer", "production_quality_controller"] as const;
const OWN = ["chairman", "warehouse_manager", "storekeeper"];

/** جدول القسم القديم (قبل W1): الصفحة ← الرابط والأدوار. لازم يفضل كده بالظبط بعد الدمج. */
const OLD: Record<string, { href: string; roles: string[]; sub: string }> = {
  inventory: { href: "/v2/staff/stock", roles: OWN, sub: "wh-overview" },
  // W2: حركات المخزون بقت صفحة لوحدها، والمدير التنفيذي بيدخلها للتجميع (الإجراء movements.viewAll)
  movements: { href: "/v2/staff/stock-movements", roles: [...OWN, "executive_manager"], sub: "wh-overview" },
  "purchases-receive": { href: "/v2/staff/purchases", roles: OWN, sub: "wh-raw" },
  "production-requests-warehouse": { href: "/v2/staff/production?tab=requests", roles: OWN, sub: "wh-production" },
  "factory-warehouse-manager": { href: "/v2/staff/production?tab=orders", roles: OWN, sub: "wh-production" },
};

const pagesOf = (role: string) => getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages.map((p) => ({ dept: d.id, sub: s.id, ...p }))));

describe("W1: دمج قسم المخزن القديم في إدارة المخازن", () => {
  it("القسم القديم «warehouse» اتشال لكل الأدوار", () => {
    for (const role of ALL_ROLES) expect(getNavForRole(role as never).map((d) => d.id), role).not.toContain("warehouse");
  });
  it("كل صفحة قديمة فاضلة بنفس الرابط، وجوه إدارة المخازن، ومن غير صفحة مكررة", () => {
    for (const role of OWN) {
      const pages = pagesOf(role);
      for (const [id, want] of Object.entries(OLD)) {
        const hits = pages.filter((p) => p.id === id);
        expect(hits.length, `${role}/${id}`).toBe(1);
        expect(hits[0]!.href).toBe(want.href);
        expect(hits[0]!.dept).toBe("warehouse-mgmt");
        expect(hits[0]!.sub).toBe(want.sub);
      }
    }
  });
  it("مفيش دور بيكسب ولا بيخسر صفحة: نفس الأدوار القديمة بالظبط", () => {
    for (const role of ALL_ROLES) {
      for (const [id, want] of Object.entries(OLD)) expect(pagesOf(role).some((p) => p.id === id), `${role}/${id}`).toBe(want.roles.includes(role));
    }
    // تقرير المخزون لمدير المخازن بس (زي ما كان)
    for (const role of ALL_ROLES) expect(pagesOf(role).some((p) => p.dept === "warehouse-mgmt" && p.id === "reports"), role).toBe(role === "warehouse_manager");
  });
  it("استلام أوامر الشراء بقى «استلام وفحص الخامات» تحت مخازن الخامات", () => {
    for (const role of ["warehouse_manager", "storekeeper", "chairman"]) {
      const p = pagesOf(role).find((x) => x.id === "purchases-receive")!;
      expect(p.label).toBe("استلام وفحص الخامات");
      expect(p.sub).toBe("wh-raw");
    }
    // المشتري ومدير المشتريات لسه بيشوفوا «الاحتياجات وأوامر الشراء» في قسمهم، من غير بند الاستلام المخزني
    for (const role of ["buyer", "purchasing_manager"]) {
      expect(pagesOf(role).some((p) => p.id === "purchases-receive"), role).toBe(false);
      expect(pagesOf(role).some((p) => p.id === "purchases" && p.dept === "purchasing"), role).toBe(true);
    }
  });
  it("السيرفر بيسيب القايمتين الجداد ثابتتين (مش مخازن تتضاف جواها)", () => {
    expect(read("src/routes/nav.ts")).toContain('if (sf.id === "wh-overview" || sf.id === "wh-production") return sf;');
  });
  it("الدليل: كل صفحة بيشاور عليها لسه موجودة في القايمة", () => {
    const guide = read("web/src/staff/guideScreens.ts");
    for (const id of Object.keys(OLD)) expect(guide, id).toContain(`"${id}"`);
  });
  it("قسم إدارة المخازن بيظهر لأدوار المخازن، والأدوار الجديدة ماتشوفش حاجة زيادة", () => {
    expect(getNavForRole("storekeeper").map((d) => d.id)).toContain("warehouse-mgmt");
    // المدير التنفيذي ماكانش بيشوف القسم القديم؛ وبعد W2 بيشوف حركات المخزون بس (التجميع)
    expect(pagesOf("executive_manager").filter((p) => OLD[p.id]).map((p) => p.id)).toEqual(["movements"]);
  });
  it("«المواد الخام» اتشالت من القايمة (تكرار)، والرابط ?cat=raw_material لسه شغّال وصفحة المخزون فيها فلتر الفئة", () => {
    for (const role of OWN) expect(pagesOf(role).map((p) => p.id), role).not.toContain("material");
    expect(pagesOf("storekeeper").find((p) => p.id === "inventory")?.label).toBe("أصناف المخزون");
    expect(read("web/src/staff/Stock.tsx")).toContain('params.get("cat")');
  });
});
