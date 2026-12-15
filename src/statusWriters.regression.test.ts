// lesson:L7 lesson:L8 — كل كاتب مباشر لعمود workflow_status معروف، والعمليات الجماعية بتفحص الحالة.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** الكتّاب المباشرين لـ workflowStatus عن طريق `.set({ ... workflowStatus: ...})`. زوّد حاجة هنا عن قصد بعد مراجعة أثرها على المخزون. */
const STATUS_WRITERS: Record<string, number> = {
  "src/lib/operations-claim.ts": 1,
  "src/routes/portal-orders.ts": 2,
  "src/routes/portal.ts": 1,
  "src/routes/production-workflow.ts": 10,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) out.push(p);
  }
  return out;
}

describe("L7: قائمة الكتّاب المباشرين لحالة أمر الإنتاج", () => {
  it("مفيش كاتب جديد ولا ناقص عن القائمة المعروفة", () => {
    const found: Record<string, number> = {};
    for (const f of walk("src")) {
      const m = readFileSync(f, "utf8").match(/\.set\(\s*\{[^{}]*?workflowStatus\s*:/g);
      if (m) found[f.replace(/\\/g, "/")] = m.length;
    }
    expect(found).toEqual(STATUS_WRITERS);
  });
  it("الانتقالات العامة بتمر من الخدمة الموحّدة (.set(update)) مش من .set مباشر", () => {
    const lib = readFileSync("src/lib/production-lifecycle-transition.ts", "utf8");
    expect(lib).toMatch(/\.set\(update\)/);
  });
});

describe("L8: الرفض الجماعي لإرسالية البوابة", () => {
  const r = readFileSync("src/routes/portal-orders.ts", "utf8");
  const reject = r.slice(r.indexOf("/portal-orders/:batchRef/reject"));
  it("بيفحص حالة كل صنف قبل ما يلغي", () => {
    expect(reject).toMatch(/assertCancellable\(o\.workflowStatus\)/);
  });
  it("وشرط الحالة جوه الـ UPDATE نفسه (دفاع مزدوج)", () => {
    expect(reject).toMatch(/inArray\(productionWorkflowOrdersTable\.workflowStatus, \[\.\.\.CANCELLABLE_WORKFLOW_STATUSES\]\)/);
  });
});
