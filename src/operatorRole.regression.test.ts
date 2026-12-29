// lesson:L30
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "./lib/actionRegistry";
import { DEPARTMENTS, getNavForRole } from "./lib/departments";
import { USER_ROLES } from "./lib/roles";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const pageIds = (role: (typeof USER_ROLES)[number]) => getNavForRole(role).flatMap((d) => d.subFunctions.flatMap((s) => s.pages.map((p) => p.id)));

describe("دور عامل الإنتاج — أقل صلاحية (L30، ADR 0088)", () => {
  it("الدور موجود وصلاحيته jobCards.own + cartons.pack بس (مش execute ولا view ولا أي إجراء تاني)", () => {
    expect(USER_ROLES).toContain("production_operator");
    const keys = ACTION_REGISTRY.filter((a) => (a.defaultRoles as readonly string[]).includes("production_operator")).map((a) => a.key);
    expect(keys).toEqual(["jobCards.own", "cartons.pack"]); // التعبئة (ADR 0090): طباعة استيكر فقط، مفيش مخزن ولا إنتاج
  });
  it("القايمة: صفحة «شغلي» وبس (مفيش أوامر إنتاج ولا مخزن ولا تقارير)", () => {
    expect(pageIds("production_operator").filter((id) => id !== "approvals")).toEqual(["my-work", "packing"]);
  });
  it("رئيس المجلس والمشرف يشوفوا «شغلي» برضه، وباقي الأدوار لا", () => {
    for (const r of USER_ROLES) expect(pageIds(r).includes("my-work")).toBe(["chairman", "production_operator", "supervisor"].includes(r));
  });
  it("أدوار الراوتر في الويب = أدوار صفحة القايمة (من غير انحراف)", () => {
    const page = DEPARTMENTS.flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).find((p) => p.id === "my-work")!;
    const web = read("../web/src/staff/myWorkRoles.ts");
    const listed = [...web.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...page.roles].sort());
  });
});

describe("مسارات السيرفر للعامل بحسابه (L30)", () => {
  const src = read("./routes/job-cards.ts");
  it("أسباب الهالك للعامل: مسار قراءة بصلاحية OWN وللفعّال بس", () => {
    expect(src).toContain('router.get("/job-cards/scrap-reasons", requireAuth, requirePermission(OWN)');
    expect(src).toContain("eq(productionScrapReasonsTable.active, true)");
  });
  it("«أنا مين»: بيرجّع workerLinked عشان الصفحة تفرّق بين مفيش شغل وحساب مش مربوط", () => {
    expect(src).toContain("workerLinked: !!w");
  });
  it("القايمة لغير المشرف مقيّدة بكروته، والعامل مش بيقدر يلغي", () => {
    expect(src).toContain("!canManage || q.mine");
    expect(src).toMatch(/router\.patch\("\/job-cards\/:id\/cancel", requireAuth, requirePermission\(MANAGE\)/);
  });
});
