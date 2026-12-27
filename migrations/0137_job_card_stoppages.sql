-- 0137 — ربط توقف الماكينة بكارت التشغيل (T4-B، ADR 0087)
--   التوقف نفسه هو سجل production_downtimes الموجود (أساس OEE)؛ بنضيف بس ربطه بالكارت.
-- Rollback: DROP INDEX IF EXISTS production_downtimes_job_card_idx; ALTER TABLE production_downtimes DROP COLUMN IF EXISTS job_card_id;
ALTER TABLE "production_downtimes" ADD COLUMN IF NOT EXISTS "job_card_id" integer REFERENCES "production_job_cards"("id");
CREATE INDEX IF NOT EXISTS "production_downtimes_job_card_idx" ON "production_downtimes" ("job_card_id") WHERE "job_card_id" IS NOT NULL;
