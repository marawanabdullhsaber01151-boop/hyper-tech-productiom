/** @format */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const core = async () => (await import(pathToFileURL(resolve(process.cwd(), "scripts/testWebCore.mjs")).href)) as {
  startFailures: (o: string) => string[];
  hasRealFailures: (o: string) => boolean;
  shouldRetry: (o: string, c: number) => string[];
};

const startErr = (f: string) => `Unhandled Error ⎯\nError: [vitest-pool]: Failed to start threads worker for test files ${f}.\n ❯ x\n\nCaused by: Error: [vitest-pool-runner]: Timeout waiting for worker to respond\n`;

describe("إعادة ملفات اختبار الواجهة اللي الـworker ما بدأش", () => {
  it("بيلتقط مسارات الملفات (ومسار ويندوز بنقطة وشرطة)", async () => {
    const c = await core();
    const out = startErr("D:/a b/web/src/staff/guide.test.tsx") + startErr("D:/a b/web/src/staff/sales.test.tsx");
    expect(c.startFailures(out)).toEqual(["D:/a b/web/src/staff/guide.test.tsx", "D:/a b/web/src/staff/sales.test.tsx"]);
  });
  it("فشل بدء فقط ← يعيد", async () => {
    const c = await core();
    const out = " Test Files  82 passed (82)\n      Tests  702 passed (702)\n     Errors  3 errors\n" + startErr("web/src/a.test.tsx");
    expect(c.shouldRetry(out, 1)).toEqual(["web/src/a.test.tsx"]);
  });
  it("اختبار فشل فعلًا ← مفيش إعادة (مايخبّيش فشل حقيقي)", async () => {
    const c = await core();
    const out = " Test Files  1 failed | 81 passed (82)\n      Tests  2 failed | 700 passed (702)\n" + startErr("web/src/a.test.tsx");
    expect(c.shouldRetry(out, 1)).toEqual([]);
  });
  it("خطأ غير معالج من نوع تاني ← مفيش إعادة", async () => {
    const c = await core();
    const out = "Unhandled Error ⎯\nTypeError: boom\n" + startErr("web/src/a.test.tsx");
    expect(c.hasRealFailures(out)).toBe(true);
    expect(c.shouldRetry(out, 1)).toEqual([]);
  });
  it("نجاح ← لا شيء", async () => {
    const c = await core();
    expect(c.shouldRetry("ok", 0)).toEqual([]);
  });
  it("package.json بيشغّل السكريبت، وCI بيستخدم npm run test:web", () => {
    const p = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(p.scripts["test:web"]).toBe("node scripts/test-web.mjs");
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain("npm run test:web");
  });
});
