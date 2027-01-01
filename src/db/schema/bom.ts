/** @format */

import {
  pgTable,
  serial,
  text,
  numeric,
  integer,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { inventoryItemsTable } from "./inventory";
import { foundationItemsTable } from "./foundation";

export const bomRecipesTable = pgTable(
  "bom_recipes",
  {
  id: serial("id").primaryKey(),
  productCode: text("product_code"),
  productName: text("product_name").notNull(),
  description: text("description"),
  // Phase 1 (Governance & Portal project) — link to the Foundation /
  // master-data item this recipe produces (itemType "finished_good").
  // Nullable so legacy recipes created before this phase keep working with
  // their own denormalized productCode/productName. When set, productCode/
  // productName are kept in sync from the Foundation item by the API layer
  // (see src/routes/bom.ts) rather than being independently editable.
  foundationItemId: integer("foundation_item_id").references(
    () => foundationItemsTable.id,
    { onDelete: "set null" },
  ),
  outputQty: numeric("output_qty", { precision: 12, scale: 3 })
    .notNull()
    .default("1"),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 })
    .notNull()
    .default("0"),
  // Phase 3: reference-only price shown to the customer on the portal at
  // order time (an estimate — real pricing is still confirmed by portal
  // sales when the batch is reviewed, unchanged from before). Never wired
  // to any payment/invoice/balance logic.
  referencePrice: numeric("reference_price", { precision: 12, scale: 2 }),
  // Phase 3: whole days of expected production time for one full batch of
  // outputQty, used by the due-date suggestion formula in
  // src/lib/dueDateSuggestion.ts. Nullable — recipes created before this
  // phase (or never given an estimate) simply fall back to a system
  // default in that formula rather than failing.
  expectedProductionDays: integer("expected_production_days"),
  isActive: boolean("is_active").notNull().default(true),
  // ADR 0091: يظهر في كتالوج البوابة (مستقلة عن isActive)؛ الوسيط مقفول دايمًا بقاعدة recipeVisibility
  portalVisible: boolean("portal_visible").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  },
  (table) => ({
    foundationItemIdx: index("bom_recipes_foundation_item_idx").on(
      table.foundationItemId,
    ),
  }),
);

export const bomRecipeItemsTable = pgTable("bom_recipe_items", {
  id: serial("id").primaryKey(),
  recipeId: integer("recipe_id")
    .notNull()
    .references(() => bomRecipesTable.id, { onDelete: "cascade" }),
  inventoryItemId: integer("inventory_item_id").references(
    () => inventoryItemsTable.id,
  ),
  materialName: text("material_name").notNull(),
  qty: numeric("qty", { precision: 12, scale: 3 }).notNull(),
  unit: text("unit").notNull().default("pcs"),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 })
    .notNull()
    .default("0"),
  // Phase 3 (Governance & Portal project): "أهم مكونات هذا المنتج" —
  // components the admin deliberately chooses to surface to the wholesale
  // customer on the portal product page, each with an optional image.
  // Only name + image are ever exposed to the portal; qty/unit/unitCost
  // are internal costing data and must never leak to a customer response.
  isFeatured: boolean("is_featured").notNull().default(false),
  featuredImageData: text("featured_image_data"),
  // ADR 0067: نسبة الهالك (0..90) وكمية إضافية لكل متر طول. الشجرة والتكلفة بيستخدموهم؛ أوامر الإنتاج لسه بـqty بس.
  scrapPct: numeric("scrap_pct", { precision: 5, scale: 2 }).notNull().default("0"),
  // ADR 0070: هالك ثابت لكل تشغيلة (بوحدة المكوّن)، بيتضاف مرة واحدة فوق الهالك المتغيّر
  scrapFixedQty: numeric("scrap_fixed_qty", { precision: 12, scale: 3 }).notNull().default("0"),
  qtyPerMeter: numeric("qty_per_meter", { precision: 12, scale: 3 }),
});

/** كمية موجبة بحد أقصى 3 خانات عشرية (زي عمود numeric(12,3)). نص عشان نتفادى أخطاء الفاصلة العائمة. */
export const bomQtyString = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, "الكمية لازم تكون رقم موجب بحد أقصى 3 أرقام بعد الفاصلة")
  .refine((v) => Number(v) > 0, "الكمية لازم تكون أكبر من صفر");

