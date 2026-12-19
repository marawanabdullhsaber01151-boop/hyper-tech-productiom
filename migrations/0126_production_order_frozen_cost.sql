-- 0126 — تكلفة الأمر المجمّدة بالقروش (T1 مرحلة 2، الشريحة 2، ADR 0069)
--   frozen_cost_piasters: تكلفة خامات الأمر (شاملة الطول والهالك وتجميع الوسيط) وقت الإنشاء، بالقروش (عدد صحيح).
--   null = التفكيك مش ممكن وقت الإنشاء (وصفة ناقصة/دورة). لقطة الكميات نفسها في bom_snapshot.frozenExplosion (بدون أسعار).
-- Rollback: ALTER TABLE production_workflow_orders DROP COLUMN frozen_cost_piasters;
ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "frozen_cost_piasters" bigint;
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_workflow_orders_frozen_cost_nonneg";
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_workflow_orders_frozen_cost_nonneg" CHECK ("frozen_cost_piasters" IS NULL OR "frozen_cost_piasters" >= 0);
