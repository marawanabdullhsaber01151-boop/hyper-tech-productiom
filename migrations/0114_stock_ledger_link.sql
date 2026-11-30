-- 0114 — ربط المخازن بالدفتر (م-هـ)
--
-- 1) حساب 5160 «فروق جرد المخزون»: الحساب الوحيد اللي بتتقيّد عليه تسويات الجرد (عجز = مدين، زيادة = دائن).
-- 2) warehouse_transfer_lines.unit_cost: لقطة متوسط التكلفة وقت الاستلام، عشان قيد إعادة التصنيف يتراجع بنفس الرقم.
-- متوافقة مع الكود القديم: عمود اختياري وحساب جديد، ومفيش حاجة قديمة بتعتمد عليهم.
--
-- Rollback:
--   DELETE FROM gl_accounts WHERE code = '5160' AND NOT EXISTS (SELECT 1 FROM gl_journal_lines l WHERE l.account_id = gl_accounts.id);
--   ALTER TABLE warehouse_transfer_lines DROP COLUMN IF EXISTS unit_cost;

ALTER TABLE "warehouse_transfer_lines" ADD COLUMN IF NOT EXISTS "unit_cost" numeric(14,4);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'warehouse_transfer_lines_cost_chk') THEN
    ALTER TABLE "warehouse_transfer_lines" ADD CONSTRAINT "warehouse_transfer_lines_cost_chk" CHECK ("unit_cost" IS NULL OR "unit_cost" >= 0);
  END IF;
END $$;

INSERT INTO "gl_accounts" ("code","name","type","normal_side","is_postable","is_system","parent_id")
SELECT '5160','فروق جرد المخزون','expense','debit',true,true,(SELECT id FROM "gl_accounts" WHERE code = '5100')
ON CONFLICT ("code") DO NOTHING;
