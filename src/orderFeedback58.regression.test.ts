import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

// الخطوة 58: تقييم الطلب بعد التسليم + مهمة اتصال للمنخفض. كل واحد من دول فخ حقيقي.
describe("خطوة 58: تقييم الطلب والشكاوى", () => {
  const mig = read("migrations/0119_order_feedback.sql");
  const lib = read("src/lib/orderFeedback.ts");
  const route = read("src/routes/orderFeedback.ts");

  it("الهجرة: تقييم واحد لكل إرسالية، نجوم 1..5، تعليق محدود، ومحتوى ثابت", () => {
    expect(mig).toContain('"batch_ref" text NOT NULL UNIQUE');
    expect(mig).toContain('CHECK ("stars" BETWEEN 1 AND 5)');
    expect(mig).toContain("char_length");
    expect(mig).toContain("BEFORE UPDATE");
    expect(mig).toContain("Rollback");
  });
  it("الإنشاء في معاملة واحدة: قفل الأوامر، تحقق التسليم، INSERT … ON CONFLICT، ومهمة الاتصال بنفس المعاملة", () => {
    expect(lib).toContain("for update");
    expect(lib).toContain("eligibility(");
    expect(lib).toContain("on conflict (batch_ref) do nothing");
    expect(lib).toMatch(/createTask\([\s\S]*null, undefined, tx/);
    expect(lib).toContain("dedupeKey: `feedback:${batchRef}`");
    expect(lib).toContain("writePortalAudit(tx");
  });
  it("نطاق الشركة من الجلسة مش من الطلب، والعضو لازم يشوف الإرسالية", () => {
    expect(lib).toContain("portal_customer_id = ${ctx.companyId}");
    expect(route).toContain("auth.companyId");
    expect(route).not.toMatch(/req\.body[\s\S]{0,60}companyId/);
    expect(lib).toContain("memberMayRate(");
    expect(route).toContain('auth.can("orders.view_company")');
    expect(route).toContain('auth.can("orders.view_own")');
  });
  it("الحد والمهلة من الإعدادات (مش أرقام مدفونة)", () => {
    const reg = read("src/domain/settings-registry.ts");
    expect(reg).toContain('"feedback.low_stars"');
    expect(reg).toContain('"feedback.reply_hours"');
    expect(lib).toContain('settings["feedback.low_stars"]');
    expect(lib).toContain('settings["feedback.reply_hours"]');
  });
  it("المسارات متركّبة، وقايمة الموظفين محمية بالأدوار", () => {
    expect(read("src/main.ts")).toContain("orderFeedbackRouter");
    expect(route).toContain("requirePortalAuth");
    expect(route).toContain("requireRole(...FEEDBACK_VIEW_ROLES)");
  });
  it("«طلباتي» بترجّع التقييم وcanRate، وفحص الصحة بيراقب الاتصال المتأخر", () => {
    const portal = read("src/routes/portal.ts");
    expect(portal).toContain("canRate:");
    expect(portal).toContain("feedbackOf(db");
    const health = read("src/lib/systemHealth.ts");
    expect(health).toContain('id: "feedback_callback_overdue"');
    expect(health).toContain("t.kind = 'complaint_callback'");
  });
  it("أدوار الشاشة في الويب = أدوار السيرفر، والقايمة فيها الصفحة", () => {
    const core = read("src/lib/feedbackCore.ts");
    const roles = (src: string, name: string) => [...src.slice(src.indexOf(name)).split("]")[0]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort().join(",");
    expect(roles(read("web/src/staff/staffRoles.ts"), "FEEDBACK_PAGE_ROLES")).toBe(roles(core, "FEEDBACK_VIEW_ROLES"));
    expect(read("src/lib/departments.ts")).toContain('href: "/v2/staff/order-feedback"');
  });
});
