import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getNavForRole } from "./lib/departments";
import { RETURN_REQUEST_ROLES, RETURN_VIEW_ROLES } from "./lib/salesReturnCore";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const pageIds = (role: string) => getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages.map((p) => p.id)));
const hrefOf = (role: string, id: string) => getNavForRole(role as never).flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).find((p) => p.id === id)?.href;

describe("57ب: شاشة المرتجعات وطباعة إشعار الدائن", () => {
  it("الراوتر بيحمّل الصفحة بحارس أدوار، وأدوار الويب مطابقة للسيرفر", () => {
    const app = read("web/src/app/App.tsx");
    expect(app).toContain('path: "/staff/sales-returns"');
    expect(app).toContain("<RoleGuard roles={SALES_RETURN_PAGE_ROLES}>");
    const roles = read("web/src/staff/staffRoles.ts");
    const grab = (name: string) => [...(new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(roles)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!).sort();
    expect(grab("SALES_RETURN_PAGE_ROLES")).toEqual([...RETURN_VIEW_ROLES].sort());
    expect(grab("SALES_RETURN_REQUEST_ROLES")).toEqual([...RETURN_REQUEST_ROLES].sort());
  });
  it("القايمة: البيع يشوف «مرتجعات المبيعات» والمخازن «استلام وفحص المرتجعات»، والباقي لأ", () => {
    for (const role of ["sales_manager", "online_seller", "offline_seller", "chairman"]) expect(hrefOf(role, "sales-returns"), role).toBe("/v2/staff/sales-returns");
    for (const role of ["warehouse_manager", "storekeeper", "chairman"]) expect(hrefOf(role, "wh-returns-all"), role).toBe("/v2/staff/sales-returns");
    for (const role of ["buyer", "purchasing_manager", "hr", "hr_manager"]) {
      expect(pageIds(role), role).not.toContain("sales-returns");
      expect(pageIds(role), role).not.toContain("wh-returns-all");
    }
    expect(read("src/routes/nav.ts")).toContain('sf.id === "wh-returns"');
  });
  it("كل أدوار الصفحة بتشوف لها مدخل في القايمة (مفيش دور يوصل بالرابط بس)", () => {
    for (const role of RETURN_VIEW_ROLES) {
      const ids = pageIds(role);
      expect(ids.includes("sales-returns") || ids.includes("wh-returns-all"), role).toBe(true);
    }
  });
  it("فحص الصحة بيودّي لصفحة المرتجعات، والـ backlog في قايمة الواجهات اتشال", () => {
    expect(read("src/lib/systemHealth.ts")).toContain('href: "/v2/staff/sales-returns"');
    expect(read("docs/api-routes-allowlist.json")).not.toContain("sales-returns");
    expect(read("docs/api-routes-allowlist.json")).not.toContain("credit-notes");
  });
  it("الطباعة من بيانات الإشعار المختومة وبتهرّب النص (esc) ومفيش حرف عربي في الكود", () => {
    const p = read("web/src/staff/creditNotePrint.ts");
    expect(p).toContain("const esc =");
    expect(p).not.toMatch(/\$\{n\.(customerName|creditNoteNumber|orderNumber|invoiceNumber|seal)\}/);
    for (const f of ["web/src/staff/SalesReturns.tsx", "web/src/staff/salesReturnsCore.ts", "web/src/staff/creditNotePrint.ts"]) expect(read(f).replace(/\/\*[\s\S]*?\*\//g, ""), f).not.toMatch(/[\u0600-\u06FF]/);
  });
  it("الواجهة مش بتعتمد ولا بترفض من غير زرار القرار، والاعتماد بيبعت للـ endpoint بتاعه", () => {
    const ui = read("web/src/staff/SalesReturns.tsx");
    expect(ui).toContain("/sales-returns/${id}/approve");
    expect(ui).toContain('step === "decide"');
    expect(ui).toContain("/credit-notes/${d.creditNoteId}");
  });
  it("الدليل فيه شاشة المرتجعات بكل أزرارها", () => {
    const g = read("web/src/staff/guideScreens.ts");
    expect(g).toContain('id: "salesReturns"');
    for (const k of ["new", "receive", "inspect", "approve", "reject", "cancel", "print"]) expect(read("web/src/copy/guide3.ts")).toContain(`guide.sc.salesReturns.b.${k}.l`);
  });
});
