/** @format */
// سكريبت تصفير النظام: بيسيب المستخدمين والبيانات الأساسية والإعدادات بس، وبيتحدّث لوحده مع أي جدول جديد.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-ignore سكريبت .mjs من غير تعريف أنواع
import * as modRaw from "../scripts/reset-test-data.mjs";

const root = resolve(__dirname, "..");
const script = readFileSync(resolve(root, "scripts/reset-test-data.mjs"), "utf8");

function allTables(): string[] {
  const names = new Set<string>();
  for (const f of readdirSync(resolve(root, "src/db/schema"))) {
    if (!f.endsWith(".ts") || f.includes("test")) continue;
    for (const m of readFileSync(resolve(root, "src/db/schema", f), "utf8").matchAll(/pgTable\(\s*"([a-z_0-9]+)"/g)) names.add(m[1]);
  }
  for (const f of readdirSync(resolve(root, "migrations"))) {
    for (const m of readFileSync(resolve(root, "migrations", f), "utf8").matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"?([a-z_0-9]+)"?/gi)) names.add(m[1]);
  }
  return [...names].sort();
}


const mod: any = modRaw;

describe("reset-test-data", () => {
  const tables = allTables();
  const { kept, cleared } = mod.classify(tables, { seeded: mod.seededTables() });

  it("المستخدمين وصلاحياتهم محميين", () => {
    for (const t of ["system_users", "permission_overrides", "delegations", "user_preferences", "login_sessions", "warehouse_keepers"]) expect(kept.has(t), t).toBe(true);
  });
  it("كل جداول البيانات الأساسية محمية", () => {
    const f = tables.filter((t) => t.startsWith("foundation_"));
    expect(f.length).toBeGreaterThan(5);
    for (const t of f) expect(kept.has(t), t).toBe(true);
  });
  it("إعدادات النظام اللي بتوقّفه لو اتمسحت محمية", () => {
    for (const t of ["system_settings", "_migrations_applied", "phase0_number_sequences", "approval_policies", "sod_rules", "warehouses", "gl_accounts", "delivery_method_rules"]) expect(kept.has(t), t).toBe(true);
  });
  it("سجل النشاط والتدقيق والسلة وكل بيانات الأعمال بتتمسح", () => {
    for (const t of ["audit_events", "trash", "notifications", "stock_movements", "stock_balances", "sales_orders", "sales_invoices", "purchase_orders", "production_workflow_orders", "bom_recipes", "inventory_items", "contacts", "portal_users", "chat_messages", "gl_journal_entries"]) expect(cleared.includes(t), t).toBe(true);
  });
  it("جدول جديد مجهول بيتمسح، وجدول هجرة زرعت فيه إعداد بيتحمي", () => {
    const r = mod.classify([...tables, "brand_new_table", "seeded_cfg"], { seeded: new Set([...mod.seededTables(), "seeded_cfg"]) });
    expect(r.cleared).toContain("brand_new_table");
    expect(r.kept.has("seeded_cfg")).toBe(true);
  });
  it("--keep بيحمي جدول زيادة", () => {
    expect(mod.classify(tables, { keep: ["sales_orders"], seeded: mod.seededTables() }).kept.has("sales_orders")).toBe(true);
  });
  it("ضمانات الأمان في السكريبت", () => {
    expect(script).toContain("SET LOCAL hypertech.audit_maintenance = 'on'");
    expect(script).toContain('answer !== "RESET"');
    expect(script).toContain("--rehearse");
    expect(script).toMatch(/TRUNCATE TABLE \$\{cleared\.map\(q\)\.join\(", "\)\} RESTART IDENTITY`/);
    expect(script).not.toMatch(/TRUNCATE[^`]*CASCADE/);
    expect(script).toContain("فشل التحقق، اتعمل ROLLBACK");
    expect(script).toContain("next_value = 1");
  });
  it("أعمدة العلاقات بتتقرا كمصفوفة نصوص (attname من نوع name مش بيتحوّل لمصفوفة في pg)", () => {
    expect(script).toContain("array_agg(a.attname::text ORDER BY k.ord) AS cols");
  });
  it("علاقة CASCADE من جدول محمي: الصفوف التابعة بتتمسح بدل ما التنفيذ يقف (portal_channels, portal_roles, chat_push_subscriptions)", () => {
    expect(script).toContain("c.confdeltype AS del_type");
    expect(script).toContain('e.del_type === "c"');
    expect(script).toContain("has_notnull && !e.cascade");
    expect(script).toMatch(/DELETE FROM \$\{q\(e\.child\)\} WHERE/);
    expect(script).toContain("...cascadeRemoved.keys()");
  });
});
