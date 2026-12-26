-- 0136 — عمال المصنع + كروت التشغيل (T4-A، ADR 0086)
--   كارت التشغيل = توزيع: عملية في المسار ← ماكينة ← عامل ← كمية، ونهايته بتسجّل تأكيد عملية على الدفعة.
--   عامل واحد/ماكينة واحدة ما يشتغلوش على أكتر من كارت «شغّال» في نفس الوقت (فهرس فريد جزئي).
-- Rollback: DROP TABLE production_job_cards; DROP TABLE factory_workers; DELETE FROM phase0_number_sequences WHERE sequence_key='job_card';
CREATE TABLE IF NOT EXISTS "factory_workers" (
  "id" serial PRIMARY KEY,
  "code" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "user_id" integer UNIQUE REFERENCES "system_users"("id"),
  "active" boolean NOT NULL DEFAULT true,
  "notes" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "factory_workers_code_ck" CHECK (length(btrim("code")) BETWEEN 1 AND 20),
  CONSTRAINT "factory_workers_name_ck" CHECK (length(btrim("name")) >= 2)
);

INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding")
VALUES ('job_card', 'JC-', 1, 6)
ON CONFLICT ("sequence_key") DO NOTHING;

CREATE TABLE IF NOT EXISTS "production_job_cards" (
  "id" serial PRIMARY KEY,
  "card_number" text NOT NULL UNIQUE,
  "workflow_order_id" integer NOT NULL REFERENCES "production_workflow_orders"("id"),
  "batch_id" integer NOT NULL REFERENCES "production_batches"("id"),
  "operation_no" integer NOT NULL,
  "operation_name" text NOT NULL,
  "work_center_id" integer REFERENCES "foundation_work_centers"("id"),
  "machine_id" integer NOT NULL REFERENCES "foundation_machines"("id"),
  "worker_id" integer NOT NULL REFERENCES "factory_workers"("id"),
  "shift_code" text,
  "planned_qty" numeric(14,3) NOT NULL,
  "good_qty" numeric(14,3) NOT NULL DEFAULT 0,
  "scrap_qty" numeric(14,3) NOT NULL DEFAULT 0,
  "rework_qty" numeric(14,3) NOT NULL DEFAULT 0,
  "scrap_reason_code" text REFERENCES "production_scrap_reasons"("code"),
  "status" text NOT NULL DEFAULT 'assigned',
  "tools_checked" boolean NOT NULL DEFAULT false,
  "started_at" timestamptz,
  "ended_at" timestamptz,
  "confirmation_id" integer REFERENCES "production_operation_confirmations"("id"),
  "cancel_reason" text,
  "notes" text,
  "created_by" integer NOT NULL REFERENCES "system_users"("id"),
  "started_by" integer REFERENCES "system_users"("id"),
  "finished_by" integer REFERENCES "system_users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "production_job_cards_status_ck" CHECK ("status" IN ('assigned','running','done','cancelled')),
  CONSTRAINT "production_job_cards_planned_ck" CHECK ("planned_qty" > 0),
  CONSTRAINT "production_job_cards_qty_ck" CHECK ("good_qty" >= 0 AND "scrap_qty" >= 0 AND "rework_qty" >= 0),
  CONSTRAINT "production_job_cards_running_ck" CHECK ("status" <> 'running' OR ("started_at" IS NOT NULL AND "tools_checked")),
  CONSTRAINT "production_job_cards_done_ck" CHECK ("status" <> 'done' OR ("started_at" IS NOT NULL AND "ended_at" IS NOT NULL AND "confirmation_id" IS NOT NULL AND "ended_at" >= "started_at")),
  CONSTRAINT "production_job_cards_cancel_ck" CHECK ("status" <> 'cancelled' OR length(btrim(coalesce("cancel_reason", ''))) >= 3),
  CONSTRAINT "production_job_cards_scrap_reason_ck" CHECK ("scrap_qty" = 0 OR "scrap_reason_code" IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS "production_job_cards_one_running_machine" ON "production_job_cards" ("machine_id") WHERE "status" = 'running';
CREATE UNIQUE INDEX IF NOT EXISTS "production_job_cards_one_running_worker" ON "production_job_cards" ("worker_id") WHERE "status" = 'running';
CREATE INDEX IF NOT EXISTS "production_job_cards_order_idx" ON "production_job_cards" ("workflow_order_id", "status");
CREATE INDEX IF NOT EXISTS "production_job_cards_batch_idx" ON "production_job_cards" ("batch_id");
CREATE INDEX IF NOT EXISTS "production_job_cards_worker_idx" ON "production_job_cards" ("worker_id", "status");
