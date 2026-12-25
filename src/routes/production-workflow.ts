/** @format */
/**
 * Production Workflow Routes — نظام دورة الإنتاج المتكاملة
 *
 * الإصلاحات المطبّقة:
 *  ✅ جميع الـ handlers مغلّفة بـ try/catch + next(err)
 *  ✅ generateWorkflowOrderNumber داخل transaction مع advisory lock (انتهت race condition)
 *  ✅ warehouse-action: تحديث الحالة داخل نفس transaction الخصم من المخزون
 *  ✅ deliver: تحديث الحالة داخل نفس transaction إضافة المخزون
 */

import { ACCESS } from "../lib/accessRegistry";
import { routingForRecipe } from "../lib/routingResolve";
import { QUALITY_DECIDE_ROLES, checkQualityDone } from "../lib/productionQualityCore";
import { z } from "zod";
import { Router, Request, Response, NextFunction } from "express";
import { eq, desc, sql, and, inArray, notInArray } from "drizzle-orm";
import { db } from "../db";
import {
  productionWorkflowOrdersTable,
  createWorkflowOrderSchema,
  createInternalOrderSchema,
  lengthMSchema,
  receiveOrderSchema,
  changeNeededBySchema,
  warehouseWorkflowActionSchema,
  qualityDoneSchema,
  deliverProductSchema,
  cancelWorkflowOrderSchema,
  stockMovementsTable,
  operationTransfersTable,
  productionLifecycleAdjustmentsTable,
  inventoryItemsTable,
  productionBatchesTable,
} from "../db/schema";
import { nextPhase0Number } from "../lib/phase0";
import {
  requireAuth,
  requireRole,
  requirePermission,
} from "../middleware/auth";
import { parseIdParam } from "../lib/validate";
import { notifyRole, notifyUser, notifyRoles } from "../lib/notifications";
import { notifyPortalCustomer } from "../lib/portalNotifications";
import { sendCustomerAlert } from "../lib/otpDelivery";
import { logger } from "../lib/logger";
import { applyStockMovement } from "../lib/stock";
import { freezeOrderExplosion } from "../lib/bomGraph";
import { computeRequiredMaterialsForOrder, lengthRequirementError, LENGTH_REQUIRED_MESSAGE } from "../lib/materials";
import { PERMISSIONS } from "../lib/permissions";
import { assertProductionTransition } from "../domain/production-status";
import { checkMaterialsDecision } from "../lib/warehouseDecisionCore";
import { SOURCE_MESSAGES, pickSource, suggestSource, visibleCandidates } from "../lib/productionSourceCore";
import { rawCandidates } from "../lib/productionSources";
import { warehouseScopeOf } from "../lib/warehouseScope";
import { inScope } from "../lib/warehouseAccess";
import { assessReceipt } from "../lib/executionLinkCore";
import { assertBatchesReadyForCompletion } from "../lib/orderBatchGate";
import { loadSettingValues } from "../lib/settingsStore";
import { deliveryTolerancePct, materialVarianceTolerancePct } from "../domain/settings-registry";
import { computeMaterialVariance, varianceSummary, type FrozenMaterial } from "../lib/materialVarianceCore";
import { FINISHED_WORKFLOW_STATUSES } from "../lib/cancellation";
import { BOM_COST_ROLES } from "../lib/bomExplosionCore";
import { wipInventoryItemForRecipe, wipSuggestionsFor } from "../lib/wipItems";
import { PARENT_LINK_MESSAGES, WIP_ORDER_DONE_STATUSES, netWipNeed, parentLinkError } from "../lib/wipNettingCore";
import { isCustomerCancelled, lateCancelDeliveryViolation, lateCancelStockNote } from "../lib/cancellation";
import { ORDER_CREATE_ROLES, WIP_ITEM_TYPE, WIP_ORDER_CREATE_ROLES, checkInternalOrder, checkOrderCreate, customerSellableItemType, deliveryTypeAllowed } from "../lib/orderIntakeCore";
import {
  buildProductionOrderSnapshot,
  hashProductionSnapshot,
} from "../domain/production-lifecycle";
import { writeAuditEvent } from "../lib/governance";
import { recordProductionTransitionEvent } from "../lib/production-lifecycle";
import { maskProductionWorkflowPayload } from "../lib/fieldMasking";
import {
  notificationsTable,
  qualityRecordsTable,
  systemUsersTable,
  bomRecipesTable,
} from "../db/schema";

const router = Router();

// Apply the PII boundary at serialization time for every endpoint in this
// router, including dashboard/detail responses and mutation responses.
router.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) =>
    originalJson(maskProductionWorkflowPayload(body, req.user?.role ?? ""))) as typeof res.json;
  next();
});

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Phase 0: business numbering is serialized by a locked database sequence row.
/** ترقيم الأوامر الداخلية للمنتجات الوسيطة (WPO-) منفصل عن أوامر العميل (PO-). */
export async function generateInternalOrderNumber(tx: Transaction): Promise<string> {
  // الهجرة 0121 بتزرع التسلسل، وده تأمين لو اتأخرت: نفس الصف بنفس القيم ومفيش أثر لو موجود
  await tx.execute(sql`insert into phase0_number_sequences (sequence_key, prefix, next_value, padding) values ('wip_production_order', 'WPO-', 1, 6) on conflict (sequence_key) do nothing`);
  return nextPhase0Number(tx, "wip_production_order");
}

export async function generateWorkflowOrderNumber(
  tx: Transaction,
): Promise<string> {
  return nextPhase0Number(tx, "production_order");
}

async function lockWorkflowOrder(tx: Transaction, id: number) {
  const [order] = await tx
    .select()
    .from(productionWorkflowOrdersTable)
    .where(eq(productionWorkflowOrdersTable.id, id))
    .for("update")
    .limit(1);
  return order;
}

async function auditWorkflowTransition(
  tx: Transaction,
  user: { userId: number; username: string },
  before: typeof productionWorkflowOrdersTable.$inferSelect,
  after: typeof productionWorkflowOrdersTable.$inferSelect,
  actionKey: string,
  reason?: string | null,
) {
  if (before.workflowStatus === after.workflowStatus) return;
  await writeAuditEvent({
    executor: tx,
    actorUserId: user.userId,
    actorName: user.username,
    actionKey,
    resourceType: "production_workflow_order",
    resourceId: after.id,
    beforeData: {
      workflowStatus: before.workflowStatus,
      orderNumber: before.orderNumber,
    },
    afterData: {
      workflowStatus: after.workflowStatus,
      orderNumber: after.orderNumber,
    },
    reason: reason ?? null,
  });
  await recordProductionTransitionEvent(tx, {
    workflowOrderId: after.id,
    revision: after.lifecycleRevision,
    fromStatus: before.workflowStatus,
    toStatus: after.workflowStatus,
    actionKey,
    actorUserId: user.userId,
    actorName: user.username,
    reason,
  });
}

function workflowStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    new: "جديد",
    awaiting_operations_claim: "في انتظار استلام مدير التشغيل",
    claimed: "تم استلامه من مدير التشغيل",
    pending_supervisor: "في انتظار مشرف الإنتاج",
    materials_requested: "تم طلب المواد الخام",
    materials_approved: "المواد موافق عليها",
    materials_partial: "موافقة جزئية على المواد",
    materials_rejected: "المواد مرفوضة",
    in_production: "قيد التنفيذ",
    quality_check: "فحص الجودة",
    completed: "مكتمل",
    delivery_pending_customer: "بانتظار تأكيد الاتش آر للتسليم للعميل",
    delivery_pending_warehouse: "بانتظار استلام المخزن",
    delivered_customer: "تم التسليم للعميل",
    delivered_warehouse: "تم التسليم للمخزن",
    cancelled: "ملغي",
  };
  return labels[status] ?? status;
}

function priorityLabel(p: string): string {
  return (
    (
      {
        urgent: "⚡ عاجل جداً",
        high: "🔴 مرتفع",
        normal: "🟡 عادي",
        low: "🟢 منخفض",
      } as Record<string, string>
    )[p] ?? p
  );
}

async function notifyPortalWorkflowStatus(
  order: typeof productionWorkflowOrdersTable.$inferSelect,
  payload: {
    type: string;
    title: string;
    body: string;
  },
) {
  if (!order.portalCustomerId) return;
  await notifyPortalCustomer(order.portalCustomerId, {
    ...payload,
    memberId: order.submittedByMemberId,
    referenceType: "production_workflow",
    referenceId: order.id,
  });
}

function sendPortalCriticalAlert(
  order: typeof productionWorkflowOrdersTable.$inferSelect,
  message: string,
  event: string,
) {
  if (!order.portalCustomerId || !order.customerPhone) return;
  void sendCustomerAlert({
    channel: "phone",
    destination: order.customerPhone,
    message,
    event,
  }).catch((error) => {
    logger.error("Failed to send portal workflow alert", {
      error: error instanceof Error ? error.message : String(error),
      workflowOrderId: order.id,
      event,
    });
  });
}

// ✅ إخفاء بيانات العميل عن الأدوار اللي مفروض تشوف بيانات المنتج بس (مدير الإنتاج، المشرف،
// مدير المخازن، مراقب الجودة) — الاتش آر والمدير الكامل/مدير عام بس يشوفوا بيانات العميل
const CUSTOMER_INFO_ALLOWED_ROLES = new Set([
  "hr",
  "hr_manager",
  "executive_manager",
  "operations_manager",
  "sales_manager",
  "online_seller",
  "offline_seller",
  "chairman",
]);
function stripCustomerInfoIfNotAllowed<T extends Record<string, any>>(
  order: T,
  role: string,
): T {
  if (CUSTOMER_INFO_ALLOWED_ROLES.has(role)) return order;
  const { customerName, customerPhone, customerEmail, ...rest } = order;
  return rest as T;
}

