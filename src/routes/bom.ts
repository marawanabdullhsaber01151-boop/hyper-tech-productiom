/** @format */

import { entryUnitsFor, loadUnitContexts, lineToStock, unitOptionsFor } from "../lib/lineUnits";
import { Router } from "express";
import { normalizeLengths } from "../lib/portalLengthCore";
import { eq, and, asc, count, inArray, getTableColumns, sql } from "drizzle-orm";
import {
  db,
  bomRecipesTable,
  bomRecipeLengthsTable,
  setRecipeLengthsSchema,
  bomRecipeItemsTable,
  insertBomRecipeSchema,
  insertBomRecipeItemSchema,
  foundationItemsTable,
  productImagesTable,
  insertProductImageSchema,
  inventoryItemsTable,
  productionOrdersTable,
  productionRequestsTable,
  productionWorkflowOrdersTable,
  portalPriceInquiriesTable,
} from "../db";
import { writeAuditEvent } from "../lib/governance";
import {
  requireAuth,
  requireRole,
  requirePermission,
} from "../middleware/auth";
import { parseIdParam } from "../lib/validate";
import { moveToTrash } from "../lib/trash";
import { getEnrichedBomItems } from "../lib/materials";
import { PERMISSIONS } from "../lib/permissions";
import { assertImageDataUrlOk, nextSecondarySortOrder } from "../lib/productImages";
import { z } from "zod";
import { KIND_CHANGE_MESSAGE, isRecipeItemType, isWipType, kindChangeBlocked } from "../lib/wipCore";
import { assertNoBomCycle, loadBomGraph } from "../lib/bomGraph";
import { BOM_COST_ROLES, explodeBom } from "../lib/bomExplosionCore";
import { ensureWipInventoryItem } from "../lib/wipItems";

const router = Router();

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** كل مكوّن مربوط بالمخزون لازم يكون صنف موجود فعلًا (بدل خطأ مفتاح أجنبي 500 مبهم). */
async function assertInventoryItemsExist(tx: Tx, ids: Array<number | null | undefined>) {
  const wanted = [...new Set(ids.filter((v): v is number => typeof v === "number"))];
  if (!wanted.length) return;
  const found = await tx.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable).where(inArray(inventoryItemsTable.id, wanted));
  if (found.length !== wanted.length) {
    throw Object.assign(new Error("في مكوّن مربوط بصنف مخزون مش موجود. اختار الصنف من القائمة."), { status: 400 });
  }
}

/**
 * ADR 0075: وحدة السطر لازم تكون وحدة المخزون نفسها أو ليها تحويل معرّف في البيانات الأساسية؛ غير كده 422 بقائمة الوحدات المتاحة.
 * صنف من غير وحدة مخزون معرّفة بيعدّي (مفيش حاجة نقارن بيها).
 */
async function assertLineUnitsResolvable(tx: Tx, lines: Array<{ inventoryItemId?: number | null; unit?: string | null; materialName?: string }>) {
  const ctxs = await loadUnitContexts(tx, lines.map((l) => l.inventoryItemId));
  for (const l of lines) {
    if (typeof l.inventoryItemId !== "number" || !l.unit) continue;
    const st = lineToStock(ctxs, l.inventoryItemId, l.unit, "1");
    if (!st.ok) {
      const units = unitOptionsFor(ctxs.get(l.inventoryItemId));
      throw Object.assign(new Error(`وحدة «${l.unit}» مالهاش تحويل لوحدة مخزون «${l.materialName ?? "المكوّن"}». الوحدات المتاحة: ${units.join("، ")}. أضف التحويل من البيانات الأساسية لو محتاجها.`), { status: 422, code: "LINE_UNIT_UNRESOLVED", details: { units } });
    }
  }
}

