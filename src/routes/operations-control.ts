import { loadUnitContexts, lineToStock } from "../lib/lineUnits";
import { Router } from "express";
import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, productionCostEntriesTable } from "../db";
import {
  inventoryItemsTable,
  salesOrdersTable,
  salesOrderItemsTable,
  bomRecipesTable,
  bomRecipeItemsTable,
  productionWorkflowOrdersTable,
  purchaseRequisitionsTable,
  operationTransfersTable,
  workflowEventsTable,
  operationTransferSchema,
  systemSettingsTable,
  purchaseOrderItemsTable,
  purchaseOrdersTable,
} from "../db/schema";
import { requireAuth, requirePermission, requireRole } from "../middleware/auth";
import { applyStockMovement } from "../lib/stock";
import { warehousesTable } from "../db/schema";
import { inScope } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { defaultWarehouseOfKind } from "../lib/productionSources";
import { sourceKindOf } from "../lib/productionSourceCore";
import { writeAuditEvent } from "../lib/governance";
import {
  canDispatchPlan,
  isPlanningOnlyEnabled,
  OPERATIONS_CONTROL_ACTIONS,
  OPERATIONS_CONTROL_ROLES,
  PLANNING_BOUNDARY_SETTING,
} from "../lib/operations-control-policy";
import {
  compareDecimalQuantities,
  divideDecimalQuantities,
  isPositiveDecimalQuantity,
  maxZeroDecimalQuantity,
  minDecimalQuantities,
  multiplyDecimalQuantities,
  subtractDecimalQuantities,
} from "../lib/decimal-quantity";
import { maskProductionWorkflowPayload } from "../lib/fieldMasking";
import { TRANSFER_CREATORS, TRANSFER_RECEIVERS, stockEffectOf, transferCostAmount, type TransferDirection } from "../lib/operationsCenterCore";
import { consumePlanReservation } from "../lib/operationsReservations";
import { notifyRoles } from "../lib/notifications";

const router = Router();
router.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) =>
    originalJson(maskProductionWorkflowPayload(body, req.user?.role ?? ""))) as typeof res.json;
  next();
});
const OPERATIONS_ROLES = [...OPERATIONS_CONTROL_ROLES.planCreate] as const;
const INTERNAL_ROLES = [
  "operations_manager",
  "executive_manager",
  "chairman",
  "warehouse_manager",
  "storekeeper",
  "production_manager",
  "production_controller",
  "supervisor",
  "production_quality_controller",
  "quality_engineer",
] as const;

// ✨ GET /operations-control/lookups/* — قوائم مبسّطة (id + اسم مقروء) لتغذية
// قوائم الاختيار (select) في شاشة "التحكم في العمليات" بدل كتابة المعرّفات
// الرقمية يدويًا. متاحة لنفس أدوار الصفحة (INTERNAL_ROLES) بغض النظر عن
// صلاحيات العرض التفصيلية للموارد الأصلية (مثال: /sales أو /inventory)
// عشان محدش يتفاجئ بخطأ 403 وهو بس بيملى فورم.
router.get("/operations-control/lookups/sales-orders", requireAuth, requireRole(...INTERNAL_ROLES), async (_req, res, next) => {
  try {
    const rows = await db.select({
      id: salesOrdersTable.id,
      orderNumber: salesOrdersTable.orderNumber,
      status: salesOrdersTable.status,
    }).from(salesOrdersTable).orderBy(desc(salesOrdersTable.createdAt)).limit(200);
    res.json(rows);
  } catch (err) { next(err); }
});

router.get("/operations-control/lookups/production-orders", requireAuth, requireRole(...INTERNAL_ROLES), async (_req, res, next) => {
  try {
    const rows = await db.select({
      id: productionWorkflowOrdersTable.id,
      orderNumber: productionWorkflowOrdersTable.orderNumber,
      productName: productionWorkflowOrdersTable.productName,
      workflowStatus: productionWorkflowOrdersTable.workflowStatus,
    }).from(productionWorkflowOrdersTable).orderBy(desc(productionWorkflowOrdersTable.createdAt)).limit(200);
    res.json(rows);
  } catch (err) { next(err); }
});

