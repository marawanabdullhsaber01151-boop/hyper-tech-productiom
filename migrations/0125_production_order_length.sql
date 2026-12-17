-- 0125 — طول المنتج على أمر الإنتاج (T1 مرحلة 2، ADR 0068)
--   length_m: طول المنتج بالمتر (مشترك 3م مثلًا). null = الوصفة مش معتمدة على الطول.
--   بيدخل في حساب الخامات: الكمية = (qty + qty_per_meter × الطول) × كمية الأمر ÷ (1 − هالك%).
-- Rollback: ALTER TABLE production_workflow_orders DROP COLUMN length_m;
ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "length_m" numeric(8,3);
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_workflow_orders_length_pos";
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_workflow_orders_length_pos" CHECK ("length_m" IS NULL OR ("length_m" > 0 AND "length_m" <= 1000));
