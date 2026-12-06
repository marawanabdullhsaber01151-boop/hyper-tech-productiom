-- 0120 — أوامر الإنتاج الداخلية للمنتجات الوسيطة (تحت التشغيل) — خطة المخازن W6
--
-- المشكلة: المنتج الوسيط (item_type = 'wip') ماكانش له مسار خاص: بيتعمل له أمر على نفس مسار منتج العميل (اسم عميل وتسليم للعميل)،
-- ووصفته كانت بتظهر في كتالوج البوابة فالعميل يقدر يطلبه.
--   - order_kind = 'customer' (الافتراضي، زي ما هو) أو 'internal_wip' (أمر داخلي لمنتج وسيط).
--   - الأمر الداخلي مالوش عميل ولا أمر بيع ومايتسلّمش للعميل أبدًا: قيد في القاعدة مش بس في الكود.
--   - أوامر طلبات الإنتاج القديمة لوصفات وسيطة بتتصنّف داخلي (باستثناء اللي اتسلّم للعميل فعلًا).
--
-- Rollback:
--   ALTER TABLE production_workflow_orders DROP CONSTRAINT IF EXISTS production_wf_internal_wip_shape;
--   ALTER TABLE production_workflow_orders DROP CONSTRAINT IF EXISTS production_wf_order_kind_check;
--   DROP INDEX IF EXISTS production_wf_order_kind_idx;
--   ALTER TABLE production_workflow_orders DROP COLUMN IF EXISTS order_kind;

ALTER TABLE "production_workflow_orders" ADD COLUMN IF NOT EXISTS "order_kind" text NOT NULL DEFAULT 'customer';
--> statement-breakpoint
UPDATE "production_workflow_orders" o
SET "order_kind" = 'internal_wip'
WHERE o."canonical_source_type" = 'production_request'
  AND o."portal_customer_id" IS NULL
  AND o."sales_order_id" IS NULL
  AND o."delivery_type" IS DISTINCT FROM 'customer'
  AND EXISTS (
    SELECT 1 FROM "bom_recipes" r JOIN "foundation_items" f ON f."id" = r."foundation_item_id"
    WHERE r."id" = o."bom_recipe_id" AND f."item_type" = 'wip'
  );
--> statement-breakpoint
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_wf_order_kind_check";
--> statement-breakpoint
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_wf_order_kind_check" CHECK ("order_kind" IN ('customer', 'internal_wip'));
--> statement-breakpoint
ALTER TABLE "production_workflow_orders" DROP CONSTRAINT IF EXISTS "production_wf_internal_wip_shape";
--> statement-breakpoint
ALTER TABLE "production_workflow_orders" ADD CONSTRAINT "production_wf_internal_wip_shape" CHECK (
  "order_kind" <> 'internal_wip'
  OR ("portal_customer_id" IS NULL AND "sales_order_id" IS NULL AND "delivery_type" IS DISTINCT FROM 'customer')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_wf_order_kind_idx" ON "production_workflow_orders" ("order_kind", "workflow_status");