/** نسبة هالك 0..90 بخانتين عشريتين. */
export const bomScrapString = z
  .string()
  .trim()
  .regex(/^\d{1,2}(\.\d{1,2})?$/, "نسبة الهالك رقم من 0 لـ90")
  .refine((v) => Number(v) <= 90, "نسبة الهالك أقصاها 90");

/** كمية لكل متر غير سالبة بحد أقصى 3 خانات عشرية. */
export const bomPerMeterString = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, "الكمية لكل متر رقم موجب بحد أقصى 3 أرقام بعد الفاصلة");

/** هالك ثابت لكل تشغيلة: كمية غير سالبة بحد أقصى 3 خانات عشرية. */
export const bomFixedScrapString = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, "الهالك الثابت رقم موجب بحد أقصى 3 أرقام بعد الفاصلة");

/** مبلغ غير سالب بحد أقصى خانتين عشريتين (زي numeric(12,2)). */
export const bomMoneyString = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "المبلغ لازم يكون رقم غير سالب بحد أقصى خانتين بعد الفاصلة");

export const insertBomRecipeSchema = z.object({
  productCode: z.string().optional().nullable(),
  productName: z.string().min(1, "اسم المنتج مطلوب"),
  // Phase 1 (Governance & Portal project): the Foundation finished-good item
  // this recipe produces. Required for newly-created recipes (enforced in
  // src/routes/bom.ts, not here, so legacy PATCH calls without it still
  // work); nullable at the schema level for backward compatibility.
  foundationItemId: z.number().int().positive().optional().nullable(),
  description: z.string().optional().nullable(),
  outputQty: bomQtyString.optional().default("1"),
  unitCost: bomMoneyString.optional().default("0"),
  referencePrice: bomMoneyString.optional().nullable(),
  expectedProductionDays: z.number().int().positive().optional().nullable(),
  isActive: z.boolean().optional().default(true),
  // ADR 0091: علامة «يظهر في البوابة» (مستقلة عن التفعيل)
  portalVisible: z.boolean().optional(),
});

export const insertBomRecipeItemSchema = z.object({
  recipeId: z.number(),
  inventoryItemId: z.number().optional().nullable(),
  materialName: z.string().min(1, "اسم المادة مطلوب"),
  qty: bomQtyString,
  unit: z.string().trim().min(1, "الوحدة مطلوبة").default("pcs"),
  unitCost: bomMoneyString.optional().default("0"),
  scrapPct: bomScrapString.optional(),
  scrapFixedQty: bomFixedScrapString.optional(),
  qtyPerMeter: bomPerMeterString.optional().nullable(),
  // Phase 3: featured-on-portal flag + its optional image (base64 data URL,
  // same storage approach and 2MB cap as product images — see
  // src/db/schema/product-images.ts for why base64-in-Postgres).
  isFeatured: z.boolean().optional().default(false),
  featuredImageData: z
    .string()
    .regex(
      /^data:image\/(png|jpe?g|webp);base64,/,
      "لازم تكون صورة بصيغة png أو jpg أو webp",
    )
    .optional()
    .nullable(),
});

export type InsertBomRecipe = z.infer<typeof insertBomRecipeSchema>;
export type BomRecipe = typeof bomRecipesTable.$inferSelect;
export type InsertBomRecipeItem = z.infer<typeof insertBomRecipeItemSchema>;
export type BomRecipeItem = typeof bomRecipeItemsTable.$inferSelect;

/** ADR 0091: الأطوال اللي العميل يقدر يختارها لكل موديل (بالمتر). */
export const bomRecipeLengthsTable = pgTable(
  "bom_recipe_lengths",
  {
    id: serial("id").primaryKey(),
    bomRecipeId: integer("bom_recipe_id").notNull().references(() => bomRecipesTable.id, { onDelete: "cascade" }),
    lengthM: numeric("length_m", { precision: 8, scale: 3 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ unique: uniqueIndex("bom_recipe_lengths_recipe_length_unique").on(t.bomRecipeId, t.lengthM) }),
);
export const setRecipeLengthsSchema = z.object({
  lengths: z.array(z.string().trim().regex(/^\d{1,4}(\.\d{1,3})?$/, "الطول رقم بالمتر (لحد 3 خانات عشرية)")).max(30, "30 طول بالكتير"),
});
