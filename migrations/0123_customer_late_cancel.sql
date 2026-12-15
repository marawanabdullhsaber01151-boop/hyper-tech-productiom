-- 0123 — إلغاء العميل بعد بداية التنفيذ (ADR 0066)
--
-- القرار (المالك، 2026-12-15): لو العميل لغى الطلب وهو في الإنتاج، الإنتاج بيكمل عادي، والناتج بيروح المخزن ويتسجّل بتفاصيله،
-- والفاتورة بتتلغي. يعني الأمر مش بيبقى "cancelled" (دي حالة نهائية بتوقّف الإنتاج)؛ بنسجّل الإلغاء كعلامة جنب الحالة.
--   * أعمدة customer_cancel_* على أمر الإنتاج: وقت الإلغاء، المرحلة، السبب، العضو.
--   * قيد: الأمر الملغي من العميل بيتسلّم للمخزن بس (delivery_type <> 'customer').
--   * جدول sales_invoice_cancellations: إلغاء الفاتورة بسجل عكسي ثابت (مفيش تعديل ولا حذف)؛ الفاتورة الأصلية وختمها زي ما هم.
-- Rollback:
--   DROP TABLE IF EXISTS sales_invoice_cancellations; DROP FUNCTION IF EXISTS sic_immutable();
--   ALTER TABLE production_workflow_orders DROP CONSTRAINT IF EXISTS pwo_customer_cancel_warehouse_only,
--     DROP COLUMN IF EXISTS customer_cancelled_at, DROP COLUMN IF EXISTS customer_cancel_stage,
--     DROP COLUMN IF EXISTS customer_cancel_reason, DROP COLUMN IF EXISTS customer_cancelled_by_member_id;

ALTER TABLE "production_workflow_orders"
  ADD COLUMN IF NOT EXISTS "customer_cancelled_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "customer_cancel_stage" text,
  ADD COLUMN IF NOT EXISTS "customer_cancel_reason" text,
  ADD COLUMN IF NOT EXISTS "customer_cancelled_by_member_id" integer;

ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "pwo_customer_cancel_warehouse_only";
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "pwo_customer_cancel_warehouse_only"
  CHECK ("customer_cancelled_at" IS NULL OR "delivery_type" IS DISTINCT FROM 'customer');

CREATE INDEX IF NOT EXISTS "pwo_customer_cancelled_idx" ON "production_workflow_orders" ("customer_cancelled_at") WHERE "customer_cancelled_at" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "sales_invoice_cancellations" (
  "id" serial PRIMARY KEY,
  "invoice_id" integer NOT NULL UNIQUE REFERENCES "sales_invoices"("id"),
  "order_id" integer NOT NULL,
  "source" text NOT NULL CHECK ("source" IN ('customer_late_cancel', 'customer_cancel')),
  "production_order_id" integer,
  "reason" text,
  "cancelled_by_name" text,
  "cancelled_at" timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION sic_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'INV_CANCELLATION_IMMUTABLE'; END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS sales_invoice_cancellations_guard ON "sales_invoice_cancellations";
CREATE TRIGGER sales_invoice_cancellations_guard BEFORE UPDATE OR DELETE ON "sales_invoice_cancellations" FOR EACH ROW EXECUTE FUNCTION sic_immutable();
