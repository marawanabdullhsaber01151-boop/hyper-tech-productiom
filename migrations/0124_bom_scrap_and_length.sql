-- 0124 — قائمة المواد متعددة المستويات: نسبة هالك وكمية لكل متر على مكوّن الوصفة (ADR 0067)
--   scrap_pct: نسبة الهالك من الإجمالي المسحوب (0..90). المسحوب = الصافي ÷ (1 − هالك).
--   qty_per_meter: كمية إضافية لكل متر طول (سلك = 2 لكل متر). null = مفيش اعتماد على الطول.
-- ملاحظة: أوامر الإنتاج لسه بتستهلك qty بس (التطبيق على الأوامر مرحلة لاحقة)؛ الشجرة والتكلفة بتحسب الاتنين.
-- Rollback: ALTER TABLE bom_recipe_items DROP COLUMN scrap_pct, DROP COLUMN qty_per_meter;
ALTER TABLE "bom_recipe_items"
  ADD COLUMN IF NOT EXISTS "scrap_pct" numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "qty_per_meter" numeric(12,3);
ALTER TABLE "bom_recipe_items" DROP CONSTRAINT IF EXISTS "bom_items_scrap_range";
ALTER TABLE "bom_recipe_items" ADD CONSTRAINT "bom_items_scrap_range" CHECK ("scrap_pct" >= 0 AND "scrap_pct" <= 90);
ALTER TABLE "bom_recipe_items" DROP CONSTRAINT IF EXISTS "bom_items_per_meter_nonneg";
ALTER TABLE "bom_recipe_items" ADD CONSTRAINT "bom_items_per_meter_nonneg" CHECK ("qty_per_meter" IS NULL OR "qty_per_meter" >= 0);
