-- 0119 — تقييم الطلب بعد التسليم والشكاوى — الخطوة 58
--
-- العميل (من البوابة) بيقيّم الإرسالية (batch) بعد ما كل أصنافها تتسلّم: نجوم 1–5 وأسباب وتعليق اختياري.
-- تقييم منخفض (≤ حد الإعدادات feedback.low_stars) بيفتح مهمة اتصال (human_tasks) لمدير المبيعات بموعد من الإعدادات (feedback.reply_hours)
-- في نفس المعاملة. حالة الشكوى مش بتتخزّن هنا: بتتحسب من حالة المهمة المربوطة (task_id)، فمفيش حالتين تتعارضوا.
--   - تقييم واحد لكل إرسالية (UNIQUE على batch_ref)، ومحتواه ثابت: UPDATE على النجوم أو الأسباب أو التعليق أو الإرسالية أو الشركة بيترفض.
--
-- Rollback:
--   DROP TABLE IF EXISTS order_feedback; DROP FUNCTION IF EXISTS order_feedback_guard();

CREATE TABLE IF NOT EXISTS "order_feedback" (
  "id" serial PRIMARY KEY NOT NULL,
  "batch_ref" text NOT NULL UNIQUE,
  "company_id" integer NOT NULL REFERENCES "portal_customers"("id") ON DELETE CASCADE,
  "member_id" integer REFERENCES "portal_members"("id") ON DELETE SET NULL,
  "rated_by_name" text NOT NULL,
  "stars" smallint NOT NULL,
  "reasons" text[] NOT NULL DEFAULT '{}',
  "comment" text,
  "is_low" boolean NOT NULL,
  "task_id" integer REFERENCES "human_tasks"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "order_feedback_stars_check" CHECK ("stars" BETWEEN 1 AND 5),
  CONSTRAINT "order_feedback_comment_len" CHECK ("comment" IS NULL OR char_length("comment") <= 1000)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_feedback_company_idx" ON "order_feedback" ("company_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_feedback_task_idx" ON "order_feedback" ("task_id") WHERE "task_id" IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION order_feedback_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.batch_ref IS DISTINCT FROM OLD.batch_ref OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.stars IS DISTINCT FROM OLD.stars OR NEW.reasons IS DISTINCT FROM OLD.reasons
     OR NEW.comment IS DISTINCT FROM OLD.comment OR NEW.is_low IS DISTINCT FROM OLD.is_low THEN
    RAISE EXCEPTION 'تقييم الطلب ثابت ومابيتعدّلش';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS order_feedback_guard ON "order_feedback";
--> statement-breakpoint
CREATE TRIGGER order_feedback_guard BEFORE UPDATE ON "order_feedback" FOR EACH ROW EXECUTE FUNCTION order_feedback_guard();
