-- 0129 — ربط أمر المنتج الوسيط بالأمر اللي طلبه (T1 مرحلة 2، ADR 0072)
--   parent_order_id: الأمر الأصل (أمر عميل أو وسيط أعلى) اللي اتعمل الوسيط عشانه. null = أمر وسيط مستقل.
--   القيود: الابن لازم يكون أمر وسيط داخلي، ومينفعش يتربط بنفسه، والأصل مايتحذفش وله أبناء (RESTRICT).
-- Rollback: ALTER TABLE production_workflow_orders DROP COLUMN parent_order_id;
ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "parent_order_id" integer REFERENCES "production_workflow_orders"("id") ON DELETE RESTRICT;
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_workflow_orders_parent_rules";
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_workflow_orders_parent_rules" CHECK ("parent_order_id" IS NULL OR ("order_kind" = 'internal_wip' AND "parent_order_id" <> "id"));
CREATE INDEX IF NOT EXISTS "production_workflow_orders_parent_idx" ON "production_workflow_orders" ("parent_order_id") WHERE "parent_order_id" IS NOT NULL;
