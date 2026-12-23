-- 0133 — الكمية الفعلية بوحدة المخزون عند فحص استلام وحدة شراء متغيرة (U5، ADR 0079)
--   stock_qty_actual: اللي اتقاس فعلًا للمقبول (مثلًا 487.5 متر لبكرة اسمها 500). فاضي = اتحسب بالمعامل الاسمي.
--   actual_reason: سبب الفرق لو عدّى سماح الإعداد purchasing.variable_unit_tolerance_pct.
-- Rollback: ALTER TABLE purchase_receipt_lines DROP CONSTRAINT purchase_receipt_lines_actual_pos, DROP COLUMN stock_qty_actual, DROP COLUMN actual_reason;
ALTER TABLE "purchase_receipt_lines" ADD COLUMN IF NOT EXISTS "stock_qty_actual" numeric(14,3);
ALTER TABLE "purchase_receipt_lines" ADD COLUMN IF NOT EXISTS "actual_reason" text;
ALTER TABLE "purchase_receipt_lines" DROP CONSTRAINT IF EXISTS "purchase_receipt_lines_actual_pos";
ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_actual_pos" CHECK ("stock_qty_actual" IS NULL OR "stock_qty_actual" > 0);
