// lesson:L4 lesson:L5 — T3: ثغرة المسار العام + لقطة المسار اللي ماكانتش بتتكتب.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(p, "utf8");

describe("T3/L4: المسار العام بيمرّر generic:true للقائمة البيضاء", () => {
  it("الراوت بيبعت generic: true والخدمة بتفحصه جوه المعاملة بعد قفل الصف", () => {
    expect(src("src/routes/production-lifecycle.ts")).toMatch(/generic: true,/);
    const lib = src("src/lib/production-lifecycle-transition.ts");
    expect(lib).toMatch(/if \(input\.generic\) assertGenericTransitionAllowed\(before\.workflowStatus, input\.targetStatus\)/);
    expect(lib.indexOf(".for(\"update\")")).toBeLessThan(lib.indexOf("assertGenericTransitionAllowed(before"));
  });
  it("مسار partial-completion مش عام (بيمرّر هدفه الثابت بدون generic)", () => {
    const r = src("src/routes/production-lifecycle.ts");
    const i = r.indexOf('targetStatus: "partially_completed"');
    expect(i).toBeGreaterThan(0);
    expect(r.slice(i, i + 400)).not.toMatch(/generic: true/);
  });
});

describe("T3/L5: لقطة المسار بتتكتب فعلًا عند إنشاء الأمر", () => {
  it("إنشاء أمر عميل وأمر داخلي: routing بيتبعت لبناء اللقطة", () => {
    const w = src("src/routes/production-workflow.ts");
    expect((w.match(/routing: routingForOrder,/g) ?? []).length).toBe(2);
    expect((w.match(/await routingForRecipe\(recipe\.id\)/g) ?? []).length).toBe(2);
  });
  it("القراءة قبل فتح المعاملة (مفيش استعلام db جوه tx)", () => {
    const w = src("src/routes/production-workflow.ts");
    for (const m of w.matchAll(/const routingForOrder = await routingForRecipe\(recipe\.id\);\n\s*(\/\/[^\n]*\n\s*)?const order = await db\.transaction/g)) {
      expect(m[0]).toBeTruthy();
    }
    expect(w.match(/routingForRecipe\(recipe\.id\);\n\s*(\/\/[^\n]*\n\s*)?const order = await db\.transaction/g)?.length).toBe(2);
  });
  it("طلب الإنتاج بعد قرار الإدارة وأوامر بوابة العميل بيكتبوا routingSnapshot", () => {
    expect(src("src/routes/production-requests.ts")).toMatch(/routing: routingForRequest,/);
    const p = src("src/routes/portal.ts");
    expect(p).toMatch(/routingSnapshot: routingByRecipe\.get\(item\.bomRecipeId\) \?\? null,/);
    expect(p.indexOf("const routingByRecipe")).toBeLessThan(p.indexOf("const createdOrders = await db.transaction"));
  });
  it("استثناء معروف: تحويل حالة التشغيل لأمر (production-lifecycle) لسه من غير مسار — مسجّل مش مخفي", () => {
    const l = src("src/routes/production-lifecycle.ts");
    const i = l.indexOf("customerRequirement: { source: \"operations_case\"");
    expect(i).toBeGreaterThan(0);
    expect(l.slice(i, i + 200)).not.toMatch(/routing:/);
  });
});
