-- 0130 — الكمية الفعلية المستلمة عند التسليم للمخزن (T2، ADR 0073)
--   delivered_qty: اللي الأمين عدّه فعلًا (مش كمية الأمر) — دي اللي بتدخل المخزون.
--   delivery_variance_reason: سبب الفرق لو خرج عن نسبة السماح (إعداد production.delivery_tolerance_pct).
-- Rollback: ALTER TABLE production_workflow_orders DROP COLUMN delivered_qty, DROP COLUMN delivery_variance_reason;
ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "delivered_qty" numeric(14,3);
ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "delivery_variance_reason" text;
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_workflow_orders_delivered_qty_pos";
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_workflow_orders_delivered_qty_pos" CHECK ("delivered_qty" IS NULL OR "delivered_qty" > 0);
