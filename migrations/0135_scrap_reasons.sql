-- 0135 — أسباب الهالك ككتالوج قابل للتعديل + سجل هالك ثابت بسبب لكل كمية (T2-S5، ADR 0084)
--   كل كمية هالك (من تأكيد العملية أو من حسم إعادة التشغيل) لازم ليها كود سبب؛ الباريتو بيتحسب من السجل.
-- Rollback: DROP TABLE production_scrap_entries; DROP TABLE production_scrap_reasons;
CREATE TABLE IF NOT EXISTS "production_scrap_reasons" (
  "id" serial PRIMARY KEY,
  "code" text NOT NULL UNIQUE,
  "label" text NOT NULL,
  "active" boolean NOT NULL DEFAULT true,
  "sort_order" integer NOT NULL DEFAULT 100,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "production_scrap_reasons_code_ck" CHECK ("code" ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT "production_scrap_reasons_label_ck" CHECK (length(btrim("label")) >= 2)
);
INSERT INTO "production_scrap_reasons" ("code", "label", "sort_order") VALUES
  ('material_defect', 'عيب في الخامة', 10),
  ('short_shot', 'تعبئة ناقصة (حقن)', 20),
  ('flash', 'زوائد / بافات (حقن)', 30),
  ('burn_mark', 'حروق أو تغيّر لون', 40),
  ('wrong_cut_length', 'طول قص غلط', 50),
  ('strip_damage', 'تلف في التقشير', 60),
  ('crimp_fail', 'فشل الترميل / التعظيم', 70),
  ('solder_fail', 'لحام معيب', 80),
  ('assembly_error', 'خطأ تجميع', 90),
  ('test_fail', 'فشل الاختبار الكهربائي', 100),
  ('cosmetic', 'عيب شكلي', 110),
  ('setup_trial', 'هالك ضبط الماكينة', 120),
  ('handling_damage', 'تلف أثناء المناولة', 130),
  ('other', 'أخرى', 999)
ON CONFLICT ("code") DO NOTHING;

CREATE TABLE IF NOT EXISTS "production_scrap_entries" (
  "id" serial PRIMARY KEY,
  "batch_id" integer NOT NULL REFERENCES "production_batches"("id"),
  "workflow_order_id" integer NOT NULL REFERENCES "production_workflow_orders"("id"),
  "source" text NOT NULL,
  "qty" numeric(14,3) NOT NULL,
  "reason_code" text NOT NULL REFERENCES "production_scrap_reasons"("code"),
  "note" text,
  "recorded_by" integer NOT NULL REFERENCES "system_users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "production_scrap_entries_qty_ck" CHECK ("qty" > 0),
  CONSTRAINT "production_scrap_entries_source_ck" CHECK ("source" IN ('confirmation', 'rework'))
);
CREATE INDEX IF NOT EXISTS "production_scrap_entries_batch_idx" ON "production_scrap_entries" ("batch_id");
CREATE INDEX IF NOT EXISTS "production_scrap_entries_reason_idx" ON "production_scrap_entries" ("reason_code", "created_at");
CREATE INDEX IF NOT EXISTS "production_scrap_entries_order_idx" ON "production_scrap_entries" ("workflow_order_id");
