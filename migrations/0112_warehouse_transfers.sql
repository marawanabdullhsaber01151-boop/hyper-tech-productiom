-- 0112 (المخازن - المرحلة ج): التحويلات بين المخازن بتأكيد الطرفين.
--   المرسل «يسلّم»: الرصيد بيخرج من مخزنه فورًا (حركة خروج) والتحويل بيبقى «مُرسَل» (الكمية في الطريق).
--   المستلم «يستلم» بالكمية الفعلية: الواصل بيدخل مخزنه، وأي نقص بيرجع للمخزن المرسل (من غير ما حاجة تضيع) بسبب إجباري.
--   أو يرفض/المرسل يلغي: كل الكمية بترجع للمرسل.
--   حالات: sent → received | rejected | cancelled. التحويل المقفول مابيرجعش مُرسَل.
-- القاعدة نفسها بتمنع: التحويل لنفس المخزن، كمية صفر، استلام أكتر من المرسل، تكرار الصنف في نفس التحويل.
-- مابيلمسش أي بيانات موجودة. متوافق مع الكود القديم (جداول جديدة بس).
-- Rollback: DROP TABLE IF EXISTS warehouse_transfer_lines; DROP TABLE IF EXISTS warehouse_transfers; DROP FUNCTION IF EXISTS wt_guard();

CREATE TABLE IF NOT EXISTS "warehouse_transfers" (
  "id" serial PRIMARY KEY,
  "number" text,
  "from_warehouse_id" integer NOT NULL REFERENCES "warehouses"("id"),
  "to_warehouse_id" integer NOT NULL REFERENCES "warehouses"("id"),
  "status" text NOT NULL DEFAULT 'sent',
  "notes" text,
  "close_note" text,
  "has_diff" boolean NOT NULL DEFAULT false,
  "created_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "closed_by" integer REFERENCES "system_users"("id") ON DELETE SET NULL,
  "closed_at" timestamptz,
  CONSTRAINT "warehouse_transfers_status_chk" CHECK ("status" IN ('sent', 'received', 'rejected', 'cancelled')),
  CONSTRAINT "warehouse_transfers_distinct_chk" CHECK ("from_warehouse_id" <> "to_warehouse_id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "warehouse_transfers_number_unique" ON "warehouse_transfers" ("number") WHERE "number" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "warehouse_transfers_status_idx" ON "warehouse_transfers" ("status", "created_at");
CREATE INDEX IF NOT EXISTS "warehouse_transfers_from_idx" ON "warehouse_transfers" ("from_warehouse_id");
CREATE INDEX IF NOT EXISTS "warehouse_transfers_to_idx" ON "warehouse_transfers" ("to_warehouse_id");

CREATE TABLE IF NOT EXISTS "warehouse_transfer_lines" (
  "id" serial PRIMARY KEY,
  "transfer_id" integer NOT NULL REFERENCES "warehouse_transfers"("id") ON DELETE CASCADE,
  "item_id" integer NOT NULL REFERENCES "inventory_items"("id"),
  "qty_sent" numeric(14, 3) NOT NULL,
  "qty_received" numeric(14, 3),
  "diff_reason" text,
  CONSTRAINT "warehouse_transfer_lines_sent_chk" CHECK ("qty_sent" > 0),
  CONSTRAINT "warehouse_transfer_lines_recv_chk" CHECK ("qty_received" IS NULL OR ("qty_received" >= 0 AND "qty_received" <= "qty_sent")),
  CONSTRAINT "warehouse_transfer_lines_item_unique" UNIQUE ("transfer_id", "item_id")
);

CREATE INDEX IF NOT EXISTS "warehouse_transfer_lines_item_idx" ON "warehouse_transfer_lines" ("item_id");

-- التحويل المقفول (استُلم/اتفض/اتلغى) مابيتغيّرش حالته ولا مخزنه تاني.
CREATE OR REPLACE FUNCTION wt_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'sent' AND (NEW.status IS DISTINCT FROM OLD.status
     OR NEW.from_warehouse_id IS DISTINCT FROM OLD.from_warehouse_id
     OR NEW.to_warehouse_id IS DISTINCT FROM OLD.to_warehouse_id) THEN
    RAISE EXCEPTION 'WT_CLOSED: التحويل اتقفل ومينفعش يتعدّل';
  END IF;
  IF NEW.from_warehouse_id IS DISTINCT FROM OLD.from_warehouse_id
     OR NEW.to_warehouse_id IS DISTINCT FROM OLD.to_warehouse_id THEN
    RAISE EXCEPTION 'WT_CLOSED: مخازن التحويل مينفعش تتغيّر';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS wt_guard_trg ON warehouse_transfers;
CREATE TRIGGER wt_guard_trg BEFORE UPDATE ON warehouse_transfers FOR EACH ROW EXECUTE FUNCTION wt_guard();