// GET /production-workflow/dashboard
router.get(
  "/production-workflow/dashboard",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user!;
      let orders: (typeof productionWorkflowOrdersTable.$inferSelect)[];

      if (user.role === "supervisor") {
        orders = await db
          .select()
          .from(productionWorkflowOrdersTable)
          .where(eq(productionWorkflowOrdersTable.supervisorId, user.userId))
          .orderBy(desc(productionWorkflowOrdersTable.createdAt));
      } else {
        orders = await db
          .select()
          .from(productionWorkflowOrdersTable)
          .orderBy(desc(productionWorkflowOrdersTable.createdAt));
      }

      const stats = {
        total: orders.length,
        new: orders.filter((o) => o.workflowStatus === "new").length,
        awaiting_operations_claim: orders.filter(
          (o) => o.workflowStatus === "awaiting_operations_claim",
        ).length,
        claimed: orders.filter((o) => o.workflowStatus === "claimed").length,
        pending_supervisor: orders.filter(
          (o) => o.workflowStatus === "pending_supervisor",
        ).length,
        materials_requested: orders.filter(
          (o) => o.workflowStatus === "materials_requested",
        ).length,
        materials_approved: orders.filter((o) =>
          ["materials_approved", "materials_partial"].includes(
            o.workflowStatus,
          ),
        ).length,
        materials_rejected: orders.filter(
          (o) => o.workflowStatus === "materials_rejected",
        ).length,
        in_production: orders.filter(
          (o) => o.workflowStatus === "in_production",
        ).length,
        quality_check: orders.filter(
          (o) => o.workflowStatus === "quality_check",
        ).length,
        completed: orders.filter((o) => o.workflowStatus === "completed")
          .length,
        delivered: orders.filter((o) =>
          ["delivered_customer", "delivered_warehouse"].includes(
            o.workflowStatus,
          ),
        ).length,
        cancelled: orders.filter((o) => o.workflowStatus === "cancelled")
          .length,
      };

      let roleSpecific: Record<string, number> = {};
      if (user.role === "supervisor") {
        roleSpecific.awaiting_acceptance = orders.filter(
          (o) =>
            o.workflowStatus === "pending_supervisor" &&
            o.supervisorId === user.userId,
        ).length;
        roleSpecific.need_materials_request = orders.filter(
          (o) =>
            ["materials_approved", "materials_partial"].includes(
              o.workflowStatus,
            ) && o.supervisorId === user.userId,
        ).length;
      } else if (user.role === "warehouse_manager") {
        roleSpecific.awaiting_warehouse_decision = orders.filter(
          (o) => o.workflowStatus === "materials_requested",
        ).length;
        roleSpecific.awaiting_delivery = orders.filter(
          (o) => o.workflowStatus === "completed",
        ).length;
      }

      res.json({ stats, roleSpecific, recentOrders: orders.slice(0, 10) });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow
router.get(
  "/production-workflow",
  requireAuth,
  requireRole(...ACCESS.productionWorkflowRead),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user!;
      const { status } = req.query as { status?: string };
      let orders: (typeof productionWorkflowOrdersTable.$inferSelect)[];

      if (user.role === "supervisor") {
        const all = await db
          .select()
          .from(productionWorkflowOrdersTable)
          .orderBy(desc(productionWorkflowOrdersTable.createdAt));
        orders = all.filter(
          (o) =>
            o.supervisorId === user.userId ||
            o.workflowStatus === "pending_supervisor",
        );
      } else {
        orders = await db
          .select()
          .from(productionWorkflowOrdersTable)
          .orderBy(desc(productionWorkflowOrdersTable.createdAt));
      }

      if (status) orders = orders.filter((o) => o.workflowStatus === status);

      res.json({
        data: orders.map((o) => stripCustomerInfoIfNotAllowed(o, user.role)),
        stats: {
          total: orders.length,
          byStatus: Object.fromEntries(
            [
              "new",
              "awaiting_operations_claim",
              "claimed",
              "pending_supervisor",
              "materials_requested",
              "materials_approved",
              "materials_partial",
              "materials_rejected",
              "in_production",
              "quality_check",
              "completed",
              "delivered_customer",
              "delivered_warehouse",
              "cancelled",
            ].map((s) => [
              s,
              orders.filter((o) => o.workflowStatus === s).length,
            ]),
          ),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow/team-options — قوائم المشرفين ومراقبي الجودة الحقيقيين (بأسمائهم من حساباتهم)
// + عدد الأوامر الجارية عند كل واحد فيهم، عشان مدير الإنتاج يوزّع الشغل بتوازن
// ✅ إصلاح: لازم يتسجل قبل "/production-workflow/:id" — وإلا Express كان بيفسّر
// "team-options" على إنها قيمة لـ :id ويدخل على الـ handler الغلط (بيرفضها كـ id مش صحيح)
// فمكانش بيوصل لهنا خالص، ومكانت بترجع قوائم فاضية حتى مع وجود مشرفين/مراقبي جودة فعليين.
router.get(
  "/production-workflow/team-options",
  requireAuth,
  requireRole(
    "production_manager",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const ACTIVE_STATUSES = [
        "materials_requested",
        "materials_approved",
        "materials_partial",
        "in_production",
        "quality_check",
      ];

      const [supervisors, qualityControllers, allOrders] = await Promise.all([
        db
          .select({
            id: systemUsersTable.id,
            fullName: systemUsersTable.fullName,
          })
          .from(systemUsersTable)
          .where(eq(systemUsersTable.role, "supervisor")),
        db
          .select({
            id: systemUsersTable.id,
            fullName: systemUsersTable.fullName,
          })
          .from(systemUsersTable)
          .where(eq(systemUsersTable.role, "production_quality_controller")),
        db
          .select({
            supervisorId: productionWorkflowOrdersTable.supervisorId,
            qualityControllerUserId:
              productionWorkflowOrdersTable.qualityControllerUserId,
            workflowStatus: productionWorkflowOrdersTable.workflowStatus,
          })
          .from(productionWorkflowOrdersTable),
      ]);

      const activeOrders = allOrders.filter((o) =>
        ACTIVE_STATUSES.includes(o.workflowStatus),
      );
      const countFor = (
        userId: number,
        field: "supervisorId" | "qualityControllerUserId",
      ) => activeOrders.filter((o) => o[field] === userId).length;

      res.json({
        supervisors: supervisors.map((s) => ({
          ...s,
          activeCount: countFor(s.id, "supervisorId"),
        })),
        qualityControllers: qualityControllers.map((q) => ({
          ...q,
          activeCount: countFor(q.id, "qualityControllerUserId"),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow/quality-records
// ✅ إضافة: كانت بيانات الفحص (عينة، عيوب، قائمة فحص، تقييم أداء) بتتسجل في كل
// مرة مراقب جودة يخلّص فحص، لكن مفيش أي endpoint كان بيقرأها تاني — بيانات
// "اكتب بس" من غير ما تتعرض في أي تقرير أو صفحة خالص.
// ✅ لازم تتسجل هنا (قبل "/production-workflow/:id") وإلا Express هيفسّرها كـ :id غلط.
router.get(
  "/production-workflow/quality-records",
  requireAuth,
  requireRole(...PERMISSIONS.quality.view),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const records = await db
        .select()
        .from(qualityRecordsTable)
        .orderBy(desc(qualityRecordsTable.createdAt));
      res.json({ data: records });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow/recipes — وصفات التصنيع النشطة لشاشة إنشاء أمر إنتاج.
// أدوار الإنشاء (مثل المدير التنفيذي) مش كلها عندها صلاحية قراءة /bom، فده مسار خفيف (اسم وكود بس).
// ?kind=wip بيرجّع وصفات المنتجات الوسيطة بس (لأمر داخلي)؛ الافتراضي وصفات المنتجات اللي بتتباع للعميل (من غير الوسيط).
// لازم يتسجل قبل "/production-workflow/:id".
router.get(
  "/production-workflow/recipes",
  requireAuth,
  requireRole("hr", "hr_manager", "sales_manager", "executive_manager", "chairman", "production_manager", "operations_manager"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const wip = req.query.kind === "wip";
      if (wip && !(WIP_ORDER_CREATE_ROLES as readonly string[]).includes(req.user!.role)) {
        res.status(403).json({ error: { message: "غير مسموح" } });
        return;
      }
      const isWip = sql`exists (select 1 from foundation_items fi where fi.id = ${bomRecipesTable.foundationItemId} and fi.item_type = ${WIP_ITEM_TYPE})`;
      const recipes = await db
        .select({ id: bomRecipesTable.id, productName: bomRecipesTable.productName, productCode: bomRecipesTable.productCode })
        .from(bomRecipesTable)
        .where(and(eq(bomRecipesTable.isActive, true), wip ? isWip : sql`not ${isWip}`))
        .orderBy(bomRecipesTable.productName);
      res.json({ data: recipes });
    } catch (err) {
      next(err);
    }
  },
);

// POST /production-workflow/internal — أمر إنتاج داخلي لمنتج وسيط (تحت التشغيل) (W6).
// من غير عميل ولا أمر بيع، بيتسلّم للمخزن بس، ووصفته لازم تكون لصنف «وسيط» في البيانات الأساسية.
router.post(
  "/production-workflow/internal",
  requireAuth,
  requireRole(...WIP_ORDER_CREATE_ROLES),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = createInternalOrderSchema.parse(req.body);
      const user = req.user!;
      const intake = checkInternalOrder(data);
      if (!intake.ok) {
        res.status(400).json({ error: { code: intake.code, message: intake.message } });
        return;
      }
      const [recipe] = await db.select().from(bomRecipesTable).where(eq(bomRecipesTable.id, data.bomRecipeId)).limit(1);
      if (!recipe || !recipe.isActive) {
        res.status(400).json({ error: { code: "RECIPE_NOT_FOUND", message: "وصفة التصنيع المختارة غير موجودة" } });
        return;
      }
      const itemRow = recipe.foundationItemId
        ? (await db.execute(sql`select item_type as "itemType" from foundation_items where id = ${recipe.foundationItemId}`)).rows[0] as { itemType: string } | undefined
        : undefined;
      if (itemRow?.itemType !== WIP_ITEM_TYPE) {
        res.status(400).json({ error: { code: "RECIPE_NOT_WIP", message: "الأمر الداخلي للمنتجات الوسيطة (تحت التشغيل) بس. منتج العميل بيتعمل له أمر من طلب العميل." } });
        return;
      }
      // ADR 0068: وصفة فيها مكوّن بالمتر (زي السلك) = الطول إجباري على الأمر
      const lengthErr = await lengthRequirementError(recipe.id, data.lengthM);
      if (lengthErr) {
        res.status(400).json({ error: { code: "LENGTH_REQUIRED", message: lengthErr } });
        return;
      }
      const routingForOrder = await routingForRecipe(recipe.id);
      const order = await db.transaction(async (tx) => {
        // ADR 0072: الأمر الأصل (لو اتحدد) لازم يكون موجود ومفتوح. قفل مشاركة عشان ماحدش يلغيه بين الفحص والإدخال.
        if (data.forOrderId) {
          const [parent] = await tx
            .select({ id: productionWorkflowOrdersTable.id, status: productionWorkflowOrdersTable.workflowStatus })
            .from(productionWorkflowOrdersTable)
            .where(eq(productionWorkflowOrdersTable.id, data.forOrderId))
            .for("share")
            .limit(1);
          const bad = parentLinkError(parent ? { id: parent.id, status: parent.status } : null);
          if (bad) throw Object.assign(new Error(PARENT_LINK_MESSAGES[bad]), { status: 409, code: bad });
        }
        // صنف المخزون بفئة «وسيط» لازم يكون موجود قبل الإنتاج عشان الناتج يدخل مخزن تحت التشغيل
        await wipInventoryItemForRecipe(tx, recipe.id);
        const orderNumber = await generateInternalOrderNumber(tx);
        // ADR 0069: لقطة مجمّدة لتفكيك الأمر (خامات بالطول والهالك) + تكلفته بالقروش، في نفس المعاملة
        const frozen = await freezeOrderExplosion(tx, recipe.id, Number(data.qty), data.lengthM ? Number(data.lengthM) : null);
        const snapshot = buildProductionOrderSnapshot({
          productName: recipe.productName,
          bomRecipeId: recipe.id,
          qty: data.qty,
          unit: data.unit,
          neededBy: data.neededBy,
          priority: data.priority,
          customerRequirement: { internal: "wip" },
          bom: { ...recipe, frozenExplosion: frozen.snapshot },
          routing: routingForOrder,
        });
        const [inserted] = await tx
          .insert(productionWorkflowOrdersTable)
          .values({
            orderNumber,
            workflowStatus: "awaiting_operations_claim",
            orderKind: "internal_wip",
            // النوع المسموح في قيد القاعدة (0056). كونه أمر داخلي بيتحدد من order_kind مش من نوع المصدر.
            canonicalSourceType: "direct_workflow",
            canonicalSourceRevision: 1,
            sourceReference: orderNumber,
            productSnapshot: snapshot.product,
            bomSnapshot: snapshot.product.bom,
            routingSnapshot: snapshot.product.routing,
            customerRequirementSnapshot: snapshot.customerRequirement,
            quantitySnapshot: snapshot.quantity,
            dueDateSnapshot: snapshot.dueDate,
            prioritySnapshot: snapshot.priority,
            snapshotHash: hashProductionSnapshot(snapshot),
            productName: recipe.productName,
            qty: data.qty,
            lengthM: data.lengthM ?? null,
            frozenCostPiasters: frozen.costPiasters,
            unit: data.unit,
            bomRecipeId: recipe.id,
            parentOrderId: data.forOrderId ?? null,
            customerName: "إنتاج داخلي (تحت التشغيل)",
            orderSource: "direct",
            priority: data.priority,
            neededBy: data.neededBy,
            notes: data.notes ?? null,
            createdById: user.userId,
            createdByName: user.username,
            createdByKind: "staff",
          })
          .returning();
        await writeAuditEvent({
          executor: tx,
          actorUserId: user.userId,
          actorName: user.username,
          actionKey: "production_workflow.create_internal_wip",
          resourceType: "production_workflow_order",
          resourceId: inserted.id,
          beforeData: null,
          afterData: { workflowStatus: inserted.workflowStatus, orderNumber: inserted.orderNumber, orderKind: "internal_wip", parentOrderId: inserted.parentOrderId },
        });
        await recordProductionTransitionEvent(tx, {
          workflowOrderId: inserted.id,
          revision: inserted.lifecycleRevision,
          fromStatus: null,
          toStatus: inserted.workflowStatus,
          actionKey: "production_workflow.create_internal_wip",
          actorUserId: user.userId,
          actorName: user.username,
          source: "api",
          metadata: { sourceType: "direct_workflow", orderKind: "internal_wip" },
        });
        return inserted;
      });
      await notifyRole("operations_manager", {
        type: "operations_line_awaiting_claim",
        title: `أمر إنتاج داخلي (منتج وسيط) ينتظر استلام مدير التشغيل — ${priorityLabel(data.priority)}`,
        body: `أمر داخلي "${recipe.productName}" (${data.qty} ${data.unit}) — رقم ${order.orderNumber}. بيتسلّم للمخزن (تحت التشغيل).`,
        referenceType: "production_workflow",
        referenceId: order.id,
      });
      res.status(201).json({ message: `تم إنشاء أمر الإنتاج الداخلي رقم ${order.orderNumber} بنجاح.`, data: order });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow/:id
router.get(
  "/production-workflow/:id",
  requireAuth,
  // نفس أدوار القايمة بالظبط: كان مدير التحكم (production_controller) بيشوف الأمر في القايمة ويتحجب عن تفاصيله.
  requireRole(...ACCESS.productionWorkflowRead),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const [order] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!order) {
        res.status(404).json({ error: { message: "أمر الإنتاج غير موجود" } });
        return;
      }
      const children = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.parentWorkflowOrderId, id));
      res.json({
        data: stripCustomerInfoIfNotAllowed(order, req.user!.role),
        children: children.map((child) =>
          stripCustomerInfoIfNotAllowed(child, req.user!.role),
        ),
      });
    } catch (err) {
      next(err);
    }
  },
);

// POST /production-workflow
// ✅ نقطة الدخول الوحيدة للنظام: الاتش آر فقط (أو المدير الكامل كنسخة احتياطية)
router.post(
  "/production-workflow",
  requireAuth,
  requireRole(...ORDER_CREATE_ROLES),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = createWorkflowOrderSchema.parse(req.body);
      const user = req.user!;

      // ✅ فحص الحدود: اسم العميل والكمية وتاريخ التسليم (مش في الماضي) والموبايل
      const intake = checkOrderCreate(data);
      if (!intake.ok) {
        res.status(400).json({ error: { code: intake.code, message: intake.message } });
        return;
      }

      // ✅ لازم يكون مربوط بوصفة تصنيع حقيقية — واسم المنتج يُشتق منها دايمًا، مش من إدخال المستخدم
      if (!data.bomRecipeId) {
        res.status(400).json({
          error: {
            code: "RECIPE_REQUIRED",
            message: "لازم تختار منتج له وصفة تصنيع محفوظة",
          },
        });
        return;
      }
      const [recipe] = await db
        .select()
        .from(bomRecipesTable)
        .where(eq(bomRecipesTable.id, data.bomRecipeId))
        .limit(1);
      if (!recipe) {
        res.status(400).json({
          error: {
            code: "RECIPE_NOT_FOUND",
            message: "وصفة التصنيع المختارة غير موجودة",
          },
        });
        return;
      }

      const recipeItem = recipe.foundationItemId
        ? (await db.execute(sql`select item_type as "itemType" from foundation_items where id = ${recipe.foundationItemId}`)).rows[0] as { itemType: string } | undefined
        : undefined;
      if (!customerSellableItemType(recipeItem?.itemType)) {
        res.status(400).json({ error: { code: "RECIPE_NOT_FOR_CUSTOMER", message: "ده منتج وسيط (تحت التشغيل) ومابيتباعش للعميل. اعمل له أمر إنتاج داخلي." } });
        return;
      }

      // ADR 0068: وصفة فيها مكوّن بالمتر (زي السلك) = الطول إجباري على الأمر
      const lengthErr = await lengthRequirementError(recipe.id, data.lengthM);
      if (lengthErr) {
        res.status(400).json({ error: { code: "LENGTH_REQUIRED", message: lengthErr } });
        return;
      }
      const routingForOrder = await routingForRecipe(recipe.id);
      // ✅ إنشاء الرقم + الصف في transaction واحدة مع advisory lock
      const order = await db.transaction(async (tx) => {
        const orderNumber = await generateWorkflowOrderNumber(tx);
        // ADR 0069: لقطة مجمّدة لتفكيك الأمر (خامات بالطول والهالك) + تكلفته بالقروش، في نفس المعاملة
        const frozen = await freezeOrderExplosion(tx, recipe.id, Number(data.qty), data.lengthM ? Number(data.lengthM) : null);
        const snapshot = buildProductionOrderSnapshot({
          productName: recipe.productName,
          bomRecipeId: recipe.id,
          qty: data.qty,
          unit: data.unit,
          neededBy: data.neededBy,
          priority: data.priority,
          customerRequirement: {
            salesOrderId: data.salesOrderId ?? null,
            salesOrderRef: data.salesOrderRef ?? null,
            customerName: data.customerName,
            customerPhone: data.customerPhone ?? null,
            customerEmail: data.customerEmail || null,
            orderDetails: data.orderDetails ?? null,
          },
          bom: { ...recipe, frozenExplosion: frozen.snapshot },
          routing: routingForOrder,
        });
        const [inserted] = await tx
          .insert(productionWorkflowOrdersTable)
          .values({
            orderNumber,
            workflowStatus: "awaiting_operations_claim",
            canonicalSourceType: "direct_workflow",
            canonicalSourceRevision: 1,
            sourceReference: orderNumber,
            productSnapshot: snapshot.product,
            bomSnapshot: snapshot.product.bom,
            routingSnapshot: snapshot.product.routing,
            customerRequirementSnapshot: snapshot.customerRequirement,
            quantitySnapshot: snapshot.quantity,
            dueDateSnapshot: snapshot.dueDate,
            prioritySnapshot: snapshot.priority,
            snapshotHash: hashProductionSnapshot(snapshot),
            productName: recipe.productName,
            qty: data.qty,
            lengthM: data.lengthM ?? null,
            frozenCostPiasters: frozen.costPiasters,
            unit: data.unit,
            bomRecipeId: data.bomRecipeId,
            salesOrderId: data.salesOrderId ?? null,
            salesOrderRef: data.salesOrderRef ?? null,
            customerName: data.customerName,
            customerPhone: data.customerPhone ?? null,
            customerEmail: data.customerEmail || null,
            orderSource: data.orderSource,
            orderDetails: data.orderDetails ?? null,
            priority: data.priority,
            neededBy: data.neededBy,
            notes: data.notes ?? null,
            createdById: user.userId,
            createdByName: user.username,
          })
          .returning();
        await writeAuditEvent({
          executor: tx,
          actorUserId: user.userId,
          actorName: user.username,
          actionKey: "production_workflow.create",
          resourceType: "production_workflow_order",
          resourceId: inserted.id,
          beforeData: null,
          afterData: {
            workflowStatus: inserted.workflowStatus,
            orderNumber: inserted.orderNumber,
          },
        });
        await recordProductionTransitionEvent(tx, {
          workflowOrderId: inserted.id,
          revision: inserted.lifecycleRevision,
          fromStatus: null,
          toStatus: inserted.workflowStatus,
          actionKey: "production_workflow.create",
          actorUserId: user.userId,
          actorName: user.username,
          source: "api",
          metadata: { sourceType: "direct_workflow" },
        });
        return inserted;
      });

      const pLabel = priorityLabel(data.priority);

       // Phase 4: the first handoff is the Operations Manager gate. The
       // production manager is notified only after the claim and receive step.
       await notifyRole("operations_manager", {
         type: "operations_line_awaiting_claim",
         title: `أمر إنتاج جديد ينتظر استلام مدير التشغيل — ${pLabel}`,
         body: `أمر إنتاج جديد "${recipe.productName}" (${data.qty} ${data.unit}) — رقم ${order.orderNumber}. في انتظار استلام مدير التشغيل.`,
        referenceType: "production_workflow",
        referenceId: order.id,
      });

      await notifyRole("chairman", {
        type: "workflow_new_order",
        title: `أمر إنتاج جديد — ${pLabel}`,
        body: `تم إنشاء أمر إنتاج "${recipe.productName}" رقم ${order.orderNumber} بواسطة "${user.username}".`,
        referenceType: "production_workflow",
        referenceId: order.id,
      });

      res.status(201).json({
        message: `تم إنشاء أمر الإنتاج رقم ${order.orderNumber} بنجاح.`,
        data: order,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/needed-by — تعديل تاريخ التسليم (لصاحبه فقط، وينبّه كل من مرّ على الطلب)
router.patch(
  "/production-workflow/:id/needed-by",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = changeNeededBySchema.parse(req.body);
      const user = req.user!;

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "أمر الإنتاج غير موجود" } });
        return;
      }
      // ✅ محدش يعدّل تاريخ التسليم غير نفس اللي كتبه أول مرة
      if (existing.createdById !== user.userId) {
        res.status(403).json({
          error: {
            code: "NEEDED_BY_LOCKED",
            message: "تاريخ التسليم لا يمكن تعديله إلا بواسطة من أنشأ الطلب",
          },
        });
        return;
      }

      const oldDate = existing.neededBy;
      const [updated] = await db
        .update(productionWorkflowOrdersTable)
        .set({ neededBy: data.neededBy, updatedAt: new Date() })
        .where(eq(productionWorkflowOrdersTable.id, id))
        .returning();

      // ✅ إشعار كل من مرّ على الطلب لحد لحظة التعديل (كل مين استلم إشعار عنه قبل كده)
      const touchedUserIds = await db
        .selectDistinct({ userId: notificationsTable.userId })
        .from(notificationsTable)
        .where(
          and(
            eq(notificationsTable.referenceType, "production_workflow"),
            eq(notificationsTable.referenceId, id),
          ),
        );

      const body =
        `تم تعديل تاريخ التسليم لأمر الإنتاج رقم ${existing.orderNumber} من ${oldDate || "—"} إلى ${data.neededBy}` +
        (data.reason ? ` — السبب: ${data.reason}` : "") +
        ` (بواسطة ${user.username})`;

      for (const { userId } of touchedUserIds) {
        if (userId === user.userId) continue; // مفيش داعي ينبّه نفسه
        await notifyUser(userId, {
          type: "workflow_needed_by_changed",
          title: "تعديل تاريخ التسليم",
          body,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }

      res.json({
        message: "تم تعديل تاريخ التسليم وتنبيه كل من مرّ على الطلب",
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/length — تحديد/تعديل طول المنتج على أمر لسه ما اتجهزتش خاماته (ADR 0071)
// الأمر اللي من غير طول لوصفة فيها مكوّن بالمتر بيتمنع من الاستلام (409 LENGTH_REQUIRED)، فلازم يبقى فيه مسار يصلّحه.
// ما بنلمسش لقطة المنتج المجمّدة (hash)؛ بنحدّث الطول والتكلفة المجمّدة بس، والتغيير نفسه بيتسجّل في سجل التدقيق.
const LENGTH_EDITABLE_STATUSES = new Set(["new", "awaiting_operations_claim", "claimed", "pending_supervisor"]);
router.patch(
  "/production-workflow/:id/length",
  requireAuth,
  requireRole("production_manager", "operations_manager", "executive_manager", "chairman"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = z.object({ lengthM: lengthMSchema }).parse(req.body);
      const user = req.user!;
      const result = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(productionWorkflowOrdersTable)
          .where(eq(productionWorkflowOrdersTable.id, id))
          .for("update")
          .limit(1);
        if (!order) return { code: 404 as const };
        if (!LENGTH_EDITABLE_STATUSES.has(order.workflowStatus) || !order.bomRecipeId) return { code: 409 as const, status: order.workflowStatus };
        const frozen = await freezeOrderExplosion(tx, order.bomRecipeId, Number(order.qty), Number(data.lengthM));
        const [updated] = await tx
          .update(productionWorkflowOrdersTable)
          .set({ lengthM: data.lengthM, frozenCostPiasters: frozen.costPiasters, updatedAt: new Date() })
          .where(eq(productionWorkflowOrdersTable.id, id))
          .returning();
        await writeAuditEvent({
          actorUserId: user.userId,
          actorName: user.username,
          actionKey: "production.order.length_set",
          resourceType: "production_workflow_order",
          resourceId: id,
          beforeData: { lengthM: order.lengthM },
          afterData: { lengthM: data.lengthM, frozenCostPiasters: frozen.costPiasters },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
          executor: tx,
        });
        return { code: 200 as const, order: updated };
      });
      if (result.code === 404) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (result.code === 409) {
        res.status(409).json({ error: { message: `لا يمكن تعديل الطول — حالة الأمر: "${workflowStatusLabel(result.status)}" (التعديل قبل تجهيز الخامات فقط)` } });
        return;
      }
      res.json(result.order);
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/receive — استلام مدير الإنتاج: يعيّن الفريق ويرسل تلقائيًا لمدير المخازن
router.patch(
  "/production-workflow/:id/receive",
  requireAuth,
  requireRole(
    "production_manager",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = receiveOrderSchema.parse(req.body);
      const user = req.user!;

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
       if (existing.workflowStatus !== "claimed") {
        res.status(409).json({
          error: {
            message: `لا يمكن استلام الأمر — حالته: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }
      if (!existing.bomRecipeId) {
        res.status(400).json({
          error: {
            message:
              "الأمر غير مرتبط بوصفة تصنيع — لا يمكن حساب المواد المطلوبة تلقائيًا",
          },
        });
        return;
      }

      // ✅ التحقق من إن المشرف ومراقب الجودة حسابات حقيقية موجودة فعلاً وبالدور الصحيح
      const [supervisor] = await db
        .select()
        .from(systemUsersTable)
        .where(eq(systemUsersTable.id, data.supervisorId))
        .limit(1);
      if (!supervisor || supervisor.role !== "supervisor") {
        res
          .status(400)
          .json({ error: { message: "الحساب المختار كمشرف غير صالح" } });
        return;
      }
      const [qc] = await db
        .select()
        .from(systemUsersTable)
        .where(eq(systemUsersTable.id, data.qualityControllerUserId))
        .limit(1);
      if (!qc || qc.role !== "production_quality_controller") {
        res
          .status(400)
          .json({ error: { message: "الحساب المختار كمراقب جودة غير صالح" } });
        return;
      }

      // ✅ حساب المواد المطلوبة تلقائيًا بالكامل من الوصفة — مفيش أي إدخال يدوي هنا
      const requiredMaterials = await computeRequiredMaterialsForOrder(
        existing.bomRecipeId,
        Number(existing.qty),
        existing.lengthM === null || existing.lengthM === undefined ? null : Number(existing.lengthM),
      );
      // ADR 0070: أمر قديم (أو من غير طول) لوصفة فيها مكوّن بالمتر: ماينفعش يتصرف له خامات بكميات ناقصة
      if (requiredMaterials.some((m) => m.lengthMissing)) {
        res.status(409).json({ error: { code: "LENGTH_REQUIRED", message: LENGTH_REQUIRED_MESSAGE } });
        return;
      }

      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
         if (locked.workflowStatus !== "claimed") {
          throw Object.assign(
            new Error(
              `لا يمكن استلام الأمر — الأمر في حالة: "${workflowStatusLabel(locked.workflowStatus)}"`,
            ),
            { status: 409 },
          );
        }
        assertProductionTransition(
           locked.workflowStatus,
           "materials_requested",
        );
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: "materials_requested",
            supervisorId: supervisor.id,
            supervisorName: supervisor.fullName,
            qualityControllerUserId: qc.id,
            qualityControllerName: qc.fullName,
            productionLine: data.productionLine,
            startDate: data.startDate,
            endDate: locked.neededBy,
            operationalStatus: data.operationalStatus,
            pendingReason:
              data.operationalStatus === "pending" ?
                (data.pendingReason ?? null)
              : null,
            receivedByUserId: user.userId,
            receivedByName: user.username,
            receivedAt: new Date(),
            requestedMaterials: requiredMaterials,
            materialsRequestedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
               eq(productionWorkflowOrdersTable.workflowStatus, "claimed"),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم تحديث الأمر من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.receive",
        );
        return up;
      });

      await notifyUser(existing.createdById, {
        type: "workflow_received",
        title: `تم استلام أمر الإنتاج ${existing.orderNumber}`,
        body: `مدير الإنتاج "${user.username}" استلم أمر الإنتاج "${existing.productName}" رقم ${existing.orderNumber}.`,
        referenceType: "production_workflow",
        referenceId: id,
      });

      await notifyUser(supervisor.id, {
        type: "workflow_assigned_pending_materials",
        title: `تم تعيينك على أمر إنتاج ${existing.orderNumber}`,
        body: `أمر "${existing.productName}" تم تعيينك عليه مشرفًا — لسه في انتظار اعتماد المواد من المخازن.`,
        referenceType: "production_workflow",
        referenceId: id,
      });

      await notifyRole("warehouse_manager", {
        type: "workflow_materials_requested",
        title: `طلب فحص مخزون — أمر ${existing.orderNumber}`,
        body: `أمر إنتاج "${existing.productName}" رقم ${existing.orderNumber} جاهز لفحص المواد الخام المطلوبة.`,
        referenceType: "production_workflow",
        referenceId: id,
      });

      res.json({
        message: "تم استلام الأمر وإرساله تلقائيًا لمدير المخازن لفحص المواد.",
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// T2-S4 (ADR 0083): المصروف فعليًا من المخزن للأمر (بعد المرتجع) مقابل الخامات المجمّدة عليه. التكلفة لأدوار التكلفة بس.
router.get(
  "/production-workflow/:id/material-variance",
  requireAuth,
  requireRole("warehouse_manager", "storekeeper", "operations_manager", "production_manager", "production_controller", "supervisor", "executive_manager", "chairman"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const [order] = await db.select({ id: productionWorkflowOrdersTable.id, status: productionWorkflowOrdersTable.workflowStatus, requested: productionWorkflowOrdersTable.requestedMaterials }).from(productionWorkflowOrdersTable).where(eq(productionWorkflowOrdersTable.id, id)).limit(1);
      if (!order) { res.status(404).json({ error: { message: "الأمر غير موجود" } }); return; }
      const frozen = (Array.isArray(order.requested) ? order.requested : []) as FrozenMaterial[];
      const transfers = await db
        .select({ inventoryItemId: operationTransfersTable.inventoryItemId, direction: operationTransfersTable.direction, quantity: operationTransfersTable.quantity, status: operationTransfersTable.status })
        .from(operationTransfersTable)
        .where(and(eq(operationTransfersTable.workflowOrderId, id), inArray(operationTransfersTable.direction, ["warehouse_to_operations", "operations_to_warehouse"])));
      const typed = transfers.filter((t): t is typeof t & { inventoryItemId: number } => t.inventoryItemId !== null);
      const ids = [...new Set([...frozen.map((f) => Number(f.inventoryItemId)), ...typed.map((t) => t.inventoryItemId)].filter((n) => Number.isInteger(n) && n > 0))];
      const items = ids.length ? await db.select({ id: inventoryItemsTable.id, name: inventoryItemsTable.name, unit: inventoryItemsTable.unit, avgCost: inventoryItemsTable.avgCost, unitPrice: inventoryItemsTable.unitPrice }).from(inventoryItemsTable).where(inArray(inventoryItemsTable.id, ids)) : [];
      const canCost = (BOM_COST_ROLES as readonly string[]).includes(req.user!.role);
      const rows = computeMaterialVariance({
        frozen: frozen.map((f) => ({ ...f, unit: f.unit || items.find((i) => i.id === Number(f.inventoryItemId))?.unit || "" })),
        transfers: typed,
        names: new Map(items.map((i) => [i.id, i.name])),
        unitCost: canCost ? new Map(items.map((i) => [i.id, Number(i.avgCost) > 0 ? String(i.avgCost) : Number(i.unitPrice) > 0 ? String(i.unitPrice) : null])) : undefined,
        tolerancePct: materialVarianceTolerancePct(await loadSettingValues(db)),
        orderDone: FINISHED_WORKFLOW_STATUSES.has(order.status),
      }).map((r) => (r.unit ? r : { ...r, unit: items.find((i) => i.id === r.inventoryItemId)?.unit ?? "" }));
      res.json({ rows, summary: varianceSummary(rows), tolerancePct: materialVarianceTolerancePct(await loadSettingValues(db)), canSeeCost: canCost });
    } catch (err) {
      next(err);
    }
  },
);

// GET /production-workflow/:id/materials-check — فحص تلقائي حي: وصفة المنتج مقابل المتاح بالمخزون الآن
router.get(
  "/production-workflow/:id/materials-check",
  requireAuth,
  requireRole(
    "warehouse_manager",
    "storekeeper",
    "operations_manager",
    "production_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const user = req.user!;
      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (!existing.bomRecipeId) {
        res
          .status(400)
          .json({ error: { message: "الأمر غير مرتبط بوصفة تصنيع" } });
        return;
      }

      const materials = await computeRequiredMaterialsForOrder(
        existing.bomRecipeId,
        Number(existing.qty),
        existing.lengthM === null || existing.lengthM === undefined ? null : Number(existing.lengthM),
      );
      const allSufficient = materials.every((m) => m.sufficient);
      // W3: لكل خامة المخازن اللي فيها رصيد (في نطاق المستخدم) والمخزن المقترح (الافتراضي أولًا).
      const scope = await warehouseScopeOf(user.role, user.userId);
      const cands = await rawCandidates(materials.map((m) => m.inventoryItemId));
      // W7-3: لو الخامة منتج وسيط (فئة «وسيط») بنرجّع وصفته عشان الشاشة تقترح «اطلب إنتاج وسيط» عند النقص.
      const wipSuggestions = await wipSuggestionsFor(db, materials.map((m) => m.inventoryItemId));
      // ADR 0072: أوامر وسيط مفتوحة اتعملت لنفس الأمر (استلامات مجدولة) عشان الاقتراح ما يتكررش.
      const wipRecipeIds = [...new Set([...wipSuggestions.values()].map((w) => w.recipeId).filter((v): v is number => v !== null))];
      const openChildren = wipRecipeIds.length
        ? await db
            .select({ id: productionWorkflowOrdersTable.id, orderNumber: productionWorkflowOrdersTable.orderNumber, qty: productionWorkflowOrdersTable.qty, status: productionWorkflowOrdersTable.workflowStatus, bomRecipeId: productionWorkflowOrdersTable.bomRecipeId })
            .from(productionWorkflowOrdersTable)
            .where(and(eq(productionWorkflowOrdersTable.parentOrderId, id), inArray(productionWorkflowOrdersTable.bomRecipeId, wipRecipeIds), notInArray(productionWorkflowOrdersTable.workflowStatus, [...WIP_ORDER_DONE_STATUSES])))
        : [];
      const withWarehouses = materials.map((m) => {
        const visible = visibleCandidates(cands.get(m.inventoryItemId) ?? [], scope);
        const sug = wipSuggestions.get(m.inventoryItemId) ?? null;
        const kids = sug?.recipeId == null ? [] : openChildren.filter((c) => c.bomRecipeId === sug.recipeId).map((c) => ({ id: c.id, orderNumber: c.orderNumber, qty: c.qty, status: c.status }));
        return {
          ...m,
          // النقص الصافي بعد خصم أوامر الوسيط المفتوحة (استلامات مجدولة)؛ الواجهة بتعرض toOrder كاقتراح
          wip: sug ? { ...sug, openOrders: kids, ...netWipNeed({ requested: Number(m.requestedQty), available: Number(m.availableQty), unit: m.unit, open: kids.map((k) => ({ qty: Number(k.qty) })) }) } : null,
          warehouses: visible.map((w) => ({ warehouseId: w.warehouseId, name: w.name, isDefault: w.isDefault, qty: w.qty })),
          suggestedWarehouseId: suggestSource(m.requestedQty, visible),
        };
      });
      res.json({ materials: withWarehouses, allSufficient });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/warehouse-action
// ✅ إصلاح: تحديث الحالة داخل نفس transaction الخصم من المخزون
router.patch(
  "/production-workflow/:id/warehouse-action",
  requireAuth,
  requirePermission("productionWorkflow.warehouseAction"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = warehouseWorkflowActionSchema.parse(req.body);
      const user = req.user!;

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (existing.workflowStatus !== "materials_requested") {
        res.status(409).json({
          error: {
            message: `لا يمكن اتخاذ قرار — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }
      {
        // قواعد القرار على الخامات: الرفض بسبب، والاعتماد الكامل ممنوع مع نقص، والجزئي بكميات سليمة.
        const requested = ((existing.requestedMaterials as any[]) || []).map((m) => ({
          inventoryItemId: m.inventoryItemId ?? null,
          materialName: String(m.materialName ?? ""),
          requestedQty: String(m.requestedQty ?? "0"),
        }));
        const ids = requested.map((m) => m.inventoryItemId).filter((x): x is number => typeof x === "number");
        const stockRows = ids.length ?
            await db
              .select({ id: inventoryItemsTable.id, qty: inventoryItemsTable.qty })
              .from(inventoryItemsTable)
              .where(inArray(inventoryItemsTable.id, ids))
          : [];
        const availableById: Record<number, number> = {};
        for (const r of stockRows) availableById[r.id] = Number(r.qty);
        const verdict = checkMaterialsDecision({
          action: data.action,
          comment: data.comment,
          requested,
          availableById,
          decisions: data.materialDecisions?.map((d) => ({ inventoryItemId: d.inventoryItemId ?? null, materialName: d.materialName, approvedQty: d.approvedQty })),
        });
        if (!verdict.ok) {
          res.status(400).json({ error: { code: verdict.code, message: verdict.message } });
          return;
        }
      }
      if (
        user.role === "operations_manager" ||
        user.role === "executive_manager" ||
        user.role === "chairman"
      ) {
        const [unfinishedChild] = await db
          .select({ id: productionWorkflowOrdersTable.id })
          .from(productionWorkflowOrdersTable)
          .where(
            and(
              eq(productionWorkflowOrdersTable.parentWorkflowOrderId, id),
              sql`${productionWorkflowOrdersTable.workflowStatus} not in ('completed', 'delivered_customer', 'delivered_warehouse', 'cancelled')`,
            ),
          )
          .limit(1);
        if (unfinishedChild) {
          res.status(409).json({
            error: {
              message:
                "لا يمكن بدء الأمر الرئيسي قبل اكتمال أوامر المنتجات الأولية التابعة.",
            },
          });
          return;
        }
      }

      if (data.action === "approve" || data.action === "partial") {
        // مدير المخازن يجهّز ويسلّم لمدير التشغيل فقط؛ لا يخصم المخزون من هذا المسار.
        if (user.role === "warehouse_manager" || user.role === "storekeeper") {
          assertProductionTransition(
            existing.workflowStatus,
            data.action === "partial" ?
              "materials_partial"
            : "materials_approved",
          );
          // W3: مخزن المصدر لكل خامة (صريح أو مقترح تلقائيًا) داخل نطاق المستخدم، قبل ما نسجّل أي تحويل.
          const sourceByItem = new Map<number, number>();
          {
            const scope = await warehouseScopeOf(user.role, user.userId);
            const wanted = ((existing.requestedMaterials as any[]) || [])
              .filter((m) => m.inventoryItemId)
              .map((m) => ({
                itemId: m.inventoryItemId as number,
                name: String(m.materialName ?? ""),
                qty: String(
                  data.action === "partial" ?
                    (data.materialDecisions?.find((d) => d.inventoryItemId === m.inventoryItemId)?.approvedQty ?? "0")
                  : m.requestedQty,
                ),
              }))
              .filter((m) => Number(m.qty) > 0);
            const cands = await rawCandidates(wanted.map((m) => m.itemId));
            for (const w of wanted) {
              const pick = pickSource({
                qty: w.qty,
                candidates: cands.get(w.itemId) ?? [],
                scope,
                chosen: data.sources?.find((x) => x.inventoryItemId === w.itemId)?.warehouseId ?? null,
              });
              if (!pick.ok) {
                res.status(400).json({ error: { code: `source_${pick.code}`, message: `${SOURCE_MESSAGES[pick.code]}: ${w.name}` } });
                return;
              }
              sourceByItem.set(w.itemId, pick.warehouseId);
            }
          }
          const transfers = await db.transaction(async (tx) => {
            const locked = await lockWorkflowOrder(tx, id);
            if (!locked)
              throw Object.assign(new Error("الأمر غير موجود"), {
                status: 404,
              });
            if (locked.workflowStatus !== "materials_requested") {
              throw Object.assign(
                new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
                { status: 409 },
              );
            }
            const materials = (locked.requestedMaterials as any[]) || [];
            const createdTransfers = [];
            for (const item of materials) {
              if (!item.inventoryItemId) continue;
              const qty =
                data.action === "partial" ?
                  (data.materialDecisions?.find(
                    (d) => d.inventoryItemId === item.inventoryItemId,
                  )?.approvedQty ?? "0")
                : item.requestedQty;
              if (Number(qty) <= 0) continue;
              const [transfer] = await tx
                .insert(operationTransfersTable)
                .values({
                  workflowOrderId: id,
                  direction: "warehouse_to_operations",
                  inventoryItemId: item.inventoryItemId,
                  warehouseId: sourceByItem.get(item.inventoryItemId) ?? null,
                  quantity: String(qty),
                  idempotencyKey: `warehouse-${id}-${item.inventoryItemId}`,
                  preparedBy: user.userId,
                  notes: data.comment ?? null,
                })
                .returning();
              createdTransfers.push(transfer);
            }
            const [updated] = await tx
              .update(productionWorkflowOrdersTable)
              .set({
                workflowStatus:
                  data.action === "partial" ?
                    "materials_partial"
                  : "materials_approved",
                warehouseManagerId: user.userId,
                warehouseManagerName: user.username,
                warehouseDecision: data.action,
                warehouseApprovedQty: data.approvedQty ?? null,
                warehouseComment: data.comment ?? null,
                warehouseDecidedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(productionWorkflowOrdersTable.id, id),
                  eq(
                    productionWorkflowOrdersTable.workflowStatus,
                    "materials_requested",
                  ),
                ),
              )
              .returning();
            if (!updated)
              throw Object.assign(
                new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
                { status: 409 },
              );
            await auditWorkflowTransition(
              tx,
              user,
              locked,
              updated,
              "production_workflow.warehouse_action",
              data.comment,
            );
            return { updated, createdTransfers };
          });
          const prepTitle = `مواد أمر ${existing.orderNumber} جاهزة للاستلام${data.action === "partial" ? " (جزئيًا)" : ""}`;
          const prepBody = `جهّز "${user.username}" مواد "${existing.productName}" وسلّمها لمدير التشغيل.` + (data.comment ? `\nملاحظة: ${data.comment}` : "");
          await notifyRole("operations_manager", {
            type: "workflow_materials_approved",
            title: prepTitle,
            body: prepBody,
            referenceType: "production_workflow",
            referenceId: id,
          });
          res.json({
            message: "تم تجهيز المواد وتسليمها لمدير التشغيل دون خصم مباشر.",
            data: transfers,
          });
          return;
        }
        const newStatus =
          data.action === "approve" ?
            "materials_approved"
          : "materials_partial";
        assertProductionTransition(existing.workflowStatus, newStatus);
        const deductionResults: string[] = [];
        // W3: مصدر صريح لكل خامة لو اتبعت؛ من غيره الصرف القديم (الافتراضي أولًا).
        const explicitSource = new Map<number, number>();
        if (data.sources?.length) {
          const scope = await warehouseScopeOf(user.role, user.userId);
          const cands = await rawCandidates(data.sources.map((x) => x.inventoryItemId));
          for (const src of data.sources) {
            const mat = ((existing.requestedMaterials as any[]) || []).find((m) => m.inventoryItemId === src.inventoryItemId);
            const dec = data.materialDecisions?.find((d) => d.inventoryItemId === src.inventoryItemId);
            const qty = String(data.action === "partial" ? (dec?.approvedQty ?? "0") : (mat?.requestedQty ?? "0"));
            if (!mat || Number(qty) <= 0) continue;
            const pick = pickSource({ qty, candidates: cands.get(src.inventoryItemId) ?? [], scope, chosen: src.warehouseId });
            if (!pick.ok) {
              res.status(400).json({ error: { code: `source_${pick.code}`, message: `${SOURCE_MESSAGES[pick.code]}: ${String(mat.materialName ?? "")}` } });
              return;
            }
            explicitSource.set(src.inventoryItemId, pick.warehouseId);
          }
        }

        const updated = await db.transaction(async (tx) => {
          const locked = await lockWorkflowOrder(tx, id);
          if (!locked)
            throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
          if (locked.workflowStatus !== "materials_requested") {
            throw Object.assign(
              new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
              { status: 409 },
            );
          }
          const materials = (locked.requestedMaterials as any[]) || [];
          const itemsToDeduct =
            data.action === "partial" && data.materialDecisions ?
              data.materialDecisions
            : materials.filter((m: any) => m.inventoryItemId);

          for (const item of itemsToDeduct) {
            const inventoryId =
              "inventoryItemId" in item ? item.inventoryItemId : null;
            if (!inventoryId) continue;
            const qty =
              "approvedQty" in item ? item.approvedQty
              : "requestedQty" in item ? item.requestedQty
              : "0";
            if (data.action === "partial") {
              // ✅ الموافقة الجزئية بطبيعتها بتسمح إن بعض الأصناف تتعذر —
              // ده مقصود ومتوقع، فبنسجله كتحذير ونكمل باقي الأصناف.
              try {
                await applyStockMovement(tx, {
                  inventoryItemId: inventoryId,
                  movementType: "out",
                  warehouseId: explicitSource.get(inventoryId),
                  qty: String(qty),
                  referenceType: "production",
                  referenceId: id,
                  notes: `خصم لأمر إنتاج ${locked.orderNumber}`,
                });
                deductionResults.push(
                  `✓ تم خصم ${qty} من "${(item as any).materialName ?? `صنف #${inventoryId}`}"`,
                );
              } catch (err: any) {
                deductionResults.push(
                  `⚠ تعذّر خصم "${(item as any).materialName}": ${err.message}`,
                );
              }
            } else {
              // ✅ إصلاح حرج: "approve" تعني موافقة كاملة على كل المواد — لو
              // أي صنف فشل خصمه (كمية غير كافية مثلاً)، الأمر بالكامل لازم
              // يفشل ويترجع للمخزن error واضح، مش يتسجل "موافقة كاملة" وهو
              // ناقص فعليًا. الخطأ هنا بيتسيب يطلع لبره الـ transaction
              // عشان drizzle يعمل rollback لأي خصم سابق نجح في نفس الطلب.
              await applyStockMovement(tx, {
                inventoryItemId: inventoryId,
                movementType: "out",
                warehouseId: explicitSource.get(inventoryId),
                qty: String(qty),
                referenceType: "production",
                referenceId: id,
                notes: `خصم لأمر إنتاج ${locked.orderNumber}`,
              });
              deductionResults.push(
                `✓ تم خصم ${qty} من "${(item as any).materialName ?? `صنف #${inventoryId}`}"`,
              );
            }
          }

          const [up] = await tx
            .update(productionWorkflowOrdersTable)
            .set({
              workflowStatus: newStatus,
              warehouseManagerId: user.userId,
              warehouseManagerName: user.username,
              warehouseDecision: data.action,
              warehouseApprovedQty: data.approvedQty ?? null,
              warehouseComment: data.comment ?? null,
              warehouseDecidedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(productionWorkflowOrdersTable.id, id),
                eq(
                  productionWorkflowOrdersTable.workflowStatus,
                  "materials_requested",
                ),
              ),
            )
            .returning();
          if (!up)
            throw Object.assign(
              new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
              { status: 409 },
            );
          await auditWorkflowTransition(
            tx,
            user,
            locked,
            up,
            "production_workflow.warehouse_action",
            data.comment,
          );
          return up;
        });

        const notifTitle = `موافقة على مواد أمر ${existing.orderNumber}${data.action === "partial" ? " (جزئية)" : ""}`;
        const notifBody =
          `مدير المخازن "${user.username}" وافق ${data.action === "partial" ? "جزئياً" : "كلياً"} على مواد "${existing.productName}".` +
          (data.comment ? `\nملاحظة: ${data.comment}` : "") +
          (deductionResults.length ? `\n${deductionResults.join("\n")}` : "");

        if (existing.supervisorId)
          await notifyUser(existing.supervisorId, {
            type: "workflow_materials_approved",
            title: notifTitle,
            body: notifBody,
            referenceType: "production_workflow",
            referenceId: id,
          });
        if (existing.receivedByUserId)
          await notifyUser(existing.receivedByUserId, {
            type: "workflow_materials_approved",
            title: `تم منح إذن أمر الإنتاج ${existing.orderNumber}`,
            body: notifBody,
            referenceType: "production_workflow",
            referenceId: id,
          });
        await notifyRole("chairman", {
          type: "workflow_materials_approved",
          title: notifTitle,
          body: notifBody,
          referenceType: "production_workflow",
          referenceId: id,
        });

        res.json({
          message: `تمت الموافقة ${data.action === "partial" ? "الجزئية" : "الكاملة"} وخصم المواد من المخزون.`,
          data: updated,
        });
      } else {
        assertProductionTransition(
          existing.workflowStatus,
          "materials_rejected",
        );
        const updated = await db.transaction(async (tx) => {
          const locked = await lockWorkflowOrder(tx, id);
          if (!locked)
            throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
          if (locked.workflowStatus !== "materials_requested") {
            throw Object.assign(
              new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
              { status: 409 },
            );
          }
          const [up] = await tx
            .update(productionWorkflowOrdersTable)
            .set({
              workflowStatus: "materials_rejected",
              warehouseManagerId: user.userId,
              warehouseManagerName: user.username,
              warehouseDecision: "reject",
              warehouseComment: data.comment ?? null,
              warehouseDecidedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(productionWorkflowOrdersTable.id, id),
                eq(
                  productionWorkflowOrdersTable.workflowStatus,
                  "materials_requested",
                ),
              ),
            )
            .returning();
          if (!up)
            throw Object.assign(
              new Error("تم اتخاذ قرار المواد من جلسة أخرى"),
              { status: 409 },
            );
          await auditWorkflowTransition(
            tx,
            user,
            locked,
            up,
            "production_workflow.warehouse_action",
            data.comment,
          );
          return up;
        });

        const notifTitle = `رفض مواد أمر ${existing.orderNumber}`;
        const notifBody = `مدير المخازن "${user.username}" رفض طلب المواد لأمر "${existing.productName}".${data.comment ? `\nسبب الرفض: ${data.comment}` : ""}`;
        if (existing.supervisorId)
          await notifyUser(existing.supervisorId, {
            type: "workflow_materials_rejected",
            title: notifTitle,
            body: notifBody,
            referenceType: "production_workflow",
            referenceId: id,
          });
        if (existing.receivedByUserId)
          await notifyUser(existing.receivedByUserId, {
            type: "workflow_materials_rejected",
            title: notifTitle,
            body: notifBody,
            referenceType: "production_workflow",
            referenceId: id,
          });
        await notifyRole("chairman", {
          type: "workflow_materials_rejected",
          title: notifTitle,
          body: notifBody,
          referenceType: "production_workflow",
          referenceId: id,
        });

        res.json({
          message: "تم رفض طلب المواد. تم إشعار مشرف الإنتاج.",
          data: updated,
        });
      }
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/dispatch — مدير الإنتاج يرسل الأمر المعتمد للمشرف ومراقب الجودة
// (تعيينهم تم بالفعل في خطوة الاستلام /receive — هنا مجرد إرسال/تفعيل، بدون أي بيانات جديدة)
router.patch(
  "/production-workflow/:id/dispatch",
  requireAuth,
  requireRole(
    "production_manager",
    "production_controller",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const user = req.user!;

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (
        !["materials_approved", "materials_partial"].includes(
          existing.workflowStatus,
        )
      ) {
        res.status(409).json({
          error: {
            message: `لا يمكن إرسال الأمر — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      assertProductionTransition(existing.workflowStatus, "in_production");
      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (
          !["materials_approved", "materials_partial"].includes(
            locked.workflowStatus,
          )
        ) {
          throw Object.assign(new Error("تم إرسال الأمر من جلسة أخرى"), {
            status: 409,
          });
        }
        assertProductionTransition(locked.workflowStatus, "in_production");
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: "in_production",
            teamAssignedAt: new Date(),
            qualityStatus: "pending",
            currentStage: "line_setup",
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              sql`${productionWorkflowOrdersTable.workflowStatus} in ('materials_approved', 'materials_partial')`,
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم إرسال الأمر من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.dispatch",
        );
        return up;
      });

      if (existing.supervisorId) {
        await notifyUser(existing.supervisorId, {
          type: "workflow_dispatched",
          title: `أمر إنتاج جاهز للتنفيذ ${existing.orderNumber}`,
          body: `تم اعتماد المواد — ابدأ تنفيذ "${existing.productName}" (${existing.qty} ${existing.unit}) رقم ${existing.orderNumber}.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      if (existing.qualityControllerUserId) {
        await notifyUser(existing.qualityControllerUserId, {
          type: "workflow_quality_assigned",
          title: `تكليف بمتابعة أمر الإنتاج ${existing.orderNumber}`,
          body: `تم تكليفك بمتابعة جودة "${existing.productName}" — رقم ${existing.orderNumber}.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      await notifyRole("chairman", {
        type: "workflow_in_production",
        title: `بدء تنفيذ أمر الإنتاج ${existing.orderNumber}`,
        body: `بدأ تنفيذ "${existing.productName}" — المشرف: ${existing.supervisorName}، مراقب الجودة: ${existing.qualityControllerName}.`,
        referenceType: "production_workflow",
        referenceId: id,
      });
      await notifyPortalWorkflowStatus(existing, {
        type: "workflow_in_production",
        title: `بدأ تصنيع طلبك — ${existing.orderNumber}`,
        body: `بدأ تصنيع "${existing.productName}" لطلبك رقم ${existing.orderNumber}.`,
      });

      res.json({
        message: "تم إرسال أمر الإنتاج للمشرف ومراقب الجودة.",
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// ✅ مراحل الإنتاج الفرعية — يعلّم عليها المشرف بالترتيب، وآخر مرحلة تنقل الحالة تلقائيًا لفحص الجودة
const PRODUCTION_STAGES = [
  "line_setup",
  "manufacturing",
  "assembly_packing",
  "ready_for_quality",
] as const;
const STAGE_LABELS: Record<string, string> = {
  line_setup: "تجهيز الخط",
  manufacturing: "تصنيع فعلي",
  assembly_packing: "تجميع/تغليف",
  ready_for_quality: "جاهز لفحص الجودة",
};

router.patch(
  "/production-workflow/:id/advance-stage",
  requireAuth,
  requireRole(
    "supervisor",
    "production_manager",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const user = req.user!;
      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (existing.workflowStatus !== "in_production") {
        res.status(409).json({
          error: {
            message: `لا يمكن تحديث المرحلة — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      const currentIdx = PRODUCTION_STAGES.indexOf(
        (existing.currentStage as any) || "line_setup",
      );
      const nextIdx = currentIdx + 1;
      if (nextIdx >= PRODUCTION_STAGES.length) {
        res
          .status(400)
          .json({ error: { message: "الأمر وصل بالفعل لآخر مرحلة" } });
        return;
      }
      const nextStage = PRODUCTION_STAGES[nextIdx];
      const isLast = nextStage === "ready_for_quality";

      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (locked.workflowStatus !== "in_production") {
          throw Object.assign(new Error("تم تحديث المرحلة من جلسة أخرى"), {
            status: 409,
          });
        }
        const lockedCurrentIdx = PRODUCTION_STAGES.indexOf(
          (locked.currentStage as any) || "line_setup",
        );
        const lockedNextStage = PRODUCTION_STAGES[lockedCurrentIdx + 1];
        if (!lockedNextStage)
          throw Object.assign(new Error("الأمر وصل بالفعل لآخر مرحلة"), {
            status: 409,
          });
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            currentStage: lockedNextStage,
            workflowStatus:
              lockedNextStage === "ready_for_quality" ? "quality_check" : (
                locked.workflowStatus
              ),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              eq(productionWorkflowOrdersTable.workflowStatus, "in_production"),
              eq(
                productionWorkflowOrdersTable.currentStage,
                locked.currentStage ?? "line_setup",
              ),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم تحديث المرحلة من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.advance_stage",
        );
        return up;
      });

      if (isLast && existing.qualityControllerUserId) {
        await notifyUser(existing.qualityControllerUserId, {
          type: "workflow_ready_for_quality",
          title: `جاهز لفحص الجودة — أمر ${existing.orderNumber}`,
          body: `أمر الإنتاج "${existing.productName}" رقم ${existing.orderNumber} جاهز لفحص الجودة الآن.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }

      res.json({
        message: `تم الانتقال لمرحلة: ${STAGE_LABELS[nextStage]}`,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/quality-done
router.patch(
  "/production-workflow/:id/quality-done",
  requireAuth,
  requireRole(...QUALITY_DECIDE_ROLES),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = qualityDoneSchema.parse(req.body);
      const user = req.user!;
      const qualityCheck = checkQualityDone(data);
      if (!qualityCheck.ok) {
        res.status(400).json({ error: { code: qualityCheck.code, message: qualityCheck.message } });
        return;
      }

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (
        !["in_production", "quality_check"].includes(existing.workflowStatus)
      ) {
        res.status(409).json({
          error: {
            message: `لا يمكن تحديث الجودة — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      const newStatus =
        data.qualityStatus === "passed" ? "completed" : "quality_check";
      assertProductionTransition(existing.workflowStatus, newStatus);
      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (
          !["in_production", "quality_check"].includes(locked.workflowStatus)
        ) {
          throw Object.assign(new Error("تم تسجيل قرار الجودة من جلسة أخرى"), {
            status: 409,
          });
        }
        const lockedNewStatus =
          data.qualityStatus === "passed" ? "completed" : "quality_check";
        assertProductionTransition(locked.workflowStatus, lockedNewStatus);
        if (lockedNewStatus === "completed") await assertBatchesReadyForCompletion(tx, id);
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: lockedNewStatus,
            qualityStatus: data.qualityStatus,
            qualityNotes: data.qualityNotes ?? null,
            qualityDoneAt: new Date(),
            qualityReportedById: user.userId,
            qualityReportedByName: user.username,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              eq(
                productionWorkflowOrdersTable.workflowStatus,
                locked.workflowStatus,
              ),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم تسجيل قرار الجودة من جلسة أخرى"), {
            status: 409,
          });
        await tx.insert(qualityRecordsTable).values({
          workflowOrderId: id,
          orderNumber: locked.orderNumber,
          productionLine: locked.productionLine,
          supervisorId: locked.supervisorId,
          supervisorName: locked.supervisorName,
          qualityStatus: data.qualityStatus,
          qualityNotes: data.qualityNotes ?? null,
          performanceRating: data.performanceRating ?? null,
          sampleSize: data.sampleSize ?? null,
          samplePassedCount: data.samplePassedCount ?? null,
          sampleFailedCount: data.sampleFailedCount ?? null,
          defectTags: data.defectTags ?? [],
          checklist: data.checklist ?? [],
          recordedById: user.userId,
          recordedByName: user.username,
        });
        // قرار الجودة بيتسجّل في التدقيق حتى لو الأمر فضل في فحص الجودة (حالة الرسوب)
        await writeAuditEvent({
          executor: tx,
          actorUserId: user.userId,
          actorName: user.username,
          actionKey: "production.quality.decision",
          resourceType: "production_workflow_order",
          resourceId: id,
          beforeData: { workflowStatus: locked.workflowStatus },
          afterData: {
            workflowStatus: up.workflowStatus,
            qualityStatus: data.qualityStatus,
            samplePassRate: qualityCheck.rate,
          },
          reason: data.qualityNotes ?? null,
        });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.quality_done",
          data.qualityNotes,
        );
        return up;
      });

      if (data.qualityStatus === "passed") {
        // ✅ اكتمال الأمر: إشعار للمشرف ومراقب الجودة بالانتهاء، وإشعاران لمدير الإنتاج
        if (existing.supervisorId) {
          await notifyUser(existing.supervisorId, {
            type: "workflow_completed",
            title: `اكتمال أمر الإنتاج ${existing.orderNumber}`,
            body: `تم اكتمال إنتاج "${existing.productName}" رقم ${existing.orderNumber} بنجاح.`,
            referenceType: "production_workflow",
            referenceId: id,
          });
        }
        if (existing.qualityControllerUserId) {
          await notifyUser(existing.qualityControllerUserId, {
            type: "workflow_completed",
            title: `اكتمال أمر الإنتاج ${existing.orderNumber}`,
            body: `تم تسجيل اكتمال "${existing.productName}" رقم ${existing.orderNumber}.`,
            referenceType: "production_workflow",
            referenceId: id,
          });
        }
        if (existing.receivedByUserId) {
          await notifyUser(existing.receivedByUserId, {
            type: "workflow_completed",
            title: `اكتمال أمر الإنتاج ${existing.orderNumber}`,
            body: `مراقب الجودة "${user.username}" أبلغ باكتمال إنتاج "${existing.productName}" (${existing.qty} ${existing.unit}). يرجى اتخاذ قرار التسليم.`,
            referenceType: "production_workflow",
            referenceId: id,
          });
        }
        await notifyRole("warehouse_manager", {
          type: "workflow_completed",
          title: `اكتمال أمر الإنتاج ${existing.orderNumber}`,
          body: `مراقب الجودة "${user.username}" أبلغ باكتمال إنتاج "${existing.productName}" (${existing.qty} ${existing.unit}). يرجى اتخاذ قرار التسليم.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
        await notifyRole("chairman", {
          type: "workflow_completed",
          title: `اكتمال أمر الإنتاج ${existing.orderNumber}`,
          body: `تم اكتمال إنتاج "${existing.productName}" وجاهز للتسليم.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
        await notifyPortalWorkflowStatus(existing, {
          type: "workflow_quality_passed",
          title: `اجتاز طلبك فحص الجودة — ${existing.orderNumber}`,
          body: `اكتمل تصنيع "${existing.productName}" واجتاز فحص الجودة، وأصبح جاهزًا للتسليم.`,
        });
        sendPortalCriticalAlert(
          existing,
          `طلبك في Hyper-Tech جاهز للتسليم: ${existing.productName} (${existing.orderNumber}). تابع التفاصيل من بوابة العملاء.`,
          "portal_order_ready_for_delivery",
        );
      } else if (existing.supervisorId) {
        await notifyUser(existing.supervisorId, {
          type: "workflow_quality_failed",
          title: `فشل فحص الجودة — أمر ${existing.orderNumber}`,
          body: `مراقب الجودة "${user.username}" أبلغ عن مشكلة في جودة "${existing.productName}".\nملاحظات: ${data.qualityNotes ?? "—"}`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      if (data.qualityStatus !== "passed") {
        await notifyPortalWorkflowStatus(existing, {
          type: "workflow_quality_failed",
          title: `مراجعة جودة مطلوبة — ${existing.orderNumber}`,
          body: `تحتاج جودة "${existing.productName}" إلى مراجعة قبل استكمال طلبك.`,
        });
      }

      res.json({
        message:
          data.qualityStatus === "passed" ?
            "تم إبلاغ مدير الإنتاج باكتمال أمر الإنتاج."
          : "تم تسجيل ملاحظات الجودة.",
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/deliver
// ✅ تعديل: التسليم بقى بخطوتين — هنا بس بيحدّد نية التسليم (لعميل/لمخزن) ويبعتها
// لصاحب القرار الفعلي (الاتش آر أو مدير المخازن) عشان يأكّد الاستلام هو نفسه.
// الحالة النهائية delivered_* والتأثير الفعلي على المخزون بيحصلوا بس عند التأكيد
// (endpoint /confirm-delivery تحت)، مش هنا.
const LATE_CANCEL_DELIVERY_MESSAGES = {
  WAREHOUSE_ONLY: "الأمر ده ملغي من العميل، فالناتج بيتسلّم للمخزن بس",
  STOCK_IN_REQUIRED: "الأمر ده ملغي من العميل، لازم الناتج يتسجّل في المخزون (فعّل الإضافة للمخزون)",
  ITEM_REQUIRED: "اختار صنف المخزون اللي الناتج هيتسجّل عليه",
} as const;

router.patch(
  "/production-workflow/:id/deliver",
  requireAuth,
  requireRole(
    "production_manager",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const data = deliverProductSchema.parse(req.body);
      const user = req.user!;

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (existing.workflowStatus !== "completed") {
        res.status(409).json({
          error: {
            message: `لا يمكن التسليم — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      if (!deliveryTypeAllowed(existing.orderKind, data.deliveryType)) {
        res.status(409).json({ error: { code: "INTERNAL_ORDER_WAREHOUSE_ONLY", message: "الأمر الداخلي لمنتج وسيط بيتسلّم للمخزن بس" } });
        return;
      }
      const lateViolation = lateCancelDeliveryViolation(existing, data);
      if (lateViolation) {
        res.status(409).json({ error: { code: `CUSTOMER_CANCELLED_${lateViolation}`, message: LATE_CANCEL_DELIVERY_MESSAGES[lateViolation] } });
        return;
      }
      const newStatus =
        data.deliveryType === "customer" ?
          "delivery_pending_customer"
        : "delivery_pending_warehouse";
      assertProductionTransition(existing.workflowStatus, newStatus);

      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (locked.workflowStatus !== "completed") {
          throw Object.assign(new Error("تم بدء التسليم من جلسة أخرى"), {
            status: 409,
          });
        }
        // الإلغاء ممكن يحصل بين الفحص الأول والقفل: نعيد الفحص على الصف المقفول.
        const lockedViolation = lateCancelDeliveryViolation(locked, data);
        if (lockedViolation) {
          throw Object.assign(new Error(LATE_CANCEL_DELIVERY_MESSAGES[lockedViolation]), { status: 409, code: `CUSTOMER_CANCELLED_${lockedViolation}` });
        }
        // الأمر الداخلي لمنتج وسيط: الناتج دايمًا بيدخل مخزن تحت التشغيل (صنف المخزون من وصفته)، مش بقرار يدوي ممكن يتنسي
        const internalItemId = locked.orderKind === "internal_wip" ? await wipInventoryItemForRecipe(tx, locked.bomRecipeId) : null;
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: newStatus,
            deliveryType: data.deliveryType,
            deliveryNotes: data.deliveryNotes ?? null,
            pendingDeliveryInventoryItemId:
              internalItemId ??
              (data.deliveryType === "warehouse" ?
                (data.inventoryItemId ?? null)
              : null),
            pendingDeliveryAddToInventory:
              internalItemId !== null ? true
              : data.deliveryType === "warehouse" ? !!data.addToInventory : false,
            deliveryInitiatedById: user.userId,
            deliveryInitiatedByName: user.username,
            deliveryInitiatedAt: new Date(),
            endDate: data.endDate ?? locked.endDate,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              eq(productionWorkflowOrdersTable.workflowStatus, "completed"),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم بدء التسليم من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.deliver",
        );
        return up;
      });

      if (data.deliveryType === "customer") {
        await notifyRole("hr", {
          type: "workflow_delivery_pending",
          title: `طلب تسليم للعميل — أمر ${existing.orderNumber}`,
          body: `أمر الإنتاج "${existing.productName}" (${existing.qty} ${existing.unit}) جاهز للتسليم للعميل "${existing.customerName ?? "—"}". يرجى تأكيد التسليم.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      } else {
        await notifyRole("warehouse_manager", {
          type: "workflow_delivery_pending",
          title: `طلب استلام مخزن — أمر ${existing.orderNumber}`,
          body: `أمر الإنتاج "${existing.productName}" (${existing.qty} ${existing.unit}) جاهز للاستلام في المخزن. يرجى تأكيد الاستلام.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      await notifyRole("chairman", {
        type: "workflow_delivery_pending",
        title: `تسليم قيد التأكيد — أمر ${existing.orderNumber}`,
        body: `${user.username} بدأ إجراء ${data.deliveryType === "customer" ? "التسليم للعميل" : "التسليم للمخزن"} لأمر "${existing.productName}" — بانتظار تأكيد ${data.deliveryType === "customer" ? "الاتش آر" : "مدير المخازن"}.`,
        referenceType: "production_workflow",
        referenceId: id,
      });
      await notifyPortalWorkflowStatus(existing, {
        type: "workflow_delivery_pending",
        title: `طلبك جاهز للتسليم — ${existing.orderNumber}`,
        body: `اكتمل تجهيز "${existing.productName}"، ويجري الآن ترتيب التسليم.`,
      });

      res.json({
        message: `تم إرسال طلب ${data.deliveryType === "customer" ? "التسليم للعميل إلى الاتش آر" : "الاستلام إلى مدير المخازن"} لتأكيده.`,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/confirm-delivery
// ✅ خطوة التأكيد الفعلية: الاتش آر يأكّد التسليم للعميل، أو مدير المخازن يأكّد الاستلام
// (وهنا بس بيتضاف للمخزون فعليًا لو مطلوب، مش وقت بدء الطلب)
router.patch(
  "/production-workflow/:id/confirm-delivery",
  requireAuth,
  requireRole(
    "hr",
    "hr_manager",
    "warehouse_manager",
    "storekeeper",
    "operations_manager",
    "executive_manager",
    "chairman",
  ),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const user = req.user!;
      // W3: مخزن استلام المنتج التام (اختياري). من غيره المخزن الافتراضي زي الأول.
      const body = z
        .object({
          warehouseId: z.number().int().positive().optional(),
          // T2: الكمية الفعلية اللي الأمين عدّها (بدون اقتراح) + سبب الفرق لو خرج عن السماح
          receivedQty: z.union([z.string().max(24), z.number()]).optional(),
          varianceReason: z.string().max(500).optional(),
        })
        .safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: { message: "المخزن أو الكمية غير صالحة" } });
        return;
      }
      const finishedWarehouseId = body.data.warehouseId;
      if (finishedWarehouseId && !inScope(await warehouseScopeOf(user.role, user.userId), finishedWarehouseId)) {
        res.status(403).json({ error: { message: "المخزن خارج المخازن المسموحة لك" } });
        return;
      }

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }

      if (
        existing.workflowStatus === "delivery_pending_customer" &&
        !["hr", "hr_manager", "executive_manager", "chairman"].includes(
          user.role,
        )
      ) {
        res.status(403).json({
          error: { message: "تأكيد التسليم للعميل من صلاحية الاتش آر فقط" },
        });
        return;
      }
      if (
        existing.workflowStatus === "delivery_pending_warehouse" &&
        ![
          "warehouse_manager",
          "storekeeper",
          "operations_manager",
          "executive_manager",
          "chairman",
        ].includes(user.role)
      ) {
        res.status(403).json({
          error: { message: "تأكيد الاستلام من صلاحية مدير المخازن فقط" },
        });
        return;
      }
      if (
        !["delivery_pending_customer", "delivery_pending_warehouse"].includes(
          existing.workflowStatus,
        )
      ) {
        res.status(409).json({
          error: {
            message: `لا يوجد تسليم بانتظار التأكيد — الأمر في حالة: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      const newStatus =
        existing.workflowStatus === "delivery_pending_customer" ?
          "delivered_customer"
        : "delivered_warehouse";
      assertProductionTransition(existing.workflowStatus, newStatus);

      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (
          !["delivery_pending_customer", "delivery_pending_warehouse"].includes(
            locked.workflowStatus,
          )
        ) {
          throw Object.assign(new Error("تم تأكيد التسليم من جلسة أخرى"), {
            status: 409,
          });
        }
        const lockedNewStatus =
          locked.workflowStatus === "delivery_pending_customer" ?
            "delivered_customer"
          : "delivered_warehouse";
        // T2 (ADR 0073): استلام المخزن بالكمية الفعلية — مش كمية الأمر
        let receipt: Extract<ReturnType<typeof assessReceipt>, { ok: true }> | null = null;
        if (locked.workflowStatus === "delivery_pending_warehouse") {
          if (body.data.receivedQty === undefined) {
            throw Object.assign(new Error("اكتب الكمية الفعلية اللي استلمتها"), { status: 400, code: "RECEIVED_REQUIRED" });
          }
          const accRows = await tx
            .select({ n: sql<string>`COALESCE(SUM(${productionBatchesTable.acceptedQty}), 0)::text`, c: sql<string>`COUNT(*)::text` })
            .from(productionBatchesTable)
            .where(and(eq(productionBatchesTable.workflowOrderId, id), eq(productionBatchesTable.status, "completed")));
          const hasBatches = Number(accRows[0]?.c ?? 0) > 0;
          const tolerance = deliveryTolerancePct(await loadSettingValues(tx));
          const a = assessReceipt({
            orderQty: locked.qty,
            acceptedQty: hasBatches ? (accRows[0]?.n ?? "0") : null,
            receivedQty: body.data.receivedQty,
            unit: locked.unit,
            tolerancePct: tolerance,
            reason: body.data.varianceReason,
          });
          if (!a.ok) throw Object.assign(new Error(a.message), { status: 400, code: a.code });
          receipt = a;
        }
        const receivedQtyStr = receipt ? (receipt.receivedMilli / 1000).toFixed(3) : null;
        if (
          locked.workflowStatus === "delivery_pending_warehouse" &&
          locked.pendingDeliveryAddToInventory &&
          locked.pendingDeliveryInventoryItemId
        ) {
          await applyStockMovement(tx, {
            inventoryItemId: locked.pendingDeliveryInventoryItemId,
            movementType: "in",
            warehouseId: finishedWarehouseId,
            qty: receivedQtyStr!,
            referenceType: "production",
            referenceId: id,
            notes: isCustomerCancelled(locked) ? lateCancelStockNote(locked) : `إضافة من أمر إنتاج ${locked.orderNumber} (تأكيد استلام المخزن)`,
          });
        }
        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: lockedNewStatus,
            deliveredAt: new Date(),
            deliveredById: user.userId,
            deliveredByName: user.username,
            ...(receipt ? { deliveredQty: receivedQtyStr, deliveryVarianceReason: receipt.reason } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              eq(
                productionWorkflowOrdersTable.workflowStatus,
                locked.workflowStatus,
              ),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم تأكيد التسليم من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.confirm_delivery",
        );
        return up;
      });

      const deliveryDesc =
        newStatus === "delivered_customer" ?
          `تسليم للعميل "${existing.customerName ?? "غير محدد"}"`
        : "تسليم للمخزن";

      await notifyRole("chairman", {
        type: "workflow_delivered",
        title: `اكتمال دورة الإنتاج — أمر ${existing.orderNumber}`,
        body: `✅ اكتملت دورة الإنتاج لأمر "${existing.productName}" (${existing.qty} ${existing.unit}) — تم تأكيد ${deliveryDesc}.\nأكّده: ${user.username}`,
        referenceType: "production_workflow",
        referenceId: id,
      });
      if (existing.deliveryInitiatedById) {
        await notifyUser(existing.deliveryInitiatedById, {
          type: "workflow_delivered",
          title: `تم تأكيد التسليم — أمر ${existing.orderNumber}`,
          body: `تم تأكيد ${deliveryDesc} لأمر الإنتاج "${existing.productName}" بواسطة "${user.username}".`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      if (existing.supervisorId) {
        await notifyUser(existing.supervisorId, {
          type: "workflow_delivered",
          title: `تسليم أمر الإنتاج ${existing.orderNumber}`,
          body: `تم تأكيد ${deliveryDesc} لأمر الإنتاج "${existing.productName}" الذي أشرفت عليه.`,
          referenceType: "production_workflow",
          referenceId: id,
        });
      }
      await notifyPortalWorkflowStatus(existing, {
        type:
          newStatus === "delivered_customer" ? "workflow_delivered" : (
            "workflow_delivered_warehouse"
          ),
        title:
          newStatus === "delivered_customer" ?
            `تم تسليم طلبك — ${existing.orderNumber}`
          : `تم تحديث طلبك — ${existing.orderNumber}`,
        body:
          newStatus === "delivered_customer" ?
            `تم تأكيد تسليم "${existing.productName}" للعميل.`
          : `تم تأكيد استلام "${existing.productName}" في المخزن.`,
      });

      res.json({
        message: `تم تأكيد ${deliveryDesc} بنجاح. اكتملت دورة الإنتاج.`,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

// PATCH /production-workflow/:id/cancel
router.patch(
  "/production-workflow/:id/cancel",
  requireAuth,
  requirePermission("productionWorkflow.cancel"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const user = req.user!;
      // Phase 02 (delivery 3): a cancellation reason is now mandatory on this
      // endpoint too, matching requiredReasonForCanonicalTransition() in
      // domain/production-lifecycle.ts and the acceptance criterion that
      // "every status change has an allowed transition, actor, reason, and
      // audit event." zod raises a 400 with a clear message if it is missing.
      const cancelInput = cancelWorkflowOrderSchema.parse(req.body ?? {});

      const [existing] = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(eq(productionWorkflowOrdersTable.id, id))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الأمر غير موجود" } });
        return;
      }
      if (
        ["delivered_customer", "delivered_warehouse", "cancelled"].includes(
          existing.workflowStatus,
        )
      ) {
        res.status(409).json({
          error: {
            message: `لا يمكن إلغاء الأمر — حالته: "${workflowStatusLabel(existing.workflowStatus)}"`,
          },
        });
        return;
      }

      // ✅ إصلاح حرج: لو الأمر كان وصل لمرحلة خصم مواد فعلي من المخزون
      // (materials_approved / materials_partial أو أي مرحلة بعدها)، الإلغاء
      // كان بيوقف الأمر من غير ما يرجّع أي كمية للمخزون — يعني المخزون
      // يفضل ناقص فعليًا من غير أي أثر إنه اتلغى. الحل: نرجع لسجل حركات
      // المخزون الحقيقي المرتبط بالأمر ده (referenceType="production")
      // ونعكس كل حركة "خصم" لسه ماترجعتش، جوه نفس الـ transaction.
      const updated = await db.transaction(async (tx) => {
        const locked = await lockWorkflowOrder(tx, id);
        if (!locked)
          throw Object.assign(new Error("الأمر غير موجود"), { status: 404 });
        if (
          ["delivered_customer", "delivered_warehouse", "cancelled"].includes(
            locked.workflowStatus,
          )
        ) {
          throw Object.assign(
            new Error("تم إلغاء الأمر أو إغلاقه من جلسة أخرى"),
            { status: 409 },
          );
        }
        assertProductionTransition(locked.workflowStatus, "cancelled");
        const priorDeductions = await tx
          .select()
          .from(stockMovementsTable)
          .where(
            and(
              eq(stockMovementsTable.referenceType, "production"),
              eq(stockMovementsTable.referenceId, id),
              eq(stockMovementsTable.movementType, "out"),
            ),
          );

        for (const mv of priorDeductions) {
          await applyStockMovement(tx, {
            inventoryItemId: mv.inventoryItemId,
            movementType: "in",
            qty: mv.qty,
            referenceType: "production",
            referenceId: id,
            notes: `إرجاع مخزون بسبب إلغاء أمر إنتاج ${locked.orderNumber}`,
          });
        }

        const [up] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: "cancelled",
            cancelledById: user.userId,
            cancelledByName: user.username,
            cancelReason: cancelInput.reason,
            cancelledAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              eq(
                productionWorkflowOrdersTable.workflowStatus,
                locked.workflowStatus,
              ),
            ),
          )
          .returning();
        if (!up)
          throw Object.assign(new Error("تم إلغاء الأمر من جلسة أخرى"), {
            status: 409,
          });
        await auditWorkflowTransition(
          tx,
          user,
          locked,
          up,
          "production_workflow.cancel",
          cancelInput.reason,
        );
        // Recorded on the same ledger the centralized lifecycle transition
        // endpoint (POST /production-workflow/:id/transition) writes to, so
        // the lifecycle timeline and adjustments view show this cancellation
        // even though it went through the stock-reversal-aware endpoint
        // rather than the generic command service (see the delivery-3 report
        // for why cancellation intentionally still has one dedicated route).
        await tx.insert(productionLifecycleAdjustmentsTable).values({
          workflowOrderId: up.id,
          adjustmentType: "cancellation",
          fromStatus: locked.workflowStatus,
          toStatus: "cancelled",
          reason: cancelInput.reason,
          evidence:
            priorDeductions.length > 0
              ? { reversedStockMovements: priorDeductions.length }
              : null,
          actorUserId: user.userId,
          actorName: user.username,
        });
        return up;
      });

      await notifyRoles(
        ["chairman", "production_manager", "warehouse_manager", "supervisor"],
        {
          type: "workflow_cancelled",
          title: `إلغاء أمر الإنتاج ${existing.orderNumber}`,
          body: `تم إلغاء أمر الإنتاج "${existing.productName}" رقم ${existing.orderNumber} بواسطة "${user.username}".`,
          referenceType: "production_workflow",
          referenceId: id,
        },
      );
      await notifyPortalWorkflowStatus(existing, {
        type: "workflow_cancelled",
        title: `تم إلغاء طلبك — ${existing.orderNumber}`,
        body: `تم إلغاء طلب "${existing.productName}". تواصل مع خدمة العملاء لمعرفة التفاصيل.`,
      });

      res.json({
        message:
          "تم إلغاء أمر الإنتاج وإرجاع أي مواد كانت اتخصمت له إلى المخزون.",
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
