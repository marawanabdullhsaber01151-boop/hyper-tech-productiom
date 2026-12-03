-- 0118 — تحويلات التشغيل بمخزن معروف — خطة المخازن W3
--
-- كل تحويل خامات بيسجّل المخزن اللي الخامة طالعة منه (أو راجعة له) بدل الصرف الضمني من الافتراضي.
-- العمود NULL للصفوف القديمة، والكود بيعاملها بالسلوك القديم (الصرف من الافتراضي أولًا). إضافة فقط، متوافقة مع الكود القديم.
--   operation_transfers.warehouse_id   مرجع للمخزن (اختياري)
--
-- Rollback:
--   DROP INDEX IF EXISTS operation_transfers_warehouse_idx; ALTER TABLE operation_transfers DROP COLUMN IF EXISTS warehouse_id;

ALTER TABLE "operation_transfers" ADD COLUMN IF NOT EXISTS "warehouse_id" integer REFERENCES "warehouses"("id");
CREATE INDEX IF NOT EXISTS "operation_transfers_warehouse_idx" ON "operation_transfers" ("warehouse_id");