router.get("/operations-control/lookups/inventory-items", requireAuth, requireRole(...INTERNAL_ROLES), async (_req, res, next) => {
  try {
    const rows = await db.select({
      id: inventoryItemsTable.id,
      code: inventoryItemsTable.code,
      name: inventoryItemsTable.name,
    }).from(inventoryItemsTable).orderBy(inventoryItemsTable.name).limit(500);
    res.json(rows);
  } catch (err) { next(err); }
});

type Requirement = {
  inventoryItemId: number | null;
  materialName: string;
  requiredQty: string;
  availableQty: string;
  shortageQty: string;
  recipeId: number | null;
};

async function findInventory(name: string, itemId?: number | null) {
  if (itemId) {
    const [item] = await db.select().from(inventoryItemsTable)
      .where(eq(inventoryItemsTable.id, itemId)).limit(1);
    if (item) return item;
  }
  const [item] = await db.select().from(inventoryItemsTable)
    .where(sql`lower(trim(${inventoryItemsTable.name})) = lower(trim(${name}))`).limit(1);
  return item ?? null;
}

async function recipeFor(name: string) {
  const [recipe] = await db.select().from(bomRecipesTable)
    .where(sql`lower(trim(${bomRecipesTable.productName})) = lower(trim(${name}))`).limit(1);
  return recipe ?? null;
}

async function explodeRecipe(
  recipeId: number,
  outputQty: string,
  seen = new Set<number>(),
): Promise<Requirement[]> {
  if (seen.has(recipeId)) {
    throw Object.assign(new Error("تم اكتشاف حلقة داخل بنية الـBOM"), { status: 409 });
  }
  const nextSeen = new Set(seen).add(recipeId);
  const [recipe] = await db.select().from(bomRecipesTable)
    .where(eq(bomRecipesTable.id, recipeId)).limit(1);
  if (!recipe) throw Object.assign(new Error("وصفة التصنيع غير موجودة"), { status: 404 });
  const rows = await db.select().from(bomRecipeItemsTable)
    .where(eq(bomRecipeItemsTable.recipeId, recipeId));
  const result: Requirement[] = [];
  const unitCtx = await loadUnitContexts(db, rows.map((r) => r.inventoryItemId));
  for (const row of rows) {
    // ADR 0075: الاحتياج بوحدة المخزون (مفيش تحويل = خطأ صريح بدل رقم غلط)
    const rowStock = lineToStock(unitCtx, row.inventoryItemId, row.unit, row.qty, 6);
    if (!rowStock.ok) {
      throw Object.assign(new Error(`وحدة «${row.unit}» في «${row.materialName}» مالهاش تحويل لوحدة المخزون`), { status: 422, code: "LINE_UNIT_UNRESOLVED" });
    }
    const requiredQty = divideDecimalQuantities(
      multiplyDecimalQuantities(outputQty, rowStock.qty),
      recipe.outputQty || "1",
    );
    const item = await findInventory(row.materialName, row.inventoryItemId);
    const availableQty = item
      ? maxZeroDecimalQuantity(subtractDecimalQuantities(item.qty, item.reservedQty))
      : "0";
    const childRecipe = await recipeFor(row.materialName);
    result.push({
      inventoryItemId: item?.id ?? row.inventoryItemId ?? null,
      materialName: row.materialName,
      requiredQty,
      availableQty,
      shortageQty: maxZeroDecimalQuantity(
        subtractDecimalQuantities(requiredQty, availableQty),
      ),
      recipeId: childRecipe?.id ?? null,
    });
    if (childRecipe && compareDecimalQuantities(requiredQty, availableQty) > 0) {
      result.push(
        ...await explodeRecipe(
          childRecipe.id,
          subtractDecimalQuantities(requiredQty, availableQty),
          nextSeen,
        ),
      );
    }
  }
  return result;
}

