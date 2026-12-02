-- 0117 — حركات المخزون: العكس بدل الحذف — خطة المخازن W2
--
-- التصحيح بحركة عكسية (reference_type = 'reversal'، reference_id = رقم الحركة الأصلية) في نفس المخزن، مرة واحدة بس لكل حركة.
-- الفهرس الفريد الجزئي بيمنع عكس نفس الحركة مرتين حتى لو طلبين اتبعتوا في نفس اللحظة. إضافات فقط (متوافقة مع الكود القديم).
--   stock_movements_reversal_uniq    فهرس فريد جزئي على (reference_id) للحركات العكسية
--   stock_movements_item_wh_idx      فهرس (الصنف، المخزن، الرقم) لحساب الرصيد بعد كل حركة وقايمة حركات المخزن
--
-- Rollback:
--   DROP INDEX IF EXISTS stock_movements_reversal_uniq; DROP INDEX IF EXISTS stock_movements_item_wh_idx;

CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_reversal_uniq" ON "stock_movements" ("reference_id") WHERE "reference_type" = 'reversal';
CREATE INDEX IF NOT EXISTS "stock_movements_item_wh_idx" ON "stock_movements" ("inventory_item_id", "warehouse_id", "id");
