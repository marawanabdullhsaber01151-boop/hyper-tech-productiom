-- 0128 — فهرس مكوّنات الوصفة بالوصفة (ADR 0071)
--   الـFK recipe_id (ON DELETE CASCADE) ما كانش عليه فهرس: كل قراءة مكوّنات وصفة وكل حذف وصفة كان بيعمل مسح كامل للجدول.
--   فهرس على الوصفة + فهرس جزئي على الوسيط (child_recipe_id) لاستعلام «بيدخل في إيه».
-- Rollback: DROP INDEX IF EXISTS bom_recipe_items_recipe_idx; DROP INDEX IF EXISTS bom_recipe_items_inventory_idx;
CREATE INDEX IF NOT EXISTS "bom_recipe_items_recipe_idx" ON "bom_recipe_items" ("recipe_id");
CREATE INDEX IF NOT EXISTS "bom_recipe_items_inventory_idx" ON "bom_recipe_items" ("inventory_item_id") WHERE "inventory_item_id" IS NOT NULL;
