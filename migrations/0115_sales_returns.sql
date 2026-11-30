-- 0115 — مرتجعات العملاء وإشعار الدائن (الخطوة 57أ)
--
-- التدفق: طلب مرتجع (requested) ← استلام فعلي وحجر (received) ← فحص سليم/تالف (inspected) ← اعتماد الإدارة العليا (approved) أو رفض (rejected)، أو إلغاء قبل الاستلام (cancelled).
-- الحجر = البضاعة المرتجعة برّه رصيد المخزن لحد القرار؛ عند الاعتماد السليم بيدخل المخزن والتالف مابيدخلش.
-- إشعار الدائن (sales_credit_notes): مختوم بـHMAC زي الفاتورة، ثابت (مفيش تعديل ولا حذف)، ترقيم CN- بلا فجوات.
-- القاعدة نفسها بتمنع: كمية معدودة بالسالب، سليم+تالف مايساويش المستلم، قفز في الحالات، وتعديل مرتجع مقفول.
-- متوافقة مع الكود القديم: جداول جديدة بس + ترقيمين، ومفيش حاجة قديمة بتعتمد عليهم.
--
-- Rollback:
--   DROP TABLE IF EXISTS sales_credit_notes; DROP TABLE IF EXISTS sales_return_lines; DROP TABLE IF EXISTS sales_returns;
--   DROP FUNCTION IF EXISTS sr_guard(); DROP FUNCTION IF EXISTS sr_lines_guard(); DELETE FROM phase0_number_sequences WHERE sequence_key IN ('sales_return','credit_note');

CREATE TABLE IF NOT EXISTS "sales_returns" (
  "id" serial PRIMARY KEY,
  "number" text NOT NULL UNIQUE,
  "order_id" integer NOT NULL REFERENCES "sales_orders"("id"),
  "invoice_id" integer NOT NULL REFERENCES "sales_invoices"("id"),
  "contact_id" integer REFERENCES "contacts"("id"),
  "status" text NOT NULL DEFAULT 'requested' CHECK ("status" IN ('requested','received','inspected','approved','rejected','cancelled')),
  "reason" text NOT NULL CHECK (char_length(btrim("reason")) >= 3),
  "warehouse_id" integer REFERENCES "warehouses"("id"),
  "credit_total" numeric(14,2) CHECK ("credit_total" IS NULL OR "credit_total" >= 0),
  "decision_note" text,
  "credit_note_id" integer,
  "requested_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "requested_at" timestamptz NOT NULL DEFAULT now(),
  "received_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "received_at" timestamptz,
  "inspected_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "inspected_at" timestamptz,
  "decided_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "decided_at" timestamptz
);
CREATE INDEX IF NOT EXISTS "sales_returns_order_idx" ON "sales_returns" ("order_id");
CREATE INDEX IF NOT EXISTS "sales_returns_status_idx" ON "sales_returns" ("status", "requested_at");

CREATE TABLE IF NOT EXISTS "sales_return_lines" (
  "id" serial PRIMARY KEY,
  "return_id" integer NOT NULL REFERENCES "sales_returns"("id") ON DELETE CASCADE,
  "order_item_id" integer NOT NULL REFERENCES "sales_order_items"("id"),
  "item_id" integer NOT NULL REFERENCES "inventory_items"("id"),
  "description" text NOT NULL,
  "qty_requested" numeric(12,3) NOT NULL CHECK ("qty_requested" > 0),
  "qty_received" numeric(12,3) CHECK ("qty_received" IS NULL OR "qty_received" >= 0),
  "qty_good" numeric(12,3) CHECK ("qty_good" IS NULL OR "qty_good" >= 0),
  "qty_scrap" numeric(12,3) CHECK ("qty_scrap" IS NULL OR "qty_scrap" >= 0),
  "unit_price" numeric(12,2) NOT NULL CHECK ("unit_price" >= 0),
  "unit_cost" numeric(14,4),
  "credit_amount" numeric(14,2) CHECK ("credit_amount" IS NULL OR "credit_amount" >= 0),
  "note" text,
  CONSTRAINT "sales_return_lines_item_unique" UNIQUE ("return_id", "order_item_id"),
  CONSTRAINT "sales_return_lines_split_chk" CHECK ("qty_good" IS NULL OR "qty_scrap" IS NULL OR "qty_received" IS NULL OR "qty_good" + "qty_scrap" = "qty_received")
);

