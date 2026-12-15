// lesson:L3 — ويندوز مابيفرّقش بين الحروف الكبيرة والصغيرة: ممنوع ملفين في نفس المجلد بيختلفوا في الحالة بس.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function collisions(dir: string, out: string[] = []): string[] {
  const names = readdirSync(dir);
  const seen = new Map<string, string>();
  for (const n of names) {
    const k = n.toLowerCase();
    const prev = seen.get(k);
    if (prev !== undefined && prev !== n) out.push(`${dir}: ${prev} / ${n}`);
    seen.set(k, n);
  }
  for (const n of names) {
    if (n === "node_modules" || n === "dist" || n.startsWith(".")) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) collisions(p, out);
  }
  return out;
}

describe("L3: مفيش ملفات بتختلف في حالة الحروف بس", () => {
  it.each(["src", "web/src", "migrations", "scripts", "docs"])("%s", (root) => {
    expect(collisions(root)).toEqual([]);
  });
});
