-- 0113 (المخازن - المرحلة د): الجرد الدوري (ABC) والتسويات بموافقة.
--   جرد لمخزن واحد: «لقطة» لرصيد النظام وقت البدء، العدّ الفعلي، سبب لكل فرق، ثم اعتماد حسب قيمة الفرق
--   (تحت الحد: مدير المخازن، فوقه أو تكلفة مجهولة: الإدارة العليا). الاعتماد بيطبّق «فرق» (المعدود − اللقطة) كحركة
--   دخول/خروج مربوطة بالجرد، فأي حركة حصلت بعد بدء الجرد ماتضيعش.
--   حالات: open → submitted → approved | rejected، وopen|submitted → cancelled. المقفول مابيرجعش.
-- جرد واحد مفتوح (open|submitted) لكل مخزن في نفس الوقت (فهرس فريد جزئي). القاعدة بتمنع كمية معدودة سالبة.
-- مابيلمسش أي بيانات موجودة. متوافق مع الكود القديم (جداول جديدة بس).
-- Rollback: DROP TABLE IF EXISTS stock_count_lines; DROP TABLE IF EXISTS stock_counts; DROP FUNCTION IF EXISTS sc_guard();

CREATE TABLE IF NOT EXISTS "stock_counts" (
  "id" serial PRIMARY KEY,
  "number" text,
  "warehouse_id" integer NOT NULL REFERENCES "warehouses"("id"),
  "abc_class" text,
  "status" text NOT NULL DEFAULT 'open',
  "notes" text,
  "total_diff_value" numeric(14, 2),
  "approval_level" text,
  "decision_note" text,
  "created_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "submitted_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "submitted_at" timestamptz,
  "decided_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "decided_at" timestamptz,
  CONSTRAINT "stock_counts_status_chk" CHECK ("status" IN ('open', 'submitted', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT "stock_counts_abc_chk" CHECK ("abc_class" IS NULL OR "abc_class" IN ('A', 'B', 'C')),
  CONSTRAINT "stock_counts_level_chk" CHECK ("approval_level" IS NULL OR "approval_level" IN ('none', 'manager', 'top'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_number_unique" ON "stock_counts" ("number") WHERE "number" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_one_open_per_wh" ON "stock_counts" ("warehouse_id") WHERE "status" IN ('open', 'submitted');
CREATE INDEX IF NOT EXISTS "stock_counts_status_idx" ON "stock_counts" ("status", "created_at");

CREATE TABLE IF NOT EXISTS "stock_count_lines" (
  "id" serial PRIMARY KEY,
  "count_id" integer NOT NULL REFERENCES "stock_counts"("id") ON DELETE CASCADE,
  "item_id" integer NOT NULL REFERENCES "inventory_items"("id"),
  "abc_class" text,
  "system_qty" numeric(14, 3) NOT NULL,
  "counted_qty" numeric(14, 3),
  "unit_cost" numeric(14, 4),
  "diff_reason" text,
  CONSTRAINT "stock_count_lines_counted_chk" CHECK ("counted_qty" IS NULL OR "counted_qty" >= 0),
  CONSTRAINT "stock_count_lines_system_chk" CHECK ("system_qty" >= 0),
  CONSTRAINT "stock_count_lines_abc_chk" CHECK ("abc_class" IS NULL OR "abc_class" IN ('A', 'B', 'C')),
  CONSTRAINT "stock_count_lines_item_unique" UNIQUE ("count_id", "item_id")
);

CREATE INDEX IF NOT EXISTS "stock_count_lines_item_idx" ON "stock_count_lines" ("item_id");

-- الجرد المقفول (اتعتمد/اترفض/اتلغى) مابيتغيّرش، ومخزن الجرد مابيتغيّرش أبدًا، ومينفعش يتعتمد/يترفض من غير ما يتسلّم.
CREATE OR REPLACE FUNCTION sc_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id THEN
    RAISE EXCEPTION 'SC_CLOSED: مخزن الجرد مينفعش يتغيّر';
  END IF;
  IF OLD.status IN ('approved', 'rejected', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'SC_CLOSED: الجرد اتقفل ومينفعش يتعدّل';
  END IF;
  IF OLD.status = 'open' AND NEW.status IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'SC_FLOW: الجرد لازم يتسلّم الأول قبل الاعتماد أو الرفض';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sc_guard_trg ON stock_counts;
CREATE TRIGGER sc_guard_trg BEFORE UPDATE ON stock_counts FOR EACH ROW EXECUTE FUNCTION sc_guard();