CREATE TABLE IF NOT EXISTS "sales_credit_notes" (
  "id" serial PRIMARY KEY,
  "credit_note_number" text NOT NULL UNIQUE,
  "return_id" integer NOT NULL UNIQUE REFERENCES "sales_returns"("id"),
  "order_id" integer NOT NULL REFERENCES "sales_orders"("id"),
  "invoice_id" integer NOT NULL REFERENCES "sales_invoices"("id"),
  "invoice_number" text NOT NULL,
  "order_number" text NOT NULL,
  "contact_id" integer REFERENCES "contacts"("id"),
  "customer_name" text NOT NULL,
  "issue_date" date NOT NULL,
  "subtotal" numeric(14,2) NOT NULL CHECK ("subtotal" >= 0),
  "tax_rate" numeric(5,2) NOT NULL DEFAULT 0 CHECK ("tax_rate" >= 0 AND "tax_rate" <= 100),
  "tax_amount" numeric(14,2) NOT NULL DEFAULT 0 CHECK ("tax_amount" >= 0),
  "total" numeric(14,2) NOT NULL CHECK ("total" > 0),
  "lines" jsonb NOT NULL,
  "seal" text NOT NULL CHECK ("seal" ~ '^[0-9a-f]{64}$'),
  "seal_key_id" text NOT NULL,
  "seal_version" integer NOT NULL DEFAULT 1,
  "issued_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "issued_by_name" text NOT NULL,
  "issued_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "sales_credit_notes_order_idx" ON "sales_credit_notes" ("order_id");
CREATE INDEX IF NOT EXISTS "sales_credit_notes_contact_idx" ON "sales_credit_notes" ("contact_id", "issue_date");

-- إشعار الدائن ثابت زي الفاتورة (نفس دالة المنع).
DROP TRIGGER IF EXISTS sales_credit_notes_guard ON "sales_credit_notes";
CREATE TRIGGER sales_credit_notes_guard BEFORE UPDATE OR DELETE ON "sales_credit_notes" FOR EACH ROW EXECUTE FUNCTION inv_immutable();

-- مسار الحالات + قفل المرتجع المقفول.
CREATE OR REPLACE FUNCTION sr_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SR_NO_DELETE'; END IF;
  IF OLD.status IN ('approved','rejected','cancelled') THEN RAISE EXCEPTION 'SR_CLOSED'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('received','cancelled'))
    OR (OLD.status = 'received'  AND NEW.status IN ('inspected','cancelled'))
    OR (OLD.status = 'inspected' AND NEW.status IN ('approved','rejected'))
  ) THEN RAISE EXCEPTION 'SR_FLOW'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS sales_returns_guard ON "sales_returns";
CREATE TRIGGER sales_returns_guard BEFORE UPDATE OR DELETE ON "sales_returns" FOR EACH ROW EXECUTE FUNCTION sr_guard();

-- سطور المرتجع المقفول ثابتة.
CREATE OR REPLACE FUNCTION sr_lines_guard() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM sales_returns WHERE id = COALESCE(OLD.return_id, NEW.return_id);
  IF st IN ('approved','rejected','cancelled') THEN RAISE EXCEPTION 'SR_CLOSED'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS sales_return_lines_guard ON "sales_return_lines";
CREATE TRIGGER sales_return_lines_guard BEFORE UPDATE OR DELETE ON "sales_return_lines" FOR EACH ROW EXECUTE FUNCTION sr_lines_guard();

INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding") VALUES ('sales_return', 'RET-', 1, 6) ON CONFLICT ("sequence_key") DO NOTHING;
INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding") VALUES ('credit_note', 'CN-', 1, 6) ON CONFLICT ("sequence_key") DO NOTHING;