async function planningOnlyEnabled() {
  const [setting] = await db
    .select({ value: systemSettingsTable.value })
    .from(systemSettingsTable)
    .where(eq(systemSettingsTable.key, PLANNING_BOUNDARY_SETTING))
    .limit(1);
  return isPlanningOnlyEnabled(setting?.value);
}

export async function buildSalesOrderPlan(salesOrderId: number) {
  const [order] = await db.select().from(salesOrdersTable)
    .where(eq(salesOrdersTable.id, salesOrderId)).limit(1);
  if (!order) return null;

  const items = await db.select().from(salesOrderItemsTable)
    .where(eq(salesOrderItemsTable.orderId, salesOrderId));
  const plan = [];
  for (const item of items) {
    const inventory = await findInventory(item.description, item.inventoryItemId);
    const available = inventory
      ? maxZeroDecimalQuantity(subtractDecimalQuantities(inventory.qty, inventory.reservedQty))
      : "0";
    const stockQty = minDecimalQuantities(available, item.qty);
    const shortage = maxZeroDecimalQuantity(
      subtractDecimalQuantities(item.qty, stockQty),
    );
    const recipe = await recipeFor(item.description);
    const requirements = recipe && isPositiveDecimalQuantity(shortage)
      ? await explodeRecipe(recipe.id, shortage) : [];
    plan.push({
      salesOrderItemId: item.id, productName: item.description, requestedQty: item.qty,
      finishedGood: {
        inventoryItemId: inventory?.id ?? null,
        physicalQty: inventory?.qty ?? "0",
        reservedQty: inventory?.reservedQty ?? "0",
        availableQty: stockQty,
      },
      allocation: { fromStock: stockQty, toProduction: shortage },
      recipeId: recipe?.id ?? null, requirements,
      purchaseShortages: requirements.filter(
        (r) => isPositiveDecimalQuantity(r.shortageQty) && !r.recipeId,
      ),
    });
  }
  return { salesOrder: order, plan };
}

router.get("/operations-control/sales-orders/:id/plan",
  requireAuth, requirePermission(OPERATIONS_CONTROL_ACTIONS.analysisRun),
  async (req, res, next) => {
    try {
      const salesOrderId = Number(req.params.id);
      if (!Number.isInteger(salesOrderId) || salesOrderId <= 0) {
        res.status(400).json({ error: { message: "رقم طلب البيع غير صالح" } }); return;
      }
      const result = await buildSalesOrderPlan(salesOrderId);
      if (!result) {
        res.status(404).json({ error: { message: "طلب البيع غير موجود" } });
        return;
      }
      res.json({ ...result, readOnly: true, inventoryMutated: false });
    } catch (err) { next(err); }
  },
);

router.post("/operations-control/sales-orders/:id/draft-plan",
  requireAuth, requirePermission(OPERATIONS_CONTROL_ACTIONS.planCreate),
  async (req, res, next) => {
    try {
      const salesOrderId = Number(req.params.id);
      if (!Number.isInteger(salesOrderId) || salesOrderId <= 0) {
        res.status(400).json({ error: { message: "رقم طلب البيع غير صالح" } });
        return;
      }
      const result = await buildSalesOrderPlan(salesOrderId);
      if (!result) {
        res.status(404).json({ error: { message: "طلب البيع غير موجود" } });
        return;
      }
      res.status(200).json({
        ...result,
        status: "draft",
        persisted: false,
        readOnly: true,
        inventoryMutated: false,
        message: "تم تجهيز مسودة الخطة للعرض فقط. لم يتم تعديل المخزون أو إنشاء مستندات تنفيذية.",
      });
    } catch (err) { next(err); }
  },
);