/** كام مكان بيستخدم الوصفة دي (أوامر إنتاج، طلبات إنتاج، استفسارات أسعار). لو أكتر من صفر الحذف ممنوع والإيقاف هو الحل. */
async function recipeUsage(tx: Tx, id: number) {
  const [[o], [w], [r], [q]] = await Promise.all([
    tx.select({ n: count() }).from(productionOrdersTable).where(eq(productionOrdersTable.bomRecipeId, id)),
    tx.select({ n: count() }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.bomRecipeId, id)),
    tx.select({ n: count() }).from(productionRequestsTable).where(eq(productionRequestsTable.bomRecipeId, id)),
    tx.select({ n: count() }).from(portalPriceInquiriesTable).where(eq(portalPriceInquiriesTable.bomRecipeId, id)),
  ]);
  const orders = Number(o?.n ?? 0) + Number(w?.n ?? 0), requests = Number(r?.n ?? 0), inquiries = Number(q?.n ?? 0);
  return { orders, requests, inquiries, total: orders + requests + inquiries };
}

const itemPatchSchema = insertBomRecipeItemSchema.omit({ recipeId: true }).partial();

const createBomSchema = insertBomRecipeSchema.extend({
  items: z.array(insertBomRecipeItemSchema.omit({ recipeId: true })).optional(),
});

// Phase 1 (Governance & Portal project): bom_recipes.productCode/productName
// must come from the linked Foundation item, not be independently typed,
// once a recipe is linked to صفحة البيانات الأساسية. This resolves the
// Foundation item and returns the canonical fields to merge into the recipe
// payload, or throws a clear Arabic error if the id doesn't point at an
// active "finished_good" Foundation item.
async function resolveFoundationLink(foundationItemId: number) {
  const [item] = await db
    .select()
    .from(foundationItemsTable)
    .where(eq(foundationItemsTable.id, foundationItemId))
    .limit(1);
  if (!item) {
    throw Object.assign(
      new Error("الصنف المختار من صفحة البيانات الأساسية مش موجود"),
      { status: 400 },
    );
  }
  if (!isRecipeItemType(item.itemType)) {
    throw Object.assign(
      new Error(
        "الصنف ده مش من نوع \"منتج تام\" ولا \"منتج وسيط\" في صفحة البيانات الأساسية — الوصفة لازم تتربط بصنف من النوعين دول",
      ),
      { status: 400 },
    );
  }
  if (!item.active) {
    throw Object.assign(
      new Error("الصنف ده متوقف حاليًا في صفحة البيانات الأساسية"),
      { status: 400 },
    );
  }
  return {
    foundationItemId: item.id,
    productCode: item.code,
    productName: item.name,
    itemType: item.itemType,
  };
}

/** نوع صنف وصفة (من البيانات الأساسية). الوصفة غير المربوطة (قديمة) = null. */
async function recipeItemType(tx: Tx, recipeId: number): Promise<string | null> {
  const [r] = await tx
    .select({ itemType: foundationItemsTable.itemType })
    .from(bomRecipesTable)
    .leftJoin(foundationItemsTable, eq(foundationItemsTable.id, bomRecipesTable.foundationItemId))
    .where(eq(bomRecipesTable.id, recipeId))
    .limit(1);
  return r?.itemType ?? null;
}

