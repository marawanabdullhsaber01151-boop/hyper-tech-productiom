-- T5-B (ADR 0091): علامة «يظهر في البوابة» على الوصفة + الأطوال المتاحة للعميل + طول السطر في السلة.
-- Rollback: DROP TABLE bom_recipe_lengths; ALTER TABLE bom_recipes DROP COLUMN portal_visible; ALTER TABLE portal_cart_items DROP COLUMN length_m; (وإعادة الفهرس القديم)
ALTER TABLE "bom_recipes" ADD COLUMN IF NOT EXISTS "portal_visible" boolean NOT NULL DEFAULT true;

-- وصفات المنتج الوسيط داخلية: مقفولة من الأول (القاعدة في recipeVisibility بتمنعها برضه).
UPDATE "bom_recipes" r SET "portal_visible" = false
WHERE EXISTS (SELECT 1 FROM "foundation_items" fi WHERE fi."id" = r."foundation_item_id" AND fi."item_type" = 'wip');

CREATE TABLE IF NOT EXISTS "bom_recipe_lengths" (
  "id" serial PRIMARY KEY,
  "bom_recipe_id" integer NOT NULL REFERENCES "bom_recipes"("id") ON DELETE CASCADE,
  "length_m" numeric(8,3) NOT NULL,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "bom_recipe_lengths_positive_check" CHECK ("length_m" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "bom_recipe_lengths_recipe_length_unique" ON "bom_recipe_lengths" ("bom_recipe_id", "length_m");

ALTER TABLE "portal_cart_items" ADD COLUMN IF NOT EXISTS "length_m" numeric(8,3);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'portal_cart_items_length_positive_check') THEN
    ALTER TABLE "portal_cart_items" ADD CONSTRAINT "portal_cart_items_length_positive_check" CHECK ("length_m" IS NULL OR "length_m" > 0);
  END IF;
END $$;

-- نفس الموديل بطولين مختلفين = سطرين في السلة.
DROP INDEX IF EXISTS "portal_cart_items_member_recipe_unique";
CREATE UNIQUE INDEX IF NOT EXISTS "portal_cart_items_member_recipe_length_unique"
  ON "portal_cart_items" ("portal_customer_id", (COALESCE("member_id", 0)), "bom_recipe_id", (COALESCE("length_m", 0)));