router.post("/operations-control/sales-orders/:id/execute-plan",
  requireAuth,
  async (req, res, next) => {
    try {
      const planningOnly = await planningOnlyEnabled();
      const canDispatch = canDispatchPlan({
        role: req.user!.role,
        planningOnly,
        // Stage 01 has no approved-plan resource to validate, so the legacy
        // endpoint can never dispatch work.
        planApproved: false,
      });
      if (!canDispatch) {
        res.status(410).json({
          error: {
            code: "OPERATIONS_PLAN_DISPATCH_DISABLED",
            message: "تم تعطيل التنفيذ المباشر. استخدم حفظ خطة مسودة؛ لا يتم إنشاء إنتاج أو شراء أثناء التحليل.",
          },
          warning: "هذا المسار deprecated وسيُستبدل بمسار اعتماد وتسليم آمن.",
        });
        return;
      }
      res.status(410).json({
        error: {
          code: "OPERATIONS_PLAN_DISPATCH_NOT_IMPLEMENTED",
          message: "لا يمكن تنفيذ الخطة بدون خطة معتمدة ومسار تسليم مصرح.",
        },
      });
    } catch (err) { next(err); }
  },
);

router.get("/operations-control/purchase-requisitions",
  requireAuth, requireRole(...OPERATIONS_ROLES, "warehouse_manager"),
  async (_req, res, next) => {
    try {
      const rows = await db.select().from(purchaseRequisitionsTable).orderBy(desc(purchaseRequisitionsTable.createdAt)).limit(500);
      // لو الاحتياج اتحوّل لأمر شراء، بنرجّع رقمه عشان التشغيل يتابعه.
      const ids = rows.map((r) => r.id);
      const links = ids.length
        ? await db
            .select({ requisitionId: purchaseOrderItemsTable.requisitionId, poId: purchaseOrdersTable.id, poNumber: purchaseOrdersTable.poNumber, poStatus: purchaseOrdersTable.status })
            .from(purchaseOrderItemsTable)
            .innerJoin(purchaseOrdersTable, eq(purchaseOrdersTable.id, purchaseOrderItemsTable.poId))
            .where(and(eq(purchaseOrderItemsTable.requisitionSource, "ops"), inArray(purchaseOrderItemsTable.requisitionId, ids)))
        : [];
      const byReq = new Map(links.map((l) => [l.requisitionId, l]));
      res.json(rows.map((r) => ({ ...r, poId: byReq.get(r.id)?.poId ?? null, poNumber: byReq.get(r.id)?.poNumber ?? null, poStatus: byReq.get(r.id)?.poStatus ?? null })));
    }
    catch (err) { next(err); }
  },
);

async function notifyProcurement(count: number, names: string[]) {
  await notifyRoles(["purchasing_manager", "buyer"], {
    type: "purchase_requisition_confirmed",
    title: count === 1 ? "احتياج شراء جديد من التشغيل" : `${count} احتياجات شراء جديدة من التشغيل`,
    body: names.slice(0, 3).join("، ") + (names.length > 3 ? ` و${names.length - 3} كمان` : "") + " — جاهزة لأمر شراء.",
    referenceType: "purchase_requisition",
  });
}

router.patch("/operations-control/purchase-requisitions/:id/confirm",
  requireAuth, requireRole(...OPERATIONS_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const [updated] = await db.update(purchaseRequisitionsTable).set({
        status: "confirmed_to_procurement", confirmedBy: req.user!.userId, confirmedAt: new Date(),
      }).where(and(eq(purchaseRequisitionsTable.id, id), eq(purchaseRequisitionsTable.status, "pending_operations"))).returning();
      if (!updated) { res.status(409).json({ error: { message: "الاحتياج غير موجود أو تم تأكيده مسبقًا" } }); return; }
      await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username,
        actionKey: "operations.purchaseRequisition.confirm", resourceType: "purchase_requisition", resourceId: id,
        afterData: updated, ipAddress: req.ip, userAgent: req.get("user-agent") });
      await notifyProcurement(1, [updated.materialName]).catch(() => undefined);
      res.json(updated);
    } catch (err) { next(err); }
  },
);

