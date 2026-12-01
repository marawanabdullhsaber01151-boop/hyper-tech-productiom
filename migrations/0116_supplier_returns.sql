-- 0116 — مرتجعات الموردين وإشعار المدين — الخطوة 57ج
--
-- بعد ما الخامة تتقبل وتدخل المخزن، لو طلعت عيب أو زيادة بنرجّعها للمورد: طلب ← اعتماد (مدير المشتريات أو الإدارة العليا)
-- ← صرف من المخزن (خروج مخزون + إشعار مدين + قيد عكسي). الكميات المرجّعة بترجع متبقية على أمر الشراء للتعويض.
--   supplier_returns        رأس المرتجع (RTV-)، مربوط بإيصال استلام محدد وأمر شراء
--   supplier_return_lines   البنود (بند الإيصال، الكمية، سعر الأمر، القيمة)
--   supplier_debit_notes    إشعار المدين (DN-): ثابت (inv_immutable) ومرقّم بلا فجوات
-- مسار الحالات بيتفرض بتريجر: requested ← approved ← dispatched، أو rejected/cancelled. المقفول مابيتعدّلش وماينحذفش.
--
-- Rollback (بس لو مفيش إشعارات مدين صادرة):
--   DROP TABLE IF EXISTS supplier_debit_notes; DROP TABLE IF EXISTS supplier_return_lines; DROP TABLE IF EXISTS supplier_returns;
--   DROP FUNCTION IF EXISTS rtv_guard(); DROP FUNCTION IF EXISTS rtv_lines_guard();
--   DELETE FROM phase0_number_sequences WHERE sequence_key IN ('supplier_return','debit_note');

INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding")
VALUES ('supplier_return', 'RTV-', 1, 6), ('debit_note', 'DN-', 1, 6)
ON CONFLICT ("sequence_key") DO NOTHING;

CREATE TABLE IF NOT EXISTS "supplier_returns" (
  "id" serial PRIMARY KEY NOT NULL,
  "return_number" text NOT NULL UNIQUE,
  "po_id" integer NOT NULL REFERENCES "purchase_orders"("id"),
  "receipt_id" integer NOT NULL REFERENCES "purchase_receipts"("id"),
  "warehouse_id" integer NOT NULL REFERENCES "warehouses"("id"),
  "status" text NOT NULL DEFAULT 'requested'
    CHECK ("status" IN ('requested','approved','dispatched','rejected','cancelled')),
  "reason" text NOT NULL CHECK (char_length(btrim("reason")) >= 3),
  "debit_total" numeric(14,2) NOT NULL DEFAULT 0 CHECK ("debit_total" >= 0),
  "debit_note_id" integer,
  "decision_note" text,
  "requested_by" integer NOT NULL,
  "requested_by_name" text,
  "requested_at" timestamptz NOT NULL DEFAULT now(),
  "decided_by" integer,
  "decided_at" timestamptz,
  "dispatched_by" integer,
  "dispatched_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "supplier_returns_status_idx" ON "supplier_returns" ("status", "requested_at" DESC);
CREATE INDEX IF NOT EXISTS "supplier_returns_po_idx" ON "supplier_returns" ("po_id");
CREATE INDEX IF NOT EXISTS "supplier_returns_receipt_idx" ON "supplier_returns" ("receipt_id");

CREATE TABLE IF NOT EXISTS "supplier_return_lines" (
  "id" serial PRIMARY KEY NOT NULL,
  "return_id" integer NOT NULL REFERENCES "supplier_returns"("id") ON DELETE RESTRICT,
  "receipt_line_id" integer NOT NULL REFERENCES "purchase_receipt_lines"("id"),
  "po_item_id" integer NOT NULL REFERENCES "purchase_order_items"("id"),
  "inventory_item_id" integer NOT NULL,
  "description" text NOT NULL,
  "qty" numeric(14,3) NOT NULL CHECK ("qty" > 0),
  "unit_price" numeric(12,2) NOT NULL CHECK ("unit_price" >= 0),
  "amount" numeric(14,2) NOT NULL DEFAULT 0 CHECK ("amount" >= 0),
  UNIQUE ("return_id", "receipt_line_id")
);
CREATE INDEX IF NOT EXISTS "supplier_return_lines_receipt_line_idx" ON "supplier_return_lines" ("receipt_line_id");

CREATE TABLE IF NOT EXISTS "supplier_debit_notes" (
  "id" serial PRIMARY KEY NOT NULL,
  "debit_note_number" text NOT NULL UNIQUE,
  "return_id" integer NOT NULL UNIQUE REFERENCES "supplier_returns"("id"),
  "po_id" integer NOT NULL,
  "supplier_id" integer NOT NULL,
  "issue_date" date NOT NULL,
  "total" numeric(14,2) NOT NULL CHECK ("total" > 0),
  "lines" jsonb NOT NULL,
  "issued_by" integer NOT NULL,
  "issued_by_name" text,
  "issued_at" timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS supplier_debit_notes_guard ON "supplier_debit_notes";
CREATE TRIGGER supplier_debit_notes_guard BEFORE UPDATE OR DELETE ON "supplier_debit_notes" FOR EACH ROW EXECUTE FUNCTION inv_immutable();

CREATE OR REPLACE FUNCTION rtv_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'RTV_NO_DELETE'; END IF;
  IF OLD.status IN ('dispatched','rejected','cancelled') THEN RAISE EXCEPTION 'RTV_CLOSED'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved','rejected','cancelled'))
    OR (OLD.status = 'approved'  AND NEW.status IN ('dispatched','cancelled'))
  ) THEN RAISE EXCEPTION 'RTV_FLOW'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS supplier_returns_guard ON "supplier_returns";
CREATE TRIGGER supplier_returns_guard BEFORE UPDATE OR DELETE ON "supplier_returns" FOR EACH ROW EXECUTE FUNCTION rtv_guard();

CREATE OR REPLACE FUNCTION rtv_lines_guard() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM supplier_returns WHERE id = COALESCE(NEW.return_id, OLD.return_id);
  IF st IS DISTINCT FROM 'requested' THEN RAISE EXCEPTION 'RTV_CLOSED'; END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS supplier_return_lines_guard ON "supplier_return_lines";
CREATE TRIGGER supplier_return_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "supplier_return_lines" FOR EACH ROW EXECUTE FUNCTION rtv_lines_guard();
