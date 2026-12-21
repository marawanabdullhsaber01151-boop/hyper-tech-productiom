/** @format */
/**
 * Production Workflow — نظام دورة الإنتاج المتكاملة
 *
 * مراحل الدورة:
 *  1. awaiting_operations_claim — في انتظار بوابة مدير التشغيل
 *  2. claimed          — تم استلام السطر بواسطة مدير التشغيل/المبيعات
 *  3. materials_requested — المشرف طلب المواد الخام من مدير المخازن
 *  4. materials_approved  — مدير المخازن وافق (كامل) → تم الخصم من المخزون
 *  5. materials_partial   — مدير المخازن وافق جزئياً
 *  6. materials_rejected  — مدير المخازن رفض
 *  7. in_production       — المشرف بدأ الإنتاج (بعد تعيين المهندس ومراقب الجودة)
 *  8. quality_check       — مراقب الجودة يفحص الإنتاج
 *  9. completed           — مراقب الجودة أبلغ باكتمال الإنتاج
 * 10. delivered_customer  — مدير الإنتاج سلّم للعميل
 * 11. delivered_warehouse — مدير الإنتاج سلّم للمخزن
 * 12. cancelled           — ملغي
 */

import {
  pgTable,
  serial,
  text,
  numeric,
  integer,
  timestamp,
  date,
  jsonb,
  boolean,
  bigint,
} from "drizzle-orm/pg-core";

import { z } from "zod";
import { bomRecipesTable } from "./bom";
import { salesOrdersTable } from "./sales";
import { portalCustomersTable } from "./portal-customers";