/** تأكيد مجموعة احتياجات مرة واحدة (بنفس شروط التأكيد الفردي)، وإشعار واحد للمشتريات. */
router.post("/operations-control/purchase-requisitions/confirm-bulk",
  requireAuth, requireRole(...OPERATIONS_ROLES),
  async (req, res, next) => {
    try {
      const { ids } = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200) }).parse(req.body ?? {});
      const updated = await db.update(purchaseRequisitionsTable).set({
        status: "confirmed_to_procurement", confirmedBy: req.user!.userId, confirmedAt: new Date(),
      }).where(and(inArray(purchaseRequisitionsTable.id, ids), eq(purchaseRequisitionsTable.status, "pending_operations"))).returning();
      for (const r of updated) {
        await writeAuditEvent({ actorUserId: req.user!.userId, actorName: req.user!.username,
          actionKey: "operations.purchaseRequisition.confirm", resourceType: "purchase_requisition", resourceId: r.id,
          afterData: r, reason: "bulk", ipAddress: req.ip, userAgent: req.get("user-agent") });
      }
      if (updated.length) await notifyProcurement(updated.length, updated.map((r) => r.materialName)).catch(() => undefined);
      res.json({ confirmed: updated.length, skipped: ids.length - updated.length });
    } catch (err) { next(err); }
  },
);

/** قايمة التحويلات بأسماء مقروءة (أمر الإنتاج والصنف). */
router.get("/operations-control/transfers",
  requireAuth, requireRole(...INTERNAL_ROLES),
  async (req, res, next) => {
    try {
      const status = typeof req.query.status === "string" && ["pending", "received"].includes(req.query.status) ? req.query.status : null;
      const rows = await db.select({
        id: operationTransfersTable.id,
        workflowOrderId: operationTransfersTable.workflowOrderId,
        orderNumber: productionWorkflowOrdersTable.orderNumber,
        productName: productionWorkflowOrdersTable.productName,
        direction: operationTransfersTable.direction,
        inventoryItemId: operationTransfersTable.inventoryItemId,
        itemName: inventoryItemsTable.name,
        warehouseId: operationTransfersTable.warehouseId,
        warehouseName: warehousesTable.name,
        itemCategory: inventoryItemsTable.category,
        quantity: operationTransfersTable.quantity,
        status: operationTransfersTable.status,
        notes: operationTransfersTable.notes,
        preparedAt: operationTransfersTable.preparedAt,
        receivedAt: operationTransfersTable.receivedAt,
      })
        .from(operationTransfersTable)
        .leftJoin(productionWorkflowOrdersTable, eq(productionWorkflowOrdersTable.id, operationTransfersTable.workflowOrderId))
        .leftJoin(inventoryItemsTable, eq(inventoryItemsTable.id, operationTransfersTable.inventoryItemId))
        .leftJoin(warehousesTable, eq(warehousesTable.id, operationTransfersTable.warehouseId))
        .where(status ? eq(operationTransfersTable.status, status) : undefined)
        .orderBy(desc(operationTransfersTable.preparedAt))
        .limit(200);
      res.json(rows);
    } catch (err) { next(err); }
  },
);

/** المخزن لازم يكون نشط ونوعه هو نوع مصدر الصنف (خامة ← خامات، وسيط ← تحت التشغيل) وفي نطاق المستخدم. بيرجّع نص المشكلة أو null. */
async function itemSourceKind(itemId: number | null | undefined) {
  const [item] = itemId ? await db.select({ category: inventoryItemsTable.category }).from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId)).limit(1) : [];
  return sourceKindOf(item?.category ?? "raw_material");
}

