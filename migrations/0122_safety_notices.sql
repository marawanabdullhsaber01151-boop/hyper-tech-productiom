-- 0122 — إشعارات السلامة وتتبّع الدفعة للعملاء — الخطوة 59 (59أ: السيرفر)
--
-- موظف الجودة/الإنتاج بيختار رقم تشغيلة (lot) من التتبّع، السيستم يطلّع العملاء اللي استلموا منها، وبيبعت لهم إشعار مضمون:
--   - إشعار داخل البوابة + إيميل/تيليجرام (صندوق الصادر) + مهمة متابعة لمدير المبيعات بموعد الإقرار، كله في معاملة واحدة.
--   - العميل بيقرّ بالاستلام من البوابة (acknowledged) فتتقفل المهمة. اللي ما أقرّش في المهلة بتتصعّد مهمته.
--   - أوامر التشغيلة اللي ملهاش عميل على البوابة (بيع مباشر) بتتسجّل في manual_orders للاتصال اليدوي.
-- محتوى الإشعار (التشغيلة، النوع، العنوان، النص، الإجراء المطلوب، المهلة) ثابت بعد الإرسال بتريجر.
--
-- Rollback:
--   DROP TABLE IF EXISTS safety_notice_recipients; DROP TABLE IF EXISTS safety_notices;
--   DROP FUNCTION IF EXISTS safety_notices_guard();

CREATE TABLE IF NOT EXISTS "safety_notices" (
  "id" serial PRIMARY KEY NOT NULL,
  "lot_number" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "action_required" text,
  "ack_hours" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "manual_orders" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_by" integer NOT NULL REFERENCES "system_users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "sent_by" integer REFERENCES "system_users"("id"),
  "sent_at" timestamptz,
  "closed_by" integer REFERENCES "system_users"("id"),
  "closed_at" timestamptz,
  "close_note" text,
  CONSTRAINT "safety_notices_kind_check" CHECK ("kind" IN ('recall', 'safety', 'info')),
  CONSTRAINT "safety_notices_status_check" CHECK ("status" IN ('draft', 'sent', 'closed')),
  CONSTRAINT "safety_notices_ack_hours_check" CHECK ("ack_hours" BETWEEN 1 AND 168),
  CONSTRAINT "safety_notices_text_len" CHECK (char_length("title") BETWEEN 3 AND 150 AND char_length("body") BETWEEN 3 AND 2000 AND ("action_required" IS NULL OR char_length("action_required") <= 500))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "safety_notices_lot_idx" ON "safety_notices" (upper(btrim("lot_number")));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "safety_notices_status_idx" ON "safety_notices" ("status", "id" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "safety_notice_recipients" (
  "id" serial PRIMARY KEY NOT NULL,
  "notice_id" integer NOT NULL REFERENCES "safety_notices"("id") ON DELETE CASCADE,
  "company_id" integer NOT NULL REFERENCES "portal_customers"("id") ON DELETE CASCADE,
  "order_numbers" text[] NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'pending',
  "notified_at" timestamptz NOT NULL DEFAULT now(),
  "ack_due_at" timestamptz NOT NULL,
  "acked_at" timestamptz,
  "acked_by_member_id" integer REFERENCES "portal_members"("id") ON DELETE SET NULL,
  "acked_by_name" text,
  "task_id" integer REFERENCES "human_tasks"("id") ON DELETE SET NULL,
  CONSTRAINT "safety_notice_recipients_uniq" UNIQUE ("notice_id", "company_id"),
  CONSTRAINT "safety_notice_recipients_status_check" CHECK ("status" IN ('pending', 'acknowledged')),
  CONSTRAINT "safety_notice_recipients_ack_shape" CHECK (("status" = 'acknowledged') = ("acked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "safety_notice_recipients_company_idx" ON "safety_notice_recipients" ("company_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "safety_notice_recipients_due_idx" ON "safety_notice_recipients" ("ack_due_at") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION safety_notices_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'إشعار السلامة المُرسل مابيتمسحش'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.lot_number IS DISTINCT FROM OLD.lot_number OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.action_required IS DISTINCT FROM OLD.action_required OR NEW.ack_hours IS DISTINCT FROM OLD.ack_hours
     OR NEW.created_by IS DISTINCT FROM OLD.created_by) THEN
    RAISE EXCEPTION 'محتوى إشعار السلامة ثابت بعد الإرسال';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status = 'sent') OR (OLD.status = 'sent' AND NEW.status = 'closed')) THEN
    RAISE EXCEPTION 'انتقال حالة غير مسموح: % ← %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS safety_notices_guard ON "safety_notices";
--> statement-breakpoint
CREATE TRIGGER safety_notices_guard BEFORE UPDATE OR DELETE ON "safety_notices" FOR EACH ROW EXECUTE FUNCTION safety_notices_guard();
