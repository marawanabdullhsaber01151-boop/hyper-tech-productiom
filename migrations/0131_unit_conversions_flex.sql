-- 0131 — تحويلات الوحدات المرنة (T1-U / U2، ADR 0074)
--   active: إيقاف بدل المسح لما التحويل يكون مستخدم (القديم يفضل سليم، والجديد مايشوفوش).
--   updated_at: آخر تعديل. + قيد قاعدة بيانات إن العامل نص رقمي موجب (نفس قاعدة الـAPI).
-- Rollback: ALTER TABLE foundation_unit_conversions DROP CONSTRAINT foundation_unit_conversions_factor_pos, DROP COLUMN active, DROP COLUMN updated_at;
ALTER TABLE "foundation_unit_conversions" ADD COLUMN IF NOT EXISTS "active" boolean NOT NULL DEFAULT true;
ALTER TABLE "foundation_unit_conversions" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();
ALTER TABLE "foundation_unit_conversions" DROP CONSTRAINT IF EXISTS "foundation_unit_conversions_factor_pos";
ALTER TABLE "foundation_unit_conversions" ADD CONSTRAINT "foundation_unit_conversions_factor_pos"
  CHECK ("factor" ~ '^\d+(\.\d{1,8})?$' AND (CASE WHEN "factor" ~ '^\d+(\.\d{1,8})?$' THEN "factor"::numeric > 0 ELSE false END));