// ─── جدول أوامر الإنتاج الموسّع بدورة الإنتاج ───────────────────────────────
export const productionWorkflowOrdersTable = pgTable(
  "production_workflow_orders",
  {
    id: serial("id").primaryKey(),

    // ─── معلومات أمر الإنتاج الأساسية ───────────────────────────────────────
    orderNumber: text("order_number").notNull().unique(),
    workflowStatus: text("workflow_status")
      .notNull()
      .default("awaiting_operations_claim"),
    // Phase 02: immutable canonical identity and revision counter. The
    // existing workflowStatus remains the compatibility-facing status field.
    lifecycleRevision: integer("lifecycle_revision").notNull().default(0),
    canonicalSourceType: text("canonical_source_type"),
    canonicalSourceId: integer("canonical_source_id"),
    canonicalSourceRevision: integer("canonical_source_revision"),
    sourceReference: text("source_reference"),
    productSnapshot: jsonb("product_snapshot"),
    bomSnapshot: jsonb("bom_snapshot"),
    routingSnapshot: jsonb("routing_snapshot"),
    customerRequirementSnapshot: jsonb("customer_requirement_snapshot"),
    quantitySnapshot: jsonb("quantity_snapshot"),
    dueDateSnapshot: date("due_date_snapshot", { mode: "string" }),
    prioritySnapshot: text("priority_snapshot"),
    snapshotHash: text("snapshot_hash"),
    rootWorkflowOrderId: integer("root_workflow_order_id"),
    splitSequence: integer("split_sequence"),
    closureEvidence: jsonb("closure_evidence"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedById: integer("closed_by_id"),
    // Phase 4: explicit Operations Manager gate. These are intentionally
    // stored on each line so ownership is queryable, not inferred.
    claimedById: integer("claimed_by_id"),
    claimedByName: text("claimed_by_name"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),

    // ─── مصدر الطلب (طلب العميل) ─────────────────────────────────────────────
    salesOrderId: integer("sales_order_id").references(
      () => salesOrdersTable.id,
    ),
    parentWorkflowOrderId: integer("parent_workflow_order_id"),
    rootSalesOrderId: integer("root_sales_order_id").references(() => salesOrdersTable.id),
    sourceType: text("source_type"),
    salesOrderRef: text("sales_order_ref"), // رقم أمر البيع
    customerName: text("customer_name"), // اسم العميل (للمشرف فقط — بدون تفاصيل مالية)
    customerPhone: text("customer_phone"),
    customerEmail: text("customer_email"),
    orderSource: text("order_source"), // "website" أو "direct" — مرجعي بس، لا صفحة ولا صلاحيات لمسؤول الموقع
    orderDetails: text("order_details"), // تفاصيل الطلب المرسلة للمشرف
    // namespace مستقل لملكية أوامر بوابة العملاء؛ createdById يظل للتوافق القديم
    portalCustomerId: integer("portal_customer_id").references(
      () => portalCustomersTable.id,
    ),

    // ─── منشئ الطلب (محاسب / مدير) ──────────────────────────────────────────
    createdById: integer("created_by_id").notNull(),
    createdByName: text("created_by_name").notNull(),
    // Plan 02: who created it — "staff" (system_users) or "portal_member".
    // created_by_id of a portal order is a company id, NOT a system user id.
    createdByKind: text("created_by_kind"),
    submittedByMemberId: integer("submitted_by_member_id"),
    cancelledByMemberId: integer("cancelled_by_member_id"),
    // Plan 02: the workflow status the order was in when it was cancelled.
    cancelStage: text("cancel_stage"),

    // ─── المنتج وكمية الإنتاج ─────────────────────────────────────────────────
    bomRecipeId: integer("bom_recipe_id").references(() => bomRecipesTable.id),
    productName: text("product_name").notNull(),
    qty: numeric("qty", { precision: 12, scale: 3 }).notNull(),
    // ADR 0068: طول المنتج بالمتر (يدخل في معادلة الخامات)؛ null = الوصفة غير معتمدة على الطول
    lengthM: numeric("length_m", { precision: 8, scale: 3 }),
    // ADR 0069: تكلفة الخامات المجمّدة وقت الإنشاء بالقروش (للأدوار المصرّح لها بس)؛ null = التفكيك مش ممكن
    frozenCostPiasters: bigint("frozen_cost_piasters", { mode: "number" }),
    /** ADR 0072: الأمر الأصل اللي اتعمل الوسيط عشانه (null = وسيط مستقل). FK ذاتي في الهجرة 0129. */
    parentOrderId: integer("parent_order_id"),
    unit: text("unit").notNull().default("وحدة"),
    // 42ب: عدد القطع في الكرتونة وقت الطلب (NULL = مفيش كرتونة صالحة). الكمية نفسها دايمًا بالقطع.
    piecesPerCarton: integer("pieces_per_carton"),
    // 42ج: شروط الدفع وقت الطلب (cash | credit_15 | credit_30 | credit_60). NULL = قبل الميزة (نقدي في العرض).
    paymentTerms: text("payment_terms"),
    priority: text("priority").notNull().default("normal"),
    neededBy: date("needed_by", { mode: "string" }),
    notes: text("notes"),

    // ─── مشرف الإنتاج ────────────────────────────────────────────────────────
    supervisorId: integer("supervisor_id"),
    supervisorName: text("supervisor_name"),
    supervisorAcceptedAt: timestamp("supervisor_accepted_at", {
      withTimezone: true,
    }),
    supervisorNotes: text("supervisor_notes"),

    // ─── طلب المواد الخام ────────────────────────────────────────────────────
    // requestedMaterials: مصفوفة JSON: [{inventoryItemId, materialName, requestedQty, unit}]
    requestedMaterials: jsonb("requested_materials").default("[]"),
    materialRequestId: integer("material_request_id"), // رابط لجدول production_requests
    materialsRequestedAt: timestamp("materials_requested_at", {
      withTimezone: true,
    }),

    // ─── قرار مدير المخازن ───────────────────────────────────────────────────
    warehouseManagerId: integer("warehouse_manager_id"),
    warehouseManagerName: text("warehouse_manager_name"),
    warehouseDecision: text("warehouse_decision"), // approve / partial / reject
    warehouseApprovedQty: numeric("warehouse_approved_qty", {
      precision: 12,
      scale: 3,
    }),
    warehouseComment: text("warehouse_comment"),
    warehouseDecidedAt: timestamp("warehouse_decided_at", {
      withTimezone: true,
    }),

    // ─── تعيين الفريق (بعد موافقة المخازن) ──────────────────────────────────
    assignedEngineerId: integer("assigned_engineer_id"),
    assignedEngineerName: text("assigned_engineer_name"),
    qualityControllerUserId: integer("quality_controller_user_id"),
    qualityControllerName: text("quality_controller_name"),
    teamAssignedAt: timestamp("team_assigned_at", { withTimezone: true }),
    productionLine: text("production_line"), // خط الإنتاج — يحدده مدير الإنتاج عند الاستلام
    operationalStatus: text("operational_status"), // "running" أو "pending"
    pendingReason: text("pending_reason"), // سبب التعليق (إجباري لو operationalStatus = pending)
    receivedByUserId: integer("received_by_user_id"), // مدير الإنتاج اللي استلم الطلب
    receivedByName: text("received_by_name"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    currentStage: text("current_stage"), // line_setup / manufacturing / assembly_packing / ready_for_quality

    // ─── مرحلة الجودة ────────────────────────────────────────────────────────
    qualityStatus: text("quality_status").default("pending"), // pending / in_progress / passed / failed
    qualityNotes: text("quality_notes"),
    qualityDoneAt: timestamp("quality_done_at", { withTimezone: true }),
    qualityReportedById: integer("quality_reported_by_id"),
    qualityReportedByName: text("quality_reported_by_name"),

    // ─── التسليم النهائي (مدير الإنتاج) ─────────────────────────────────────
    deliveryType: text("delivery_type"), // customer / warehouse
    // W6: customer (أمر عميل، الافتراضي) | internal_wip (أمر داخلي لمنتج وسيط: مالوش عميل ومابيتسلّمش للعميل)
    orderKind: text("order_kind").notNull().default("customer"),
    deliveryNotes: text("delivery_notes"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deliveredById: integer("delivered_by_id"),
    deliveredByName: text("delivered_by_name"),
    deliveryInitiatedById: integer("delivery_initiated_by_id"),
    deliveryInitiatedByName: text("delivery_initiated_by_name"),
    deliveryInitiatedAt: timestamp("delivery_initiated_at", {
      withTimezone: true,
    }),
    pendingDeliveryInventoryItemId: integer(
      "pending_delivery_inventory_item_id",
    ),
    pendingDeliveryAddToInventory: boolean(
      "pending_delivery_add_to_inventory",
    ).default(false),
    // T2 (ADR 0073): الكمية الفعلية اللي الأمين استلمها + سبب الفرق لو خرج عن السماح
    deliveredQty: numeric("delivered_qty", { precision: 14, scale: 3 }),
    deliveryVarianceReason: text("delivery_variance_reason"),

    // ─── تواريخ عامة ─────────────────────────────────────────────────────────
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),

    // ─── Phase 3: تاريخ التسليم المقترح تلقائيًا + تسعير مرجعي لكل سطر ────────
    // suggestedDueDate: ناتج src/lib/dueDateSuggestion.ts وقت إنشاء الطلب —
    // بيفضل زي ما هو حتى لو neededBy اتغيّر بعدين، عشان نقدر نقارن "المقترح"
    // بـ"الفعلي" لاحقًا. neededBy نفسه هو التاريخ الحالي/الفعلي المعمول به
    // (يبدأ = suggestedDueDate، وممكن يتغيّر لو المبيعات عدّلته يدويًا).
    suggestedDueDate: date("suggested_due_date", { mode: "string" }),
    dueDateOverriddenById: integer("due_date_overridden_by_id"),
    dueDateOverriddenByName: text("due_date_overridden_by_name"),
    dueDateOverrideReason: text("due_date_override_reason"),
    dueDateOverriddenAt: timestamp("due_date_overridden_at", {
      withTimezone: true,
    }),
    // تسعير مرجعي فقط — مايتحسبش في أي فاتورة ولا رصيد ولا محاسبة. القيمة
    // الحقيقية للفاتورة لسه بتتحدد يدويًا وقت مراجعة المبيعات (بدون تغيير).
    referenceUnitPrice: numeric("reference_unit_price", {
      precision: 12,
      scale: 2,
    }),
    referenceLineTotal: numeric("reference_line_total", {
      precision: 12,
      scale: 2,
    }),
    // عرض سعر (45أ): لو السطر اتولّد من عرض، السعر المتفق عليه مقفول وقت مراجعة المبيعات.
    quoteId: integer("quote_id"),
    agreedUnitPrice: numeric("agreed_unit_price", { precision: 12, scale: 2 }),
    /** اتفاقية سعر (45ب) اتطبقت على السطر ده. */
    agreementId: integer("agreement_id"),
    // Phase 3: طريقة التسليم المحسوبة تلقائيًا من src/lib/deliveryMethod.ts
    // (بالإضافة لـ deliveryType الموجود أصلًا، اللي بيتسجل وقت التسليم
    // الفعلي من مدير الإنتاج — القيمتين منفصلتين عمدًا: دي اقتراح مبكر،
    // وده القرار النهائي وقت التنفيذ).
    suggestedDeliveryMethod: text("suggested_delivery_method"), // customer / warehouse
    deliveryMethodOverriddenById: integer("delivery_method_overridden_by_id"),
    deliveryMethodOverriddenByName: text("delivery_method_overridden_by_name"),
    deliveryMethodOverrideReason: text("delivery_method_override_reason"),
    deliveryMethodOverriddenAt: timestamp("delivery_method_overridden_at", {
      withTimezone: true,
    }),
    // Phase 3: إلغاء ما قبل الإنتاج — راجع src/lib/cancellation.ts للحارس
    // اللي بيمنع الإلغاء بعد عبور حدود "in_production".
    cancelledById: integer("cancelled_by_id"),
    cancelledByName: text("cancelled_by_name"),
    cancelledByRole: text("cancelled_by_role"), // "customer" أو دور الموظف
    cancelReason: text("cancel_reason"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    // ADR 0066: إلغاء العميل بعد بداية التنفيذ = الإنتاج بيكمل (الحالة ما بتبقاش cancelled) والناتج بيدخل المخزن حر.
    customerCancelledAt: timestamp("customer_cancelled_at", { withTimezone: true }),
    customerCancelStage: text("customer_cancel_stage"),
    customerCancelReason: text("customer_cancel_reason"),
    customerCancelledByMemberId: integer("customer_cancelled_by_member_id"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

// ─── Zod Schemas ──────────────────────────────────────────────────────────────

/** طول المنتج بالمتر (ADR 0068): رقم موجب بحد أقصى 3 خانات عشرية و1000 متر. */
export const lengthMSchema = z
  .string()
  .regex(/^\d{1,5}(\.\d{1,3})?$/, "الطول لازم يكون رقم موجب")
  .refine((v) => Number(v) > 0 && Number(v) <= 1000, "الطول لازم يكون بين صفر و1000 متر");

export const createWorkflowOrderSchema = z.object({
  productName: z.string().optional(), // ✅ يُتجاهل — الاسم دايمًا مُشتق من الوصفة نفسها
  qty: z.string().min(1, "الكمية مطلوبة"),
  lengthM: lengthMSchema.optional().nullable(),
  unit: z.string().default("وحدة"),
  bomRecipeId: z.number({ required_error: "لازم تختار منتج له وصفة تصنيع" }),
  salesOrderId: z.number().optional().nullable(),
  salesOrderRef: z.string().optional().nullable(),
  customerName: z.string().min(1, "اسم العميل مطلوب"),
  customerPhone: z.string().optional().nullable(),
  customerEmail: z.string().email().optional().nullable().or(z.literal("")),
  orderSource: z.enum(["website", "direct"]).default("direct"),
  orderDetails: z.string().optional().nullable(),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  neededBy: z.string().min(1, "تاريخ التسليم مطلوب"),
  notes: z.string().optional().nullable(),
});

/** W6: أمر إنتاج داخلي لمنتج وسيط: من غير عميل ولا أمر بيع. */
export const createInternalOrderSchema = z.object({
  qty: z.string().min(1, "الكمية مطلوبة"),
  lengthM: lengthMSchema.optional().nullable(),
  /** ADR 0072: الأمر اللي الوسيط ده معمول عشانه (اختياري). */
  forOrderId: z.number().int().positive().optional().nullable(),
  unit: z.string().default("وحدة"),
  bomRecipeId: z.number({ required_error: "لازم تختار منتج وسيط له وصفة تصنيع" }),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  neededBy: z.string().min(1, "التاريخ المطلوب مطلوب"),
  notes: z.string().max(1000).optional().nullable(),
});

export const supervisorAcceptSchema = z.object({
  notes: z.string().optional().nullable(),
});

// ✅ استلام مدير الإنتاج للطلب: يعيّن المشرف ومراقب الجودة (من حسابات حقيقية بالـ id، مش نص حر) وخط الإنتاج وتاريخ البداية
export const receiveOrderSchema = z
  .object({
    supervisorId: z.number({ required_error: "لازم تختار المشرف من القائمة" }),
    qualityControllerUserId: z.number({
      required_error: "لازم تختار مراقب الجودة من القائمة",
    }),
    productionLine: z.string().min(1, "خط الإنتاج مطلوب"),
    startDate: z.string().min(1, "تاريخ بداية الإنتاج مطلوب"),
    operationalStatus: z.enum(["running", "pending"]),
    pendingReason: z.string().optional().nullable(),
  })
  .refine(
    (d) => d.operationalStatus !== "pending" || !!d.pendingReason?.trim(),
    {
      message: "سبب التعليق مطلوب عند اختيار حالة معلّق",
      path: ["pendingReason"],
    },
  );

export const changeNeededBySchema = z.object({
  neededBy: z.string().min(1, "تاريخ التسليم مطلوب"),
  reason: z.string().optional().nullable(),
});

export const requestMaterialsSchema = z.object({
  materials: z
    .array(
      z.object({
        inventoryItemId: z.number().optional().nullable(),
        materialName: z.string().min(1),
        requestedQty: z.string(),
        unit: z.string().default("وحدة"),
      }),
    )
    .min(1, "يجب تحديد مادة واحدة على الأقل"),
  notes: z.string().optional().nullable(),
});

export const warehouseWorkflowActionSchema = z.object({
  action: z.enum(["approve", "partial", "reject"]),
  approvedQty: z.string().optional().nullable(),
  comment: z.string().optional().nullable(),
  // تفاصيل الموافقة على كل مادة (في حالة partial)
  materialDecisions: z
    .array(
      z.object({
        materialName: z.string(),
        inventoryItemId: z.number().optional().nullable(),
        approvedQty: z.string(),
        unit: z.string().default("وحدة"),
      }),
    )
    .optional(),
  // مخزن المصدر لكل خامة (اختياري): من غيره السيرفر بيختار مخزن واحد يغطي الكمية.
  sources: z.array(z.object({ inventoryItemId: z.number().int().positive(), warehouseId: z.number().int().positive() })).max(200).optional(),
});

export const assignTeamSchema = z.object({
  assignedEngineerId: z.number().optional().nullable(),
  assignedEngineerName: z.string().min(1, "اسم المهندس مطلوب"),
  qualityControllerUserId: z.number().optional().nullable(),
  qualityControllerName: z.string().min(1, "اسم مراقب الجودة مطلوب"),
  startDate: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const qualityDoneSchema = z.object({
  qualityStatus: z.enum(["passed", "failed"]),
  qualityNotes: z.string().optional().nullable(),
  performanceRating: z.number().min(1).max(5).optional().nullable(), // تقييم اختياري للمشرف/الفريق
  // ✅ منقولة من صفحة مراقبة الجودة القديمة
  sampleSize: z.number().int().min(0).optional().nullable(),
  samplePassedCount: z.number().int().min(0).optional().nullable(),
  sampleFailedCount: z.number().int().min(0).optional().nullable(),
  defectTags: z.array(z.string()).optional().default([]),
  checklist: z
    .array(z.object({ label: z.string(), ok: z.boolean() }))
    .optional()
    .default([]),
});

export const deliverProductSchema = z.object({
  deliveryType: z.enum(["customer", "warehouse"]),
  deliveryNotes: z.string().optional().nullable(),
  endDate: z.string().optional().nullable(),
  // لو تسليم للمخزن: إضافة المنتج النهائي
  inventoryItemId: z.number().optional().nullable(),
  addToInventory: z.boolean().optional().default(false),
});

// Phase 02 (delivery 3): cancellation through the legacy-compatible
// /production-workflow/:id/cancel endpoint must carry the same mandatory
// reason and evidence trail as the centralized lifecycle command service
// (domain/production-lifecycle.ts → requiredReasonForCanonicalTransition).
// This is the one place a cancel reason is accepted for this route; do not
// add a second, looser schema elsewhere for the same endpoint.
export const cancelWorkflowOrderSchema = z.object({
  reason: z.string().trim().min(3, "سبب إلغاء أمر الإنتاج مطلوب"),
});

export type ProductionWorkflowOrder =
  typeof productionWorkflowOrdersTable.$inferSelect;
export type CreateWorkflowOrder = z.infer<typeof createWorkflowOrderSchema>;