// GET /api/v1/bom/lookups — اختيارات النماذج (منتجات تامة + أصناف مخزون للربط). من غير أسعار ولا كميات مخزون.
// (لازم قبل "/bom/:id" وإلا Express هيفسّر "lookups" كـ :id)
router.get(
  "/bom/lookups",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (req, res, next) => {
    try {
      const [products, inventory] = await Promise.all([
        db
          .select({ id: foundationItemsTable.id, code: foundationItemsTable.code, name: foundationItemsTable.name, itemType: foundationItemsTable.itemType, baseUnit: foundationItemsTable.baseUnit })
          .from(foundationItemsTable)
          .where(and(inArray(foundationItemsTable.itemType, ["finished_good", "wip"]), eq(foundationItemsTable.active, true)))
          .orderBy(asc(foundationItemsTable.code)),
        db
          .select({ id: inventoryItemsTable.id, code: inventoryItemsTable.code, name: inventoryItemsTable.name, unit: inventoryItemsTable.unit, category: inventoryItemsTable.category, avgCost: inventoryItemsTable.avgCost, unitPrice: inventoryItemsTable.unitPrice })
          .from(inventoryItemsTable)
          .orderBy(asc(inventoryItemsTable.name)),
      ]);
      // ADR 0075: الوحدات المتاحة لكل صنف (وحدة المخزون + اللي ليها تحويل) عشان الشاشة تختار منها بدل الكتابة الحرة
      const ctxs = await loadUnitContexts(db, inventory.map((i) => i.id));
      // U7: سعر وحدة المخزون (متوسط التكلفة، وإلا السعر المرجعي) ومعاملات الوحدات، لأدوار التكلفة بس، عشان سطر الوصفة يعرض سعره بوحدته من غير كتابة
      const canCost = (BOM_COST_ROLES as readonly string[]).includes(req.user!.role);
      res.json({
        data: {
          products,
          inventory: inventory.map(({ avgCost, unitPrice, ...i }) => {
            const eu = entryUnitsFor(ctxs.get(i.id));
            const base = Number(avgCost) > 0 ? String(avgCost) : Number(unitPrice) > 0 ? String(unitPrice) : null;
            return { ...i, units: unitOptionsFor(ctxs.get(i.id)), ...(canCost ? { cost: base, unitRatios: Object.fromEntries(eu.map((u) => [u.unit, u.stockPerUnit])) } : {}) };
          }),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/v1/bom
router.get(
  "/bom",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (_req, res, next) => {
    try {
      // itemType: نوع صنفها في البيانات الأساسية (finished_good | wip | null للقديمة غير المربوطة)
      const recipes = await db
        .select({ ...getTableColumns(bomRecipesTable), itemType: sql<string | null>`(select f.item_type from foundation_items f where f.id = ${bomRecipesTable.foundationItemId})` })
        .from(bomRecipesTable)
        .orderBy(bomRecipesTable.productName);
      res.json(recipes);
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/v1/bom
router.post(
  "/bom",
  requireAuth,
  requirePermission("bom.create"),
  async (req, res, next) => {
    try {
      const { items, ...recipeData } = createBomSchema.parse(req.body);

      // Phase 1 (Governance & Portal project): every new recipe must be
      // linked to a real Foundation "finished_good" item — no more
      // free-typed product identity for new recipes. Legacy recipes created
      // before this phase are untouched (see PATCH below, where the link
      // stays optional so existing rows keep working).
      if (!recipeData.foundationItemId) {
        res.status(400).json({
          error: {
            message:
              "لازم تختار المنتج من صفحة البيانات الأساسية الأول قبل ما تضيف وصفة له",
          },
        });
        return;
      }
      const { itemType: linkedType, ...foundationFields } = await resolveFoundationLink(
        recipeData.foundationItemId,
      );

      // الوصفة + مكوّناتها معاملة واحدة: انقطاع بينهم كان بيسيب وصفة من غير مكوّنات،
      // والإنتاج عليها كان هيستهلك صفر خامات.
      const { recipe, recipeItems } = await db.transaction(async (tx) => {
        await assertInventoryItemsExist(tx, (items ?? []).map((i: { inventoryItemId?: number | null }) => i.inventoryItemId));
        await assertLineUnitsResolvable(tx, (items ?? []) as Array<{ inventoryItemId?: number | null; unit?: string | null; materialName?: string }>);
        const [created] = await tx
          .insert(bomRecipesTable)
          .values({ ...recipeData, ...foundationFields })
          .returning();
        // المنتج الوسيط له صنف مخزون بفئة «وسيط» من أول وصفة (بيحدد مخزن تحت التشغيل وبيستقبل ناتج أمره الداخلي)
        if (isWipType(linkedType)) await ensureWipInventoryItem(tx, foundationFields.foundationItemId);

        if (items && items.length > 0) {
          await tx
            .insert(bomRecipeItemsTable)
            .values(
              items.map((item: (typeof items)[0]) => ({
                ...item,
                recipeId: created.id,
              })),
            );
        }

        const rows = await tx
          .select()
          .from(bomRecipeItemsTable)
          .where(eq(bomRecipeItemsTable.recipeId, created.id));
        await assertNoBomCycle(tx);
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.recipe.create", resourceType: "bom_recipe", resourceId: created.id, afterData: { productName: created.productName, foundationItemId: created.foundationItemId, items: rows.length }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return { recipe: created, recipeItems: rows };
      });

      res.status(201).json({ ...recipe, items: recipeItems });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/v1/bom/items/all
// ✅ إضافة: مكوّنات كل الوصفات في نداء واحد — عشان صفحات زي "المواد الخام" تقدر
// تعرض "مستخدم في إيه" لكل صنف بسرعة، من غير ما تعمل نداء منفصل لكل وصفة على حدة.
// (لازم تتسجل قبل "/bom/:id" وإلا Express هيفسّر "items" كـ :id غلط)
router.get(
  "/bom/items/all",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (_req, res, next) => {
    try {
      const items = await db
        .select({
          id: bomRecipeItemsTable.id,
          recipeId: bomRecipeItemsTable.recipeId,
          inventoryItemId: bomRecipeItemsTable.inventoryItemId,
          materialName: bomRecipeItemsTable.materialName,
          qty: bomRecipeItemsTable.qty,
          unit: bomRecipeItemsTable.unit,
          unitCost: bomRecipeItemsTable.unitCost,
          productName: bomRecipesTable.productName,
          productCode: bomRecipesTable.productCode,
        })
        .from(bomRecipeItemsTable)
        .innerJoin(
          bomRecipesTable,
          eq(bomRecipeItemsTable.recipeId, bomRecipesTable.id),
        );
      res.json(items);
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/v1/bom/:id
router.get(
  "/bom/:id",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const [recipe] = await db
        .select()
        .from(bomRecipesTable)
        .where(eq(bomRecipesTable.id, id))
        .limit(1);

      if (!recipe) {
        res.status(404).json({ error: { message: "الوصفة غير موجودة" } });
        return;
      }

      // ✅ كل مكوّن بيرجع مع حالته الحقيقية: مرتبط بالمخزون فعليًا؟ ومتوفر حاليًا؟
      const items = await getEnrichedBomItems(id);

      // Phase 2 (Governance & Portal project): صور المنتج — الرئيسية والفرعية.
      const images = await db
        .select({
          id: productImagesTable.id,
          role: productImagesTable.role,
          imageData: productImagesTable.imageData,
          sortOrder: productImagesTable.sortOrder,
        })
        .from(productImagesTable)
        .where(eq(productImagesTable.bomRecipeId, id))
        .orderBy(productImagesTable.sortOrder);

      res.json({ ...recipe, items, images });
    } catch (err) {
      next(err);
    }
  },
);

// ADR 0067 — أدوار تشوف التكلفة في الشجرة (الباقي بيشوف الكميات من غير فلوس).

const explosionQuery = z.object({
  qty: z.string().trim().regex(/^\d{1,9}(\.\d{1,3})?$/).optional(),
  length: z.string().trim().regex(/^\d{1,4}(\.\d{1,3})?$/).optional(),
});

// GET /api/v1/bom/:id/explosion?qty=&length= — شجرة المواد لحد الخام + إجمالي الخامات + التكلفة بالقروش
router.get(
  "/bom/:id/explosion",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const q = explosionQuery.parse(req.query);
      const loaded = await loadBomGraph();
      const recipe = loaded.recipes.get(id);
      if (!recipe) {
        res.status(404).json({ error: { message: "الوصفة غير موجودة" } });
        return;
      }
      const qty = q.qty ? Number(q.qty) : recipe.outputQty;
      if (!(qty > 0)) {
        res.status(400).json({ error: { message: "الكمية لازم تكون أكبر من صفر" } });
        return;
      }
      const result = explodeBom(loaded.recipes, id, { qty, lengthM: q.length ? Number(q.length) : null });
      const costVisible = BOM_COST_ROLES.includes(req.user!.role);
      const strip = <T extends { unitCostPiasters: number; costPiasters: number; children: T[] }>(n: T): T => ({ ...n, unitCostPiasters: 0, costPiasters: 0, children: n.children.map(strip) });
      res.json({
        recipeId: id,
        qty,
        lengthM: q.length ? Number(q.length) : null,
        costVisible,
        root: costVisible ? result.root : strip(result.root),
        rawTotals: costVisible ? result.rawTotals : result.rawTotals.map((r) => ({ ...r, costPiasters: 0 })),
        totalCostPiasters: costVisible ? result.totalCostPiasters : 0,
        nodeCount: result.nodeCount,
        issues: result.issues,
      });
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/v1/bom/:id/where-used — الوصفات اللي بتستهلك الوصفة دي كمنتج وسيط (مباشرة)
router.get(
  "/bom/:id/where-used",
  requireAuth,
  requireRole(...PERMISSIONS.bom.view),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const loaded = await loadBomGraph();
      if (!loaded.recipes.has(id)) {
        res.status(404).json({ error: { message: "الوصفة غير موجودة" } });
        return;
      }
      const parents = [...new Set(loaded.parents.get(id) ?? [])].map((pid) => ({ id: pid, name: loaded.recipes.get(pid)?.name ?? "" }));
      res.json({ recipeId: id, parents });
    } catch (err) {
      next(err);
    }
  },
);

// Phase 2 (Governance & Portal project) — product images.
// Base64-in-DB by design; see src/db/schema/product-images.ts for why.

// POST /api/v1/bom/:id/images/primary — رفع/استبدال الصورة الرئيسية
router.post(
  "/bom/:id/images/primary",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const { imageData } = insertProductImageSchema
        .pick({ imageData: true })
        .parse(req.body);
      assertImageDataUrlOk(imageData);

      const [recipe] = await db
        .select({ id: bomRecipesTable.id })
        .from(bomRecipesTable)
        .where(eq(bomRecipesTable.id, id))
        .limit(1);
      if (!recipe) {
        res.status(404).json({ error: { message: "الوصفة غير موجودة" } });
        return;
      }

      const saved = await db.transaction(async (tx) => {
        // استبدال: نمسح أي صورة رئيسية قديمة ونحط الجديدة، عشان يفضل واحدة بس.
        await tx
          .delete(productImagesTable)
          .where(
            and(
              eq(productImagesTable.bomRecipeId, id),
              eq(productImagesTable.role, "primary"),
            ),
          );
        const [created] = await tx
          .insert(productImagesTable)
          .values({
            bomRecipeId: id,
            role: "primary",
            imageData,
            sortOrder: 0,
            uploadedByUserId: req.user?.userId ?? null,
          })
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.image.primary", resourceType: "bom_recipe", resourceId: id, afterData: { imageId: created!.id }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return created;
      });
      res.status(201).json(saved);
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/v1/bom/:id/images/secondary — إضافة صورة فرعية جديدة
router.post(
  "/bom/:id/images/secondary",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const { imageData } = insertProductImageSchema
        .pick({ imageData: true })
        .parse(req.body);
      assertImageDataUrlOk(imageData);

      const [recipe] = await db
        .select({ id: bomRecipesTable.id })
        .from(bomRecipesTable)
        .where(eq(bomRecipesTable.id, id))
        .limit(1);
      if (!recipe) {
        res.status(404).json({ error: { message: "الوصفة غير موجودة" } });
        return;
      }

      const existing = await db
        .select({ sortOrder: productImagesTable.sortOrder })
        .from(productImagesTable)
        .where(
          and(
            eq(productImagesTable.bomRecipeId, id),
            eq(productImagesTable.role, "secondary"),
          ),
        );
      const nextSortOrder = nextSecondarySortOrder(
        existing.map((e) => e.sortOrder),
      );

      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(productImagesTable)
          .values({
            bomRecipeId: id,
            role: "secondary",
            imageData,
            sortOrder: nextSortOrder,
            uploadedByUserId: req.user?.userId ?? null,
          })
          .returning();
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.image.secondary", resourceType: "bom_recipe", resourceId: id, afterData: { imageId: row!.id }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return row!;
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/v1/bom/:id/images/reorder — إعادة ترتيب الصور الفرعية
router.patch(
  "/bom/:id/images/reorder",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const { order } = z
        .object({ order: z.array(z.number().int().positive()) })
        .parse(req.body);

      await db.transaction(async (tx) => {
        for (let i = 0; i < order.length; i++) {
          await tx
            .update(productImagesTable)
            .set({ sortOrder: i })
            .where(
              and(
                eq(productImagesTable.id, order[i]),
                eq(productImagesTable.bomRecipeId, id),
                eq(productImagesTable.role, "secondary"),
              ),
            );
        }
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/v1/bom/:id/images/:imageId — حذف أي صورة (رئيسية أو فرعية)
router.delete(
  "/bom/:id/images/:imageId",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const imageId = parseIdParam(req.params.imageId, res);
      if (imageId === null) return;

      const deleted = await db.transaction(async (tx) => {
        const rows = await tx
          .delete(productImagesTable)
          .where(and(eq(productImagesTable.id, imageId), eq(productImagesTable.bomRecipeId, id)))
          .returning({ id: productImagesTable.id, role: productImagesTable.role });
        if (rows.length) {
          await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.image.delete", resourceType: "bom_recipe", resourceId: id, beforeData: { imageId, role: rows[0]!.role }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        }
        return rows;
      });
      if (!deleted.length) {
        res.status(404).json({ error: { message: "الصورة غير موجودة" } });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/v1/bom/:id
router.patch(
  "/bom/:id",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = insertBomRecipeSchema.partial().parse(req.body);

      // Phase 1 (Governance & Portal project): if a foundation link is being
      // set/changed, re-derive productCode/productName from Foundation so
      // they never drift out of sync with the master record. Existing
      // recipes that don't touch foundationItemId in this PATCH are left
      // exactly as before (backward compatible with legacy unlinked rows).
      const resolved = data.foundationItemId ? await resolveFoundationLink(data.foundationItemId) : null;
      const { itemType: newType, ...foundationFields } = resolved ?? ({} as Partial<NonNullable<typeof resolved>>);

      const updated = await db.transaction(async (tx) => {
        const [before] = await tx.select().from(bomRecipesTable).where(eq(bomRecipesTable.id, id)).for("update").limit(1);
        if (!before) throw Object.assign(new Error("الوصفة غير موجودة"), { status: 404 });
        if (resolved) {
          const beforeType = await recipeItemType(tx, id);
          if (kindChangeBlocked(beforeType, newType, (await recipeUsage(tx, id)).total > 0)) {
            throw Object.assign(new Error(KIND_CHANGE_MESSAGE), { status: 409, code: "RECIPE_KIND_CHANGE" });
          }
          if (isWipType(newType) && foundationFields.foundationItemId) await ensureWipInventoryItem(tx, foundationFields.foundationItemId);
        }
        const [row] = await tx
          .update(bomRecipesTable)
          .set({ ...data, ...foundationFields, updatedAt: new Date() })
          .where(eq(bomRecipesTable.id, id))
          .returning();
        await assertNoBomCycle(tx);
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.recipe.update", resourceType: "bom_recipe", resourceId: id, beforeData: { productName: before.productName, isActive: before.isActive, outputQty: before.outputQty, referencePrice: before.referencePrice }, afterData: { productName: row!.productName, isActive: row!.isActive, outputQty: row!.outputQty, referencePrice: row!.referencePrice }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return row!;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

// GET /api/v1/bom/:id/lengths — الأطوال اللي العميل يقدر يختارها (ADR 0091)
router.get("/bom/:id/lengths", requireAuth, requireRole(...PERMISSIONS.bom.view), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const rows = await db.select({ length: bomRecipeLengthsTable.lengthM }).from(bomRecipeLengthsTable)
      .where(and(eq(bomRecipeLengthsTable.bomRecipeId, id), eq(bomRecipeLengthsTable.isActive, true))).orderBy(bomRecipeLengthsTable.lengthM);
    res.json({ data: rows.map((r) => String(r.length)) });
  } catch (err) { next(err); }
});

// PUT /api/v1/bom/:id/lengths — استبدال قايمة الأطوال المتاحة للعميل (مرتبة ومن غير تكرار)
router.put("/bom/:id/lengths", requireAuth, requirePermission("bom.edit"), async (req, res, next) => {
  try {
    const id = parseIdParam(req.params.id, res);
    if (id === null) return;
    const body = setRecipeLengthsSchema.parse(req.body ?? {});
    const norm = normalizeLengths(body.lengths);
    if (!norm.ok) {
      res.status(422).json({ error: { code: "LENGTH_INVALID", message: norm.message } });
      return;
    }
    const saved = await db.transaction(async (tx) => {
      const [recipe] = await tx.select({ id: bomRecipesTable.id }).from(bomRecipesTable).where(eq(bomRecipesTable.id, id)).for("update").limit(1);
      if (!recipe) throw Object.assign(new Error("الوصفة غير موجودة"), { status: 404 });
      const before = await tx.select({ length: bomRecipeLengthsTable.lengthM }).from(bomRecipeLengthsTable).where(eq(bomRecipeLengthsTable.bomRecipeId, id));
      await tx.delete(bomRecipeLengthsTable).where(eq(bomRecipeLengthsTable.bomRecipeId, id));
      if (norm.lengths.length) await tx.insert(bomRecipeLengthsTable).values(norm.lengths.map((l) => ({ bomRecipeId: id, lengthM: l })));
      await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.recipe.lengths", resourceType: "bom_recipe", resourceId: id, beforeData: { lengths: before.map((b) => String(b.length)) }, afterData: { lengths: norm.lengths }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
      return norm.lengths;
    });
    res.json({ data: saved });
  } catch (err) { next(err); }
});

// DELETE /api/v1/bom/:id
router.delete(
  "/bom/:id",
  requireAuth,
  requirePermission("bom.delete"),
  async (req, res, next) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;

      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(bomRecipesTable)
          .where(eq(bomRecipesTable.id, id))
          .limit(1);
        if (!existing) {
          throw Object.assign(new Error("الوصفة غير موجودة"), { status: 404 });
        }
        // وصفة اتستخدمت في إنتاج أو طلبات: الحذف كان بيقع بخطأ مفتاح أجنبي 500. دلوقتي رفض واضح، والإيقاف هو البديل.
        const usage = await recipeUsage(tx, id);
        if (usage.total > 0) {
          throw Object.assign(
            new Error(`الوصفة دي مستخدمة (${usage.orders} أمر إنتاج، ${usage.requests} طلب إنتاج، ${usage.inquiries} استفسار سعر). أوقفها بدل ما تمسحها عشان السجلات القديمة تفضل سليمة.`),
            { status: 409 },
          );
        }
        // ✅ نقل مكوّنات الوصفة كمان للسلة قبل حذفها (بيتحذفوا تلقائيًا مع الوصفة عبر onDelete cascade)
        const items = await tx
          .select()
          .from(bomRecipeItemsTable)
          .where(eq(bomRecipeItemsTable.recipeId, id));
        for (const item of items) {
          await moveToTrash(
            tx,
            "bom_recipe_items",
            item,
            req.user!.userId,
            req.user!.username,
            existing.productName,
          );
        }
        await moveToTrash(
          tx,
          "bom_recipes",
          existing,
          req.user!.userId,
          req.user!.username,
          existing.productName,
        );
        await tx.delete(bomRecipesTable).where(eq(bomRecipesTable.id, id));
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.recipe.delete", resourceType: "bom_recipe", resourceId: id, beforeData: { productName: existing.productName, items: items.length }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
      });

      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

// POST /api/v1/bom/:id/items
router.post(
  "/bom/:id/items",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const recipeId = parseIdParam(req.params.id, res);
      if (recipeId === null) return;
      const data = insertBomRecipeItemSchema
        .omit({ recipeId: true })
        .parse(req.body);
      // Phase 3 (Governance & Portal project): same 2MB cap as product images
      // for a featured-ingredient image (format is already checked by the zod
      // schema; this adds the size guard).
      if (data.featuredImageData) {
        assertImageDataUrlOk(data.featuredImageData);
      }
      const item = await db.transaction(async (tx) => {
        const [recipe] = await tx.select({ id: bomRecipesTable.id }).from(bomRecipesTable).where(eq(bomRecipesTable.id, recipeId)).for("update").limit(1);
        if (!recipe) throw Object.assign(new Error("الوصفة غير موجودة"), { status: 404 });
        await assertInventoryItemsExist(tx, [data.inventoryItemId]);
        await assertLineUnitsResolvable(tx, [{ inventoryItemId: data.inventoryItemId, unit: data.unit, materialName: data.materialName }]);
        const [created] = await tx.insert(bomRecipeItemsTable).values({ ...data, recipeId }).returning();
        await assertNoBomCycle(tx);
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.item.add", resourceType: "bom_recipe", resourceId: recipeId, afterData: { itemId: created!.id, materialName: created!.materialName, qty: created!.qty, unit: created!.unit }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return created!;
      });
      res.status(201).json(item);
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /api/v1/bom/:id/items/:itemId — تعديل مكوّن (الكمية، الربط بالمخزون، المميز وصورته)
router.patch(
  "/bom/:id/items/:itemId",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const recipeId = parseIdParam(req.params.id, res);
      if (recipeId === null) return;
      const itemId = parseIdParam(req.params.itemId, res);
      if (itemId === null) return;
      const data = itemPatchSchema.parse(req.body);
      if (data.featuredImageData) assertImageDataUrlOk(data.featuredImageData);
      const updated = await db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(bomRecipeItemsTable)
          .where(and(eq(bomRecipeItemsTable.id, itemId), eq(bomRecipeItemsTable.recipeId, recipeId)))
          .for("update")
          .limit(1);
        if (!before) throw Object.assign(new Error("المكوّن غير موجود في الوصفة دي"), { status: 404 });
        await assertInventoryItemsExist(tx, [data.inventoryItemId]);
        await assertLineUnitsResolvable(tx, [{ inventoryItemId: data.inventoryItemId ?? before.inventoryItemId, unit: data.unit ?? before.unit, materialName: data.materialName ?? before.materialName }]);
        const [row] = await tx.update(bomRecipeItemsTable).set(data).where(eq(bomRecipeItemsTable.id, itemId)).returning();
        await assertNoBomCycle(tx);
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.item.update", resourceType: "bom_recipe", resourceId: recipeId, beforeData: { itemId, qty: before.qty, unit: before.unit, inventoryItemId: before.inventoryItemId, isFeatured: before.isFeatured }, afterData: { qty: row!.qty, unit: row!.unit, inventoryItemId: row!.inventoryItemId, isFeatured: row!.isFeatured }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
        return row!;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

// DELETE /api/v1/bom/:id/items/:itemId
router.delete(
  "/bom/:id/items/:itemId",
  requireAuth,
  requirePermission("bom.edit"),
  async (req, res, next) => {
    try {
      const recipeId = parseIdParam(req.params.id, res);
      if (recipeId === null) return;
      const itemId = parseIdParam(req.params.itemId, res);
      if (itemId === null) return;

      // المكوّن لازم يكون تبع الوصفة اللي في المسار (قبل كده كان بيتمسح أي مكوّن بالرقم بس).
      const [existing] = await db
        .select()
        .from(bomRecipeItemsTable)
        .where(and(eq(bomRecipeItemsTable.id, itemId), eq(bomRecipeItemsTable.recipeId, recipeId)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "المكوّن غير موجود في الوصفة دي" } });
        return;
      }
      await db.transaction(async (tx) => {
        await moveToTrash(
          tx,
          "bom_recipe_items",
          existing,
          req.user!.userId,
          req.user!.username,
          existing.materialName,
        );
        await tx
          .delete(bomRecipeItemsTable)
          .where(eq(bomRecipeItemsTable.id, itemId));
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username, actionKey: "bom.item.delete", resourceType: "bom_recipe", resourceId: recipeId, beforeData: { itemId, materialName: existing.materialName, qty: existing.qty }, ipAddress: req.ip, userAgent: req.get("user-agent"), executor: tx });
      });
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

export default router;
