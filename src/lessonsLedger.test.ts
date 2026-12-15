// سجل الدروس: كل خطأ سابق = قاعدة + اختبار حقيقي فيه علامة `lesson:<id>` + كلمات حارسة بتثبت إن الاختبار لسه بيختبر الموضوع.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Lesson { id: string; title: string; rule: string; test: string; ref: string; severity: string; date: string; guards: string[] }
const ledger = JSON.parse(readFileSync("docs/lessons/LEDGER.json", "utf8")) as { version: number; lessons: Lesson[] };
const SEVERITIES = ["critical", "high", "medium", "low"];

describe("سجل الدروس (LEDGER)", () => {
  it("معرّفات فريدة وكل الحقول موجودة وصالحة", () => {
    const ids = ledger.lessons.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const l of ledger.lessons) {
      expect(l.id).toMatch(/^L\d+$/);
      for (const k of ["title", "rule", "test", "ref"] as const) expect(l[k].trim().length).toBeGreaterThan(3);
      expect(SEVERITIES).toContain(l.severity);
      expect(l.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Array.isArray(l.guards) && l.guards.length > 0).toBe(true);
    }
  });
  it.each(ledger.lessons.map((l) => [l.id, l.test] as const))("%s: ملف الاختبار موجود وفيه العلامة وفيه اختبارات فعلية", (id, test) => {
    expect(existsSync(test)).toBe(true);
    const body = readFileSync(test, "utf8");
    expect(body).toContain(`lesson:${id}`);
    expect(body).toMatch(/\bit(\.each)?\(|\btest\(/);
  });
  it.each(ledger.lessons.map((l) => [l.id, l] as const))("%s: الكلمات الحارسة لسه في الاختبار", (_id, l) => {
    const body = readFileSync(l.test, "utf8");
    for (const g of l.guards) expect(body).toContain(g);
  });
  it("أي علامة lesson:Lx في اختبار مسجّل لازم تكون ليها درس", () => {
    const known = new Set(ledger.lessons.map((l) => l.id));
    for (const l of ledger.lessons) {
      for (const m of readFileSync(l.test, "utf8").matchAll(/lesson:(L\d+)/g)) expect(known.has(m[1]!)).toBe(true);
    }
  });
});