async function transferWarehouseProblem(warehouseId: number, itemId: number | null | undefined, role: string, userId: number): Promise<string | null> {
  const [w] = await db.select({ kind: warehousesTable.kind, active: warehousesTable.active }).from(warehousesTable).where(eq(warehousesTable.id, warehouseId)).limit(1);
  if (!w) return "المخزن غير موجود";
  const [item] = itemId ? await db.select({ category: inventoryItemsTable.category }).from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId)).limit(1) : [];
  const need = sourceKindOf(item?.category ?? "raw_material");
  if (w.kind !== need || !w.active) return need === "wip" ? "لازم يكون مخزن تحت تشغيل نشط" : "لازم يكون مخزن خامات نشط";
  if (!inScope(await warehouseScopeOf(role, userId), warehouseId)) return "المخزن خارج المخازن المسموحة لك";
  return null;
}

router.post("/operations-control/transfers",
  requireAuth, requireRole(...INTERNAL_ROLES),
  async (req, res, next) => {
    try {
      const data = operationTransferSchema.parse(req.body);
      if (!TRANSFER_CREATORS[data.direction as TransferDirection].includes(req.user!.role)) {
        res.status(403).json({ error: { message: "هذا الانتقال لا يبدأه دورك" } }); return;
      }
      if (data.warehouseId) {
        const problem = await transferWarehouseProblem(data.warehouseId, data.inventoryItemId, req.user!.role, req.user!.userId);
        if (problem) { res.status(400).json({ error: { code: "warehouse_invalid", message: problem } }); return; }
      }
      const [transfer] = await db.insert(operationTransfersTable).values({
        ...data, quantity: data.quantity, preparedBy: req.user!.userId,
      }).onConflictDoNothing().returning();
      if (!transfer) { res.status(409).json({ error: { message: "هذه الحركة مسجلة مسبقًا" } }); return; }
      res.status(201).json(transfer);
    } catch (err) { next(err); }
  },
);

