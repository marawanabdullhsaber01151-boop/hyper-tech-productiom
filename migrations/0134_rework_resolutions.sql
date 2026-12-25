-- 0134 — حسم كمية إعادة التشغيل في دفعة الإنتاج (T2-S3، ADR 0082)
--   كل حسم: كمية اتحوّلت من «إعادة تشغيل» لـ«مقبول» أو «هالك» (سجل ثابت، مفيش تعديل ولا مسح).
-- Rollback: DROP TABLE production_rework_resolutions;
CREATE TABLE IF NOT EXISTS "production_rework_resolutions" (
  "id" serial PRIMARY KEY,
  "batch_id" integer NOT NULL REFERENCES "production_batches"("id"),
  "accepted_qty" numeric(14,3) NOT NULL DEFAULT 0,
  "scrap_qty" numeric(14,3) NOT NULL DEFAULT 0,
  "reason" text,
  "resolved_by" integer NOT NULL REFERENCES "system_users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "production_rework_resolutions_qty_ck" CHECK ("accepted_qty" >= 0 AND "scrap_qty" >= 0 AND ("accepted_qty" + "scrap_qty") > 0),
  CONSTRAINT "production_rework_resolutions_scrap_reason_ck" CHECK ("scrap_qty" = 0 OR length(btrim(coalesce("reason", ''))) >= 3)
);
CREATE INDEX IF NOT EXISTS "production_rework_resolutions_batch_idx" ON "production_rework_resolutions" ("batch_id", "created_at");
