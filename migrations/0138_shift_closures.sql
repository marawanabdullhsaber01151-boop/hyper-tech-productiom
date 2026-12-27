-- T4-D (ADR 0089): تسليم ناتج كروت التشغيل لمخزن (سجل عهدة) + إقفال الوردية.
-- Rollback: ALTER TABLE production_job_cards DROP COLUMN shift_closure_id; DROP TABLE production_output_handovers; DROP TABLE production_shift_closures; DELETE FROM phase0_number_sequences WHERE sequence_key='shift_closure';
INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding")
VALUES ('shift_closure', 'SC-', 1, 6)
ON CONFLICT ("sequence_key") DO NOTHING;

CREATE TABLE IF NOT EXISTS "production_shift_closures" (
  "id" serial PRIMARY KEY,
  "closure_number" text NOT NULL UNIQUE,
  "closure_date" date NOT NULL,
  "shift_code" text,
  "cards_count" integer NOT NULL,
  "good_qty" numeric(14,3) NOT NULL,
  "scrap_qty" numeric(14,3) NOT NULL,
  "rework_qty" numeric(14,3) NOT NULL,
  "stoppage_minutes" integer NOT NULL DEFAULT 0,
  "notes" text,
  "closed_by" integer NOT NULL REFERENCES "system_users"("id"),
  "closed_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "production_shift_closures_counts_check" CHECK ("cards_count" > 0 AND "good_qty" >= 0 AND "scrap_qty" >= 0 AND "rework_qty" >= 0 AND "stoppage_minutes" >= 0)
);
CREATE INDEX IF NOT EXISTS "production_shift_closures_date_idx" ON "production_shift_closures" ("closure_date" DESC, "id" DESC);

CREATE TABLE IF NOT EXISTS "production_output_handovers" (
  "id" serial PRIMARY KEY,
  "job_card_id" integer NOT NULL REFERENCES "production_job_cards"("id"),
  "warehouse_id" integer NOT NULL REFERENCES "warehouses"("id"),
  "qty" numeric(12,3) NOT NULL,
  "notes" text,
  "handed_by" integer NOT NULL REFERENCES "system_users"("id"),
  "handed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "voided_at" timestamp with time zone,
  "voided_by" integer REFERENCES "system_users"("id"),
  "void_reason" text,
  CONSTRAINT "production_output_handovers_qty_check" CHECK ("qty" > 0),
  CONSTRAINT "production_output_handovers_void_check" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by" IS NULL))
);
CREATE INDEX IF NOT EXISTS "production_output_handovers_card_idx" ON "production_output_handovers" ("job_card_id");
CREATE INDEX IF NOT EXISTS "production_output_handovers_wh_idx" ON "production_output_handovers" ("warehouse_id");

ALTER TABLE "production_job_cards" ADD COLUMN IF NOT EXISTS "shift_closure_id" integer REFERENCES "production_shift_closures"("id");
CREATE INDEX IF NOT EXISTS "production_job_cards_closure_idx" ON "production_job_cards" ("shift_closure_id");
