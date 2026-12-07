import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isExternalNotice } from "./lib/portalNoticeCore";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("الخطوة 59أ: إشعارات السلامة وتتبّع الدفعة", () => {
  const mig = read("migrations/0122_safety_notices.sql");
  const lib = read("src/lib/safetyNotices.ts");
  const route = read("src/routes/safetyNotices.ts");
  const main = read("src/main.ts");

  it("الهجرة: جدولين بقيود، مستلم واحد لكل شركة، وتريجر بيثبّت المحتوى وبيحصر الانتقالات وبيمنع مسح المُرسل، وتراجع", () => {
    expect(mig).toContain('CREATE TABLE IF NOT EXISTS "safety_notices"');
    expect(mig).toContain('CREATE TABLE IF NOT EXISTS "safety_notice_recipients"');
    expect(mig).toContain("CHECK (\"kind\" IN ('recall', 'safety', 'info'))");
    expect(mig).toContain('UNIQUE ("notice_id", "company_id")');
    expect(mig).toContain("(\"status\" = 'acknowledged') = (\"acked_at\" IS NOT NULL)");
    expect(mig).toContain("BEFORE UPDATE OR DELETE ON \"safety_notices\"");
    expect(mig).toContain("محتوى إشعار السلامة ثابت بعد الإرسال");
    expect(mig).toContain("OLD.status = 'draft' AND NEW.status = 'sent'");
    expect(mig).toContain("OLD.status = 'sent' AND NEW.status = 'closed'");
    expect(mig).toContain("Rollback");
  });
  it("الإرسال معاملة واحدة: مستلم + إشعار بوابة + صندوق صادر + مهمة متابعة، وبيتحسب وقت الإرسال مش الإنشاء", () => {
    const send = lib.slice(lib.indexOf("export async function sendNotice"), lib.indexOf("export async function closeNotice"));
    expect(send).toContain("insert into safety_notice_recipients");
    expect(send).toContain("insert into portal_notifications");
    expect(send).toContain("enqueueOutbox(tx");
    expect(send).toContain("createTask(");
    expect(send).toContain("findAffected(tx");
    expect(send).toContain("for update");
    expect(send).toContain("NO_RECIPIENTS");
    expect(send).toMatch(/dedupeKey: `safety:\$\{id\}:\$\{c\.companyId\}`/);
    expect(send).toMatch(/dedupeKey: `safety:\$\{id\}:\$\{Number\(o\.userId\)\}`/);
    expect(route).toContain("db.transaction((tx) => sendNotice(");
  });
  it("الإقرار: مقفول على صف المستلم، مرة واحدة، وبيقفل المهمة، ونطاق الشركة من الجلسة", () => {
    const ack = lib.slice(lib.indexOf("export async function ackNotice"));
    expect(ack).toContain("for update");
    expect(ack).toContain("alreadyAcknowledged");
    expect(ack).toContain("update human_tasks set status = 'done'");
    expect(ack).toContain("r.company_id = ${ctx.companyId}");
    expect(route).toContain("auth.companyId");
    expect(route).toMatch(/!auth\.isOwner && !auth\.can\("orders\.view_company"\)/);
  });
  it("الإقفال بسبب مكتوب وبيلغي المهام المفتوحة بس", () => {
    expect(lib).toContain("اكتب سبب الإقفال");
    expect(lib).toContain("set status = 'cancelled'");
    expect(lib).toContain("t.status in ('open', 'in_progress')");
  });
  it("المسارات: الثابت قبل /:id، الأدوار، التسجيل في main، والإعداد والنوع الخارجي وفحص الصحة", () => {
    expect(route.indexOf('"/safety-notices/affected"')).toBeLessThan(route.indexOf('"/safety-notices/:id"'));
    expect(route).toMatch(/"\/safety-notices",\s*requireAuth,\s*requireRole\(\.\.\.SAFETY_MANAGE_ROLES\)/);
    expect(route).toMatch(/"\/portal\/safety-notices",\s*requirePortalAuth/);
    expect(main).toContain("apiRouter.use(safetyNoticesRouter)");
    expect(read("src/domain/settings-registry.ts")).toContain('key: "safety.ack_hours"');
    expect(isExternalNotice("safety_notice")).toBe(true);
    expect(read("src/lib/systemHealth.ts")).toContain('id: "safety_ack_overdue"');
  });
  it("الويب: أدوار الشاشة = أدوار السيرفر، والقايمة والمسارات والدليل والبوابة والتنبيه", () => {
    const core = read("src/lib/safetyCore.ts");
    const roles = (src: string, name: string) => [...src.slice(src.indexOf(name)).split("]")[0]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort().join(",");
    const web = read("web/src/staff/staffRoles.ts");
    // SAFETY_VIEW_ROLES في السيرفر = أدوار الإدارة + مدير المبيعات (مكتوبة بالنشر)
    expect(roles(web, "SAFETY_PAGE_ROLES")).toBe([...roles(core, "SAFETY_MANAGE_ROLES").split(","), "sales_manager"].sort().join(","));
    expect(core).toMatch(/SAFETY_VIEW_ROLES = \[\.\.\.SAFETY_MANAGE_ROLES, "sales_manager"\]/);
    expect(roles(web, "SAFETY_MANAGE_PAGE_ROLES")).toBe(roles(core, "SAFETY_MANAGE_ROLES"));
    expect(read("src/lib/departments.ts")).toContain('href: "/v2/staff/safety-notices"');
    expect(read("web/src/app/App.tsx")).toContain('path: "/staff/safety-notices"');
    expect(read("web/src/staff/guideScreens.ts")).toContain('id: "safetyNotices"');
    expect(read("web/src/portal/routes.tsx")).toContain('path: "/portal/safety"');
    expect(read("web/src/portal/screens/Home.tsx")).toContain('navigate("/portal/safety")');
    expect(read("web/src/portal/screens/Notifications.tsx")).toContain('"safety_notice"');
  });
  it("أدوار الأرضية بتتحجب عنها هوية العملاء في المعاينة والتفاصيل", () => {
    expect(route).toContain("FACTORY_FLOOR_ROLES.has(req.user!.role)");
    expect(route).toMatch(/maskCompanies\(p\.companies, masked\)/);
    expect(route).toMatch(/ackedBy: null/);
  });
});