router.patch("/operations-control/transfers/:id/receive",
  requireAuth, requireRole(...INTERNAL_ROLES),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const [transfer] = await db.select().from(operationTransfersTable).where(eq(operationTransfersTable.id, id)).limit(1);
      if (!transfer) { res.status(404).json({ error: { message: "حركة النقل غير موجودة" } }); return; }
      if (!(TRANSFER_RECEIVERS[transfer.direction as TransferDirection] ?? []).includes(req.user!.role)) {
        res.status(403).json({ error: { message: "هذا الانتقال لا يستلمه دورك" } }); return;
      }
      // W3: المخزن اللي بيتحرك عليه الاستلام. الصرف بيستخدم مخزن التحويل (الصفوف القديمة من غير مخزن بتفضل على السلوك القديم).
      // الرجوع للمخزن بياخد المخزن من الطلب، وإلا من التحويل، وإلا مخزن الخامات الافتراضي، وإلا بيطلب اختيار.
      const bodyWh = z.object({ warehouseId: z.number().int().positive().optional() }).safeParse(req.body ?? {});
      if (!bodyWh.success) { res.status(400).json({ error: { message: "المخزن غير صالح" } }); return; }
      let moveWarehouse: number | null = transfer.warehouseId ?? null;
      if (stockEffectOf(transfer.direction) === "in" && transfer.inventoryItemId) {
        moveWarehouse = bodyWh.data.warehouseId ?? moveWarehouse ?? (await defaultWarehouseOfKind(await itemSourceKind(transfer.inventoryItemId)));
        if (!moveWarehouse) { res.status(400).json({ error: { code: "warehouse_required", message: "اختار المخزن اللي هترجّع له الخامة" } }); return; }
      }
      if (moveWarehouse && stockEffectOf(transfer.direction)) {
        const problem = await transferWarehouseProblem(moveWarehouse, transfer.inventoryItemId, req.user!.role, req.user!.userId);
        if (problem) { res.status(400).json({ error: { code: "warehouse_invalid", message: problem } }); return; }
      }
       const updated = await db.transaction(async (tx) => {
         const [received] = await tx.update(operationTransfersTable).set({
           status: "received", receivedBy: req.user!.userId, receivedAt: new Date(), warehouseId: moveWarehouse,
         }).where(and(eq(operationTransfersTable.id, id), eq(operationTransfersTable.status, "pending"))).returning();
         if (!received) return undefined;
         const effect = stockEffectOf(received.direction);
         if (received.inventoryItemId && effect) {
           if (effect === "out") {
             // الخامة المحجوزة لخطة معتمدة بتتصرف من حجزها (من غير ما نحجز تاني ولا نسيب حجز يتيم).
             const [order] = await tx.select({ salesOrderId: productionWorkflowOrdersTable.salesOrderId }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, received.workflowOrderId)).limit(1);
             await consumePlanReservation(tx, { salesOrderId: order?.salesOrderId ?? null, inventoryItemId: received.inventoryItemId, qty: received.quantity });
           }
           // U7: التكلفة من متوسط تكلفة الصنف (بدقة 4 خانات) لو معروف، وإلا من سعر الوحدة المرجعي
           const [costRow] = await tx.select({ unitPrice: inventoryItemsTable.unitPrice, avgCost: inventoryItemsTable.avgCost }).from(inventoryItemsTable).where(eq(inventoryItemsTable.id, received.inventoryItemId)).limit(1);
           const costItem = { unitPrice: costRow && Number(costRow.avgCost) > 0 ? String(costRow.avgCost) : costRow?.unitPrice ?? null };
           const cost = transferCostAmount(received.direction, received.quantity, costItem.unitPrice);
           if (cost !== null) {
             // تكلفة الخامة بتتسجل تلقائي على أمر الإنتاج (والرجوع للمخزن بيقلّلها).
             await tx.insert(productionCostEntriesTable).values({
               workflowOrderId: received.workflowOrderId, costType: "material", amount: String(cost), quantity: received.quantity,
               unitRate: costItem.unitPrice, sourceType: "stock_movement", sourceId: received.id,
               note: `تحويل تشغيلي #${received.id}`, status: "approved", createdBy: req.user!.userId,
             });
           }
           await applyStockMovement(tx, {
             inventoryItemId: received.inventoryItemId, movementType: effect,
             warehouseId: received.warehouseId ?? undefined,
             qty: received.quantity, referenceType: "production",
             referenceId: received.workflowOrderId,
             notes: `${effect === "out" ? "خصم بعد استلام" : "إضافة بعد استلام"} تحويل تشغيلي #${received.id}`,
           });
         }
         return received;
       });
      if (!updated) { res.status(409).json({ error: { message: "تم استلام الحركة مسبقًا" } }); return; }
      res.json(updated);
    } catch (err) { next(err); }
  },
);

router.get("/operations-control/orders/:id/events",
  requireAuth, requireRole(...INTERNAL_ROLES),
  async (req, res, next) => {
    try { res.json(await db.select().from(workflowEventsTable).where(eq(workflowEventsTable.workflowOrderId, Number(req.params.id))).orderBy(workflowEventsTable.createdAt)); }
    catch (err) { next(err); }
  },
);

router.get("/operations-control/orders/:id/customer-status",
  requireAuth,
  async (req, res, next) => {
    try {
      const rows = await db.select({
        customerStatus: workflowEventsTable.customerStatus,
        createdAt: workflowEventsTable.createdAt,
      }).from(workflowEventsTable)
        .where(and(eq(workflowEventsTable.workflowOrderId, Number(req.params.id)), sql`${workflowEventsTable.customerStatus} is not null`))
        .orderBy(workflowEventsTable.createdAt);
      res.json(rows);
    } catch (err) { next(err); }
  },
);

export default router;