/** @format */
/**
 * توحيد صفحات الإنتاج: «طلبات الإنتاج» و«التنفيذ والجودة والتتبع» بقوا صفحة /v2/staff/production،
 * والصفحات القديمة اتمسحت وروابطها القديمة بتتحوّل.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LEGACY_PRODUCTION_PATHS, PRODUCTION_PAGE_REDIRECTS } from "./lib/legacyRedirects";
import { getNavForRole } from "./lib/departments";

const root = process.cwd();
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("صفحة الإنتاج الموحّدة", () => {
  it("الصفحات والسكربتات القديمة اتمسحت", () => {
    for (const f of ["public/production-requests.html", "public/JS/production-requests.js", "public/CSS/production-requests.css", "public/execution-control.html", "public/JS/execution-control.js"]) {
      expect(existsSync(resolve(root, f))).toBe(false);
    }
  });

  it("الروابط القديمة بتتحوّل لتبويبها، والتحويل قبل الملفات الثابتة", () => {
    expect([...LEGACY_PRODUCTION_PATHS].sort()).toEqual(["/bom.html", "/engineering.html", "/execution-control.html", "/factory-intake.html", "/factory-production-manager.html", "/factory-quality-controller.html", "/factory-supervisor.html", "/factory-warehouse-manager.html", "/foundation.html", "/planning.html", "/production-control.html", "/production-requests.html", "/production.html"]);
    expect(PRODUCTION_PAGE_REDIRECTS["/production-requests.html"]).toBe("/v2/staff/production?tab=requests");
    expect(PRODUCTION_PAGE_REDIRECTS["/execution-control.html"]).toBe("/v2/staff/production?tab=quality");
    const main = read("src/main.ts");
    const at = main.indexOf("LEGACY_PRODUCTION_PATHS, (req");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(main.indexOf("express.static(frontendPath)"));
  });

  it("القايمة بتشاور على الصفحة الجديدة بدل الـ html القديم", () => {
    const hrefs = getNavForRole("chairman").flatMap((d) => d.subFunctions.flatMap((s) => s.pages.map((p) => p.href)));
    expect(hrefs).toContain("/v2/staff/production?tab=requests");
    expect(hrefs).toContain("/v2/staff/production?tab=quality");
    expect(hrefs).not.toContain("production-requests.html");
    expect(hrefs).not.toContain("execution-control.html");
  });

  it("قايمة الطلبات وتفاصيل الطلب مقفولة بدور (كانت مفتوحة لأي حساب مسجّل)", () => {
    const src = read("src/routes/production-requests.ts");
    for (const path of ['"/production-requests",\n  requireAuth,\n  requireRole(...PRODUCTION_REQUEST_VIEW_ROLES)', '"/production-requests/:id",\n  requireAuth,\n  requireRole(...PRODUCTION_REQUEST_VIEW_ROLES)']) {
      expect(src).toContain(path);
    }
  });

  it("فتح وقفل حالة عدم المطابقة بيتسجّلوا في سجل التدقيق جوّه نفس المعاملة", () => {
    const src = read("src/routes/production-execution.ts");
    expect(src).toContain('actionKey: "production.ncr.open"');
    expect(src).toContain('actionKey: "production.ncr.close"');
    expect(src).toContain('.for("update")');
    expect(src).toContain("requireRole(...NCR_CLOSE_ROLES)");
  });

  it("تأكيد العملية وقفل الدفعة بيتسجّلوا في سجل التدقيق جوّه نفس المعاملة وبقفل صف", () => {
    // تأكيد العملية اتنقل لمصدر واحد مشترك بين التأكيد المباشر وكارت التشغيل (ADR 0086)
    const lib = read("src/lib/operationConfirm.ts");
    const at = lib.indexOf('actionKey: "production.operation.confirm"');
    expect(at).toBeGreaterThan(0);
    expect(lib.slice(at, at + 900)).toContain("executor: tx");
    expect(lib).toContain('.for("update")');
    const src = read("src/routes/production-execution.ts");
    const closeAt = src.indexOf('actionKey: "production.batch.close"');
    expect(closeAt).toBeGreaterThan(0);
    expect(src.slice(closeAt, closeAt + 700)).toContain("executor: tx");
    const confirm = src.slice(src.indexOf('"/production-execution/batches/:id/confirm"'), src.indexOf('"/production-execution/batches/:id/close"'));
    expect(confirm).toContain("recordOperationConfirmation(tx, id, data, scrapReasonCode");
  });

  it("الراوتر الجديد في الويب محمي بأدوار الصفحة", () => {
    expect(read("web/src/app/App.tsx")).toMatch(/path: "\/staff\/production", render: \(\) => <RoleGuard roles=\{PRODUCTION_PAGE_ROLES\}>/);
  });
});
