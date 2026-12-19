-- 0127 — هالك ثابت لكل تشغيلة على مكوّن الوصفة (T1، ADR 0070)
--   scrap_fixed_qty: كمية بوحدة المكوّن بتضيع في كل تشغيلة مهما كان العدد (بداية الحقن، معايرة التقطيع). بتتضاف مرة واحدة للمسحوب.
--   بيكمّل scrap_pct (المتغيّر): المسحوب = الصافي ÷ (1 − هالك%) + scrap_fixed_qty. (SAP/Dynamics: constant vs variable scrap)
-- Rollback: ALTER TABLE bom_recipe_items DROP COLUMN scrap_fixed_qty;
ALTER TABLE "bom_recipe_items" ADD COLUMN IF NOT EXISTS "scrap_fixed_qty" numeric(12,3) NOT NULL DEFAULT 0;
ALTER TABLE "bom_recipe_items" DROP CONSTRAINT IF EXISTS "bom_items_fixed_scrap_nonneg";
ALTER TABLE "bom_recipe_items" ADD CONSTRAINT "bom_items_fixed_scrap_nonneg" CHECK ("scrap_fixed_qty" >= 0);
