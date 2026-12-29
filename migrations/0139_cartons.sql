-- T5-A (ADR 0090): كيان الكرتونة وQR (تعبئة بالاستيكر، استلام المخزن بالمسح).
-- Rollback: DROP TABLE production_cartons; DELETE FROM phase0_number_sequences WHERE sequence_key='carton';
INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding")
VALUES ('carton', 'CT-', 1, 6)
ON CONFLICT ("sequence_key") DO NOTHING;

CREATE TABLE IF NOT EXISTS "production_cartons" (
  "id" serial PRIMARY KEY,
  "carton_code" text NOT NULL UNIQUE,
  "workflow_order_id" integer NOT NULL REFERENCES "production_workflow_orders"("id"),
  "batch_id" integer REFERENCES "production_batches"("id"),
  "qty" numeric(12,3) NOT NULL,
  "length_m" numeric(8,3),
  "status" text NOT NULL DEFAULT 'packed',
  "print_count" integer NOT NULL DEFAULT 1,
  "packed_by" integer NOT NULL REFERENCES "system_users"("id"),
  "packed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "warehouse_id" integer REFERENCES "warehouses"("id"),
  "received_by" integer REFERENCES "system_users"("id"),
  "received_at" timestamp with time zone,
  "voided_by" integer REFERENCES "system_users"("id"),
  "voided_at" timestamp with time zone,
  "void_reason" text,
  CONSTRAINT "production_cartons_status_check" CHECK ("status" IN ('packed', 'received', 'voided')),
  CONSTRAINT "production_cartons_qty_check" CHECK ("qty" > 0 AND "print_count" >= 1),
  CONSTRAINT "production_cartons_received_check" CHECK (("status" = 'received') = ("received_at" IS NOT NULL AND "received_by" IS NOT NULL AND "warehouse_id" IS NOT NULL)),
  CONSTRAINT "production_cartons_void_check" CHECK (("status" = 'voided') = ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND "void_reason" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "production_cartons_order_idx" ON "production_cartons" ("workflow_order_id", "status");
CREATE INDEX IF NOT EXISTS "production_cartons_waiting_idx" ON "production_cartons" ("packed_at") WHERE "status" = 'packed';
CREATE INDEX IF NOT EXISTS "production_cartons_wh_idx" ON "production_cartons" ("warehouse_id") WHERE "warehouse_id" IS NOT NULL;
