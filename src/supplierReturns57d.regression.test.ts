import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getNavForRole } from "./lib/departments";
import { RTV_REQUEST_ROLES, RTV_VIEW_ROLES } from "./lib/supplierReturnCore";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const pageIds = (role: string) => getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages.map((p) => p.id)));
const hrefOf = (role: string, id: string) => getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).find((p) => p.id === id)?.href;

describe("57د: شاشة مرتجعات الموردين وطباعة إشعار المدين", () => {
  it("الراوتر بحارس أدوار، وأدوار الويب مطابقة للسيرفر", () => {
    const app = read("web/src/app/App.tsx");
    expect(app).toContain('path: "/staff/supplier-returns"');
    expect(app).toContain("<RoleGuard roles={SUPPLIER_RETURN_PAGE_ROLES}>");
    const roles = read("web/src/staff/staffRoles.ts");
    const grab = (name: string) => [...(new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(roles)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!).sort();
    expect(grab("SUPPLIER_RETURN_PAGE_ROLES")).toEqual([...RTV_VIEW_ROLES].sort());
    expect(grab("SUPPLIER_RETURN_REQUEST_ROLES")).toEqual([...RTV_REQUEST_ROLES].sort());
  });
  it("القايمة: المشتريات والمخازن يشوفوا المدخل، والباقي لأ", () => {
    for (const role of ["purchasing_manager", "buyer", "chairman"]) expect(hrefOf(role, "supplier-returns"), role).toBe("/v2/staff/supplier-returns");
    for (const role of ["warehouse_manager", "storekeeper", "chairman", "executive_manager"]) expect(hrefOf(role, "wh-supplier-returns-all"), role).toBe("/v2/staff/supplier-returns");
    for (const role of ["sales_manager", "online_seller", "hr", "hr_manager", "accountant"]) {
      expect(pageIds(role), role).not.toContain("supplier-returns");
      expect(pageIds(role), role).not.toContain("wh-supplier-returns-all");
    }
  });
  it("كل أدوار الصفحة بتشوف لها مدخل في القايمة", () => {
    for (const role of RTV_VIEW_ROLES) {
      const ids = pageIds(role);
      expect(ids.includes("supplier-returns") || ids.includes("wh-supplier-returns-all"), role).toBe(true);
    }
  });
  it("الـbacklog في قايمة الواجهات اتشال، وفحص الصحة بيودّي للصفحة", () => {
    const a = read("docs/api-routes-allowlist.json");
    expect(a).not.toContain("supplier-returns");
    expect(a).not.toContain("debit-notes");
    expect(read("src/lib/systemHealth.ts")).toContain('href: "/v2/staff/supplier-returns"');
  });
  it("الطباعة من بيانات الإشعار الثابتة وبتهرّب النص، ومفيش حرف عربي في كود الواجهة", () => {
    const p = read("web/src/staff/debitNotePrint.ts");
    expect(p).toContain("const esc =");
    expect(p).not.toMatch(/\$\{n\.(supplierName|debitNoteNumber|poNumber|issuedByName)\}/);
    for (const f of ["web/src/staff/SupplierReturns.tsx", "web/src/staff/supplierReturnsCore.ts", "web/src/staff/debitNotePrint.ts"]) expect(read(f).replace(/\/\*[\s\S]*?\*\//g, ""), f).not.toMatch(/[؀-ۿ]/);
  });
  it("الاعتماد والصرف والطباعة بتروح لمساراتها، والمدخل من شاشة الاستلام", () => {
    const ui = read("web/src/staff/SupplierReturns.tsx");
    for (const s of ["/supplier-returns/${id}/approve", "/supplier-returns/${id}/dispatch", "/supplier-returns/${id}/reject", "/debit-notes/${d.debitNoteId}", 'step === "decide"', 'step === "dispatch"']) expect(ui).toContain(s);
    expect(read("web/src/staff/Receiving.tsx")).toContain("/v2/staff/supplier-returns?receipt=");
  });
  it("الدليل فيه شاشة مرتجعات الموردين بكل أزرارها", () => {
    expect(read("web/src/staff/guideScreens.ts")).toContain('id: "supplierReturns"');
    for (const k of ["new", "approve", "reject", "dispatch", "cancel", "print"]) expect(read("web/src/copy/guide3.ts")).toContain(`guide.sc.supplierReturns.b.${k}.l`);
  });
});
