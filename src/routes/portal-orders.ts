/** @format */
/**
 * Portal Order Reviews (Staff-side) — مراجعة طلبات بوابة العملاء
 *
 * أي موظف عنده صلاحية المبيعات (hr/manager/admin/chairman) يقدر:
 *  - يشوف كل الطلبات الجديدة اللي جاية من البوابة ولسه ما اتراجعتش
 *  - يأكدها (بعد ما يحدد سعر كل صنف) → يتولّد أمر بيع (فاتورة) تلقائيًا
 *    مربوط بالعميل الحقيقي، وأوامر الإنتاج بتتربط بيه
 *  - يرفضها بسبب إجباري
 *  - في الحالتين، يقدر يكتب رد يشوفه العميل في صفحة "طلباتي"
 */
import { Router, Request, Response, NextFunction } from "express";
import { eq, and, sql, desc, isNotNull, inArray } from "drizzle-orm";
import { db } from "../db";
import {
  productionWorkflowOrdersTable,
  portalOrderReviewsTable,
  confirmPortalBatchSchema,
  rejectPortalBatchSchema,
  portalCustomersTable,
  salesOrdersTable,
  salesOrderItemsTable,
  bomRecipesTable,
} from "../db/schema";
import { requireAuth, requireRole } from "../middleware/auth";
import { getAssignedSalesByCustomerId } from "../lib/salesAssignment";
import { PERMISSIONS } from "../lib/permissions";
import { notifyRole, notifyRoles } from "../lib/notifications";
import { notifyPortalCustomer } from "../lib/portalNotifications";
import { sendCustomerAlert } from "../lib/otpDelivery";
import { logger } from "../lib/logger";
import { assertCancellable, CANCELLABLE_WORKFLOW_STATUSES } from "../lib/cancellation";
import { writeAuditEvent } from "../lib/governance";
import { claimOperationsLine } from "../lib/operations-claim";
import { createApprovalRequest } from "../lib/approvals";
import { z } from "zod";
import { MoneyError, priceLines } from "../lib/money";
import { runAfterCommit } from "../lib/afterCommit";
import { agreedPriceIssue } from "../lib/priceQuoteCore";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const router = Router();

export function isBatchReviewUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; constraint?: string };
  return (
    candidate?.code === "23505" &&
    candidate.constraint === "portal_order_reviews_batch_ref_unique"
  );
}

const batchReviewConflictMessage =
  "الإرسالية دي تمت مراجعتها بالفعل من موظف تاني في نفس اللحظة";

async function generateSalesOrderNumber(tx: Transaction): Promise<string> {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const prefix = `SO-${yy}${mm}`;

  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`sales_order_${yy}${mm}`}))`,
  );

  const [row] = await tx
    .select({ num: salesOrdersTable.orderNumber })
    .from(salesOrdersTable)
    .where(sql`${salesOrdersTable.orderNumber} LIKE ${prefix + "-%"}`)
    .orderBy(desc(salesOrdersTable.createdAt))
    .limit(1);

  const seq =
    row ? (parseInt(row.num.split("-").pop() ?? "0", 10) || 0) + 1 : 1;
  return `${prefix}-${String(seq).padStart(4, "0")}`;
}

/* ============================================================
   GET /portal-orders/pending — كل الإرساليات الجاية من البوابة ولسه محتاجة مراجعة
============================================================ */
router.get(
  "/portal-orders/pending",
  requireAuth,
  requireRole(...PERMISSIONS.sales.write),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const requestedPage = Number(req.query.page ?? 1);
      const requestedLimit = Number(req.query.limit ?? 20);
      const page =
        Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
      const limit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 50)
          : 20;
      const offset = (page - 1) * limit;

      // الإرسالية = salesOrderRef (أو SINGLE-<id> للقديم). الترقيم هنا على مستوى الإرسالية، والمراجَع
      // منها بيتستبعد في SQL (NOT EXISTS) — قبل كده كان بيجيب limit×10 صف بـoffset=limit (ترقيم غلط
      // وصفحات متداخلة)، وبيحمّل جدول المراجعات كله في الذاكرة مع كل طلب.
      const batchRefExpr = sql<string>`COALESCE(NULLIF(${productionWorkflowOrdersTable.salesOrderRef}, ''), 'SINGLE-' || ${productionWorkflowOrdersTable.id}::text)`;
      const latestSubmitted = sql`max(${productionWorkflowOrdersTable.createdAt})`;
      const pendingRefs = await db
        .select({ ref: batchRefExpr })
        .from(productionWorkflowOrdersTable)
        .where(
          and(
            isNotNull(productionWorkflowOrdersTable.portalCustomerId),
            sql`NOT EXISTS (SELECT 1 FROM ${portalOrderReviewsTable} WHERE ${portalOrderReviewsTable.batchRef} = ${batchRefExpr})`,
          ),
        )
        .groupBy(batchRefExpr)
        .orderBy(desc(latestSubmitted))
        .limit(limit)
        .offset(offset);

      const refs = pendingRefs.map((r) => r.ref);
      const orders = refs.length
        ? await db
            .select()
            .from(productionWorkflowOrdersTable)
            .where(
              and(
                isNotNull(productionWorkflowOrdersTable.portalCustomerId),
                sql`${batchRefExpr} IN (${sql.join(refs.map((ref) => sql`${ref}`), sql`, `)})`,
              ),
            )
            .orderBy(desc(productionWorkflowOrdersTable.createdAt))
        : [];

      // تجميع بصري حسب الإرسالية — كل إرسالية ممكن فيها أكتر من صنف (بترتيب الأحدث أولًا)
      const grouped = new Map<string, typeof orders>();
      for (const order of orders) {
        const ref = order.salesOrderRef || `SINGLE-${order.id}`;
        if (!grouped.has(ref)) grouped.set(ref, []);
        grouped.get(ref)!.push(order);
      }
      const batches = new Map<string, typeof orders>(
        refs.filter((ref) => grouped.has(ref)).map((ref) => [ref, grouped.get(ref)!] as const),
      );

      const data = Array.from(batches.entries()).map(([batchRef, items]) => ({
          batchRef,
          customerName: items[0].customerName,
          customerPhone: items[0].customerPhone,
          portalCustomerId: items[0].portalCustomerId,
          priority: items[0].priority,
          neededBy: items[0].neededBy,
          notes: items[0].notes,
          submittedAt: items[0].createdAt,
          items: items.map((i) => ({
            id: i.id,
            productName: i.productName,
            qty: i.qty,
            unit: i.unit,
            bomRecipeId: i.bomRecipeId,
            // Phase 3: بيانات مساعدة للمراجعة — الموظف يقدر يشوفها ويقرر
            // يسيبها زي ما هي أو يعدّلها (dueDateOverride/deliveryMethodOverride
            // في POST /portal-orders/:batchRef/confirm).
            neededBy: i.neededBy,
            suggestedDueDate: i.suggestedDueDate,
            referenceUnitPrice: i.referenceUnitPrice,
            referenceLineTotal: i.referenceLineTotal,
            suggestedDeliveryMethod: i.suggestedDeliveryMethod,
          })),
        }));

      // Phase 7 (Governance & Portal project): اسم مسؤول المبيعات لكل عميل،
      // باستعلام إضافي واحد بس لكل العملاء الظاهرين في الصفحة دي — مش
      // استعلام منفصل لكل إرسالية (شوف src/lib/salesAssignment.ts).
      const assignedByCustomer = await getAssignedSalesByCustomerId(
        data.map((d) => d.portalCustomerId).filter((id): id is number => Boolean(id)),
      );
      const dataWithAssignment = data.map((d) => ({
        ...d,
        assignedSales: d.portalCustomerId
          ? assignedByCustomer.get(d.portalCustomerId) ?? null
          : null,
      }));
      res.json(dataWithAssignment);
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal-orders/:batchRef/confirm — تأكيد الإرسالية + توليد فاتورة تلقائية
============================================================ */
router.post(
  "/portal-orders/:batchRef/confirm",
  requireAuth,
  requireRole(...PERMISSIONS.sales.write),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const batchRef = String(req.params.batchRef);
      const data = confirmPortalBatchSchema.parse(req.body);

      const result = await db.transaction(async (tx: Transaction) => {
        // Lock the stable workflow rows for this batch before checking the
        // review. This serializes two staff decisions for the same batch while
        // keeping the unique constraint as a final database safety net.
        const orders = await tx
          .select()
          .from(productionWorkflowOrdersTable)
          .where(
            and(
              eq(productionWorkflowOrdersTable.salesOrderRef, batchRef),
              isNotNull(productionWorkflowOrdersTable.portalCustomerId),
            ),
          )
          .for("update");

        if (orders.length === 0) {
          throw Object.assign(new Error("الإرسالية غير موجودة"), {
            status: 404,
          });
        }

        // كل صنف في الطلب لازم يكون له سعر محدد من الموظف
        const priceMap = new Map(
          data.items.map((i) => [i.workflowOrderId, i.unitPrice]),
        );
        const portalSalesClaimedOrderIds: number[] = [];
        for (const order of orders) {
          if (!priceMap.has(order.id)) {
            throw Object.assign(
              new Error(
                `محتاج تحدد سعر لكل صنف — ناقص سعر لـ "${order.productName}"`,
              ),
              { status: 400 },
            );
          }
        }

        // سعر متفق عليه في عرض سعر (45أ): مقفول، لازم يتطابق بالقرش.
        for (const order of orders) {
          const locked = agreedPriceIssue(order.agreedUnitPrice, priceMap.get(order.id)!);
          if (locked !== null) {
            throw Object.assign(new Error(`السعر متفق عليه في عرض سعر (${locked} جنيه) ومينفعش يتغيّر لـ "${order.productName}"`), { status: 400 });
          }
        }

        const [existingReview] = await tx
          .select()
          .from(portalOrderReviewsTable)
          .where(eq(portalOrderReviewsTable.batchRef, batchRef))
          .limit(1);
        if (existingReview) {
          throw Object.assign(new Error(batchReviewConflictMessage), {
            status: 409,
          });
        }

        // ✅ لازم نلاقي جهة الاتصال الحقيقية بتاعة العميل (اتعملت تلقائيًا وقت التسجيل)
        const [portalCustomer] = await tx
          .select()
          .from(portalCustomersTable)
          .where(eq(portalCustomersTable.id, orders[0].portalCustomerId!))
          .limit(1);

        const orderNumber = await generateSalesOrderNumber(tx);
        // الفلوس بأرقام صحيحة: إجمالي كل سطر يتقرّب مرة واحدة، والإجمالي = مجموع السطور
        // (قبل كده Number + toFixed على الإجمالي بس، فالفاتورة ممكن تختلف عن مجموع سطورها بـ٠٫٠١).
        let priced: {
          lines: Array<{ id: number; qty: string; unitPrice: string; total: string }>;
          subtotal: string;
        };
        try {
          priced = priceLines(
            orders.map((o) => ({ id: o.id, qty: o.qty, unitPrice: priceMap.get(o.id)! })),
          );
        } catch (error) {
          if (error instanceof MoneyError) {
            throw Object.assign(new Error(`سعر أو كمية غير صالحة: ${error.message}`), { status: 400 });
          }
          throw error;
        }
        const subtotal = priced.subtotal;
        const lineTotals = new Map(priced.lines.map((l) => [l.id, l.total]));

        // ✅ الفاتورة التلقائية — أمر بيع حقيقي بحالة "draft"، عشان الموظف يراجعها
        // ويحوّلها لـ"مؤكد" وقت التسليم الفعلي من صفحة المبيعات العادية (مش بيتأثر
        // على المخزون أو رصيد العميل إلا وقت ما تتفعّل رسميًا من هناك)
        const [salesOrder] = await tx
          .insert(salesOrdersTable)
          .values({
            orderNumber,
            contactId: portalCustomer?.contactId ?? null,
            channel: "website",
            date: new Date().toISOString().slice(0, 10),
            dueDate: data.expectedDelivery ?? null,
            status: "draft",
            notes: `تم إنشاؤها تلقائيًا من طلب بوابة العملاء (${batchRef})`,
            subtotal,
            total: subtotal,
          })
          .returning();

        // ✅ إصلاح: أوامر البيع اللي بتتعمل من مسار البوابة كانت بتتعمل
        // "draft" وتقف، من غير ما تعدّي بنفس بوابة اعتماد المبيعات
        // (sales.approve) اللي كل فاتورة عادية من شاشة المبيعات بتعديها —
        // فكانت بتفضل "مسودة" للأبد من غير ما حد يقدر يعتمدها من قائمة
        // الاعتمادات المعلّقة. دلوقتي بتاخد نفس المعاملة بالظبط.
        const approval = await createApprovalRequest(
          {
            actionKey: "sales.approve",
            resourceType: "sales_order",
            resourceId: salesOrder.id,
            amount: Number(subtotal),
            requestedBy: req.user!.userId,
            metadata: { orderNumber: salesOrder.orderNumber, batchRef, originalStatus: salesOrder.status },
          },
          tx,
        );
        let approvalRequestId: number | null = null;
        if (approval) {
          await tx
            .update(salesOrdersTable)
            .set({ status: "pending_approval", updatedAt: new Date() })
            .where(eq(salesOrdersTable.id, salesOrder.id));
          salesOrder.status = "pending_approval";
          approvalRequestId = approval.request.id;
        }
        await writeAuditEvent({
          executor: tx,
          actorUserId: req.user!.userId,
          actorName: req.user!.username,
          actionKey: "sales.create",
          resourceType: "sales_order",
          resourceId: salesOrder.id,
          afterData: { ...salesOrder, source: "portal_order", batchRef },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        for (const order of orders) {
          const unitPrice = priceMap.get(order.id)!;
          await tx.insert(salesOrderItemsTable).values({
            orderId: salesOrder.id,
            description: order.productName,
            qty: order.qty,
            unitPrice,
            total: lineTotals.get(order.id)!,
          });

          // ✅ الربط الفعلي بين أمر الإنتاج والفاتورة
          const overrideInput = data.items.find(
            (i) => i.workflowOrderId === order.id,
          );
          const updateValues: Record<string, unknown> = {
            salesOrderId: salesOrder.id,
          };
          // Phase 3: تطبيق تعديل مبيعات البوابة على تاريخ/طريقة التسليم لو
          // اتبعتوا مع الطلب. لو مفيش تعديل، الاقتراح التلقائي الأصلي يفضل
          // كما هو (neededBy/suggestedDeliveryMethod اتحطوا وقت الإرسال).
          if (overrideInput?.dueDateOverride) {
            updateValues.neededBy = overrideInput.dueDateOverride;
            updateValues.dueDateOverriddenById = req.user!.userId;
            updateValues.dueDateOverriddenByName = req.user!.username;
            updateValues.dueDateOverrideReason =
              overrideInput.overrideReason ?? null;
            updateValues.dueDateOverriddenAt = new Date();
          }
          if (overrideInput?.deliveryMethodOverride) {
            updateValues.suggestedDeliveryMethod =
              overrideInput.deliveryMethodOverride;
            updateValues.deliveryMethodOverriddenById = req.user!.userId;
            updateValues.deliveryMethodOverriddenByName = req.user!.username;
            updateValues.deliveryMethodOverrideReason =
              overrideInput.overrideReason ?? null;
            updateValues.deliveryMethodOverriddenAt = new Date();
          }
          await tx
            .update(productionWorkflowOrdersTable)
            .set(updateValues)
            .where(eq(productionWorkflowOrdersTable.id, order.id));

          // Confirmation is the portal-sales "push forward" trigger. If the
          // Operations Manager already pulled the line, keep that ownership;
          // otherwise claim it atomically here.
          if (order.workflowStatus === "awaiting_operations_claim") {
            await claimOperationsLine(tx, {
              orderId: order.id,
              actorUserId: req.user!.userId,
              actorName: req.user!.username,
              actionKey: "production_workflow.claimed_by_portal_sales",
              reason: "تأكيد طلب بوابة العملاء من المبيعات",
              ipAddress: req.ip,
              userAgent: req.get("user-agent"),
            });
            portalSalesClaimedOrderIds.push(order.id);
          }

          if (overrideInput?.dueDateOverride || overrideInput?.deliveryMethodOverride) {
            await writeAuditEvent({
              executor: tx,
              actorUserId: req.user!.userId,
              actorName: req.user!.username,
              actionKey: "portal_orders.override",
              resourceType: "production_workflow",
              resourceId: order.id,
              beforeData: {
                neededBy: order.neededBy,
                suggestedDeliveryMethod: order.suggestedDeliveryMethod,
              },
              afterData: {
                neededBy: updateValues.neededBy ?? order.neededBy,
                suggestedDeliveryMethod:
                  updateValues.suggestedDeliveryMethod ??
                  order.suggestedDeliveryMethod,
              },
              reason: overrideInput?.overrideReason ?? "تعديل يدوي وقت مراجعة طلب البوابة",
              ipAddress: req.ip,
              userAgent: req.get("user-agent"),
            });
          }
        }

        const [review] = await tx
          .insert(portalOrderReviewsTable)
          .values({
            batchRef,
            status: "confirmed",
            replyMessage: data.replyMessage ?? null,
            expectedDelivery: data.expectedDelivery ?? null,
            salesOrderId: salesOrder.id,
            reviewedById: req.user!.userId,
            reviewedByName: req.user!.username,
          })
          .returning();

        return { salesOrder, review, orders, portalSalesClaimedOrderIds };
      });

      const { orders, portalSalesClaimedOrderIds, ...reviewResult } = result;
      const customerName = orders[0].customerName || "عميل البوابة";
      // العملية اتسجّلت فعلًا (الـtransaction خلص). أي فشل في إشعار بعد كده يتسجّل في اللوج بس،
      // ومايرجّعش 500 للموظف (كان بيحصل: العميل يعيد المحاولة فيلاقي «اتراجعت بالفعل»).
      await runAfterCommit([
        ...(portalSalesClaimedOrderIds.length > 0
          ? [
              {
                label: "notify operations_manager: line awaiting claim",
                run: () =>
                  notifyRole("operations_manager", {
                    type: "operations_line_awaiting_claim",
                    title: "طلب بوابة تم دفعه إلى التشغيل",
                    body: `تم تأكيد الإرسالية "${batchRef}" من المبيعات. سطورها تم استلامها ذريًا بواسطة المبيعات وجاهزة للمتابعة.`,
                    referenceType: "production_workflow",
                    referenceId: portalSalesClaimedOrderIds[0],
                  }),
              },
              {
                label: "notify production_manager: line ready",
                run: () =>
                  notifyRole("production_manager", {
                    type: "workflow_new_order",
                    title: "سطر إنتاج جاهز للاستلام",
                    body: `تم دفع سطر من الإرسالية "${batchRef}" إلى التشغيل بواسطة المبيعات.`,
                    referenceType: "production_workflow",
                    referenceId: portalSalesClaimedOrderIds[0],
                  }),
              },
            ]
          : []),
        {
          label: "notify production_manager: portal order confirmed",
          run: () =>
            notifyRole("production_manager", {
              type: "portal_order_confirmed",
              title: "طلب بوابة مؤكد — جاهز للإنتاج",
              body: `تم تأكيد إرسالية "${batchRef}" وربطها بأمر بيع ${result.salesOrder.orderNumber}. جاهزة للاستلام.`,
              referenceType: "production_workflow",
              referenceId: orders[0].id,
            }),
        },
        {
          label: "notify hr_manager+chairman: portal order confirmed",
          run: () =>
            notifyRoles(["hr_manager", "chairman"], {
              type: "portal_order_confirmed",
              title: "تأكيد طلب بوابة العملاء",
              body: `تم تأكيد طلب العميل "${customerName}" وإنشاء أمر البيع ${result.salesOrder.orderNumber}.`,
              referenceType: "production_workflow",
              referenceId: orders[0].id,
            }),
        },
        ...(orders[0].portalCustomerId
          ? [
              {
                label: "notify portal customer: order priced",
                run: () =>
                  notifyPortalCustomer(orders[0].portalCustomerId!, {
                    memberId: orders[0].submittedByMemberId,
                    type: "portal_order_priced",
                    title: "تم تحديد سعر طلبك",
                    body: `تمت مراجعة إرسالية "${batchRef}" وتحديد السعر. ${data.replyMessage || "يمكنك متابعة التفاصيل من صفحة طلباتي."}`,
                    referenceType: "production_workflow",
                    referenceId: orders[0].id,
                  }),
              },
            ]
          : []),
      ]);
      // الرسالة النصية بتفضل «أطلق وانسى» زي الأصل: الرد على الموظف مايستناش مزوّد الـSMS.
      if (orders[0].portalCustomerId && orders[0].customerPhone) {
        void runAfterCommit([
          {
            label: "sms/alert to customer phone: order priced",
            run: () =>
              sendCustomerAlert({
                channel: "phone",
                destination: orders[0].customerPhone!,
                message: `تم تحديد سعر طلبك في Hyper-Tech للإرسالية ${batchRef}. ${data.replyMessage || "تابع التفاصيل من بوابة العملاء."}`,
                event: "portal_order_priced",
              }),
          },
        ]);
      }

      res.json({ message: "تم تأكيد الطلب وإنشاء الفاتورة", ...reviewResult });
    } catch (err) {
      if (err instanceof Error && "status" in err) {
        res.status(Number((err as Error & { status?: number }).status) || 422).json({
          error: { message: err.message },
        });
        return;
      }
      if (isBatchReviewUniqueViolation(err)) {
        res
          .status(409)
          .json({ error: { message: batchReviewConflictMessage } });
        return;
      }
      next(err);
    }
  },
);

/* ============================================================
   POST /portal-orders/:batchRef/reject — رفض الإرسالية بسبب إجباري
============================================================ */
router.post(
  "/portal-orders/:batchRef/reject",
  requireAuth,
  requireRole(...PERMISSIONS.sales.write),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const batchRef = String(req.params.batchRef);
      const data = rejectPortalBatchSchema.parse(req.body);

      const result = await db.transaction(async (tx: Transaction) => {
        // Use the same row lock as the confirmation path so a reject and a
        // confirm cannot both pass the review check for the same batch.
        const orders = await tx
          .select()
          .from(productionWorkflowOrdersTable)
          .where(
            and(
              eq(productionWorkflowOrdersTable.salesOrderRef, batchRef),
              isNotNull(productionWorkflowOrdersTable.portalCustomerId),
            ),
          )
          .for("update");

        if (orders.length === 0) {
          throw Object.assign(new Error("الإرسالية غير موجودة"), {
            status: 404,
          });
        }

        const [existingReview] = await tx
          .select()
          .from(portalOrderReviewsTable)
          .where(eq(portalOrderReviewsTable.batchRef, batchRef))
          .limit(1);
        if (existingReview) {
          throw Object.assign(new Error(batchReviewConflictMessage), {
            status: 409,
          });
        }

        // T3/L8: الرفض الجماعي مابيعكسش خصم المخزون، فمايلغيش غير الأصناف اللي لسه قبل الإنتاج.
        // أي صنف دخل مرحلة المواد المعتمدة أو بعدها يتلغى من مساره المخصص (اللي بيرجّع المخزون).
        for (const o of orders) {
          if (o.workflowStatus !== "cancelled") assertCancellable(o.workflowStatus);
        }
        await tx
          .update(productionWorkflowOrdersTable)
          .set({ workflowStatus: "cancelled" })
          .where(
            and(
              eq(productionWorkflowOrdersTable.salesOrderRef, batchRef),
              isNotNull(productionWorkflowOrdersTable.portalCustomerId),
              inArray(productionWorkflowOrdersTable.workflowStatus, [...CANCELLABLE_WORKFLOW_STATUSES]),
            ),
          );

        await tx.insert(portalOrderReviewsTable).values({
          batchRef,
          status: "rejected",
          rejectReason: data.reason,
          replyMessage: data.replyMessage ?? null,
          expectedDelivery: data.expectedDelivery ?? null,
          reviewedById: req.user!.userId,
          reviewedByName: req.user!.username,
        });

        return { orders };
      });

      const orders = result.orders;
      const customerName = orders[0]?.customerName || "عميل البوابة";
      await runAfterCommit([
        {
          label: "notify hr_manager+chairman: portal order rejected",
          run: () =>
            notifyRoles(["hr_manager", "chairman"], {
              type: "portal_order_rejected",
              title: "رفض طلب بوابة العملاء",
              body: `تم رفض طلب العميل "${customerName}" للإرسالية "${batchRef}". السبب: ${data.reason}`,
              referenceType: "production_workflow",
              referenceId: orders[0]?.id,
            }),
        },
        ...(orders[0]?.portalCustomerId
          ? [
              {
                label: "notify portal customer: order rejected",
                run: () =>
                  notifyPortalCustomer(orders[0].portalCustomerId!, {
                    memberId: orders[0].submittedByMemberId,
                    type: "portal_order_rejected",
                    title: "تعذّر قبول طلبك",
                    body: `تعذّر قبول إرسالية "${batchRef}". ${data.replyMessage || data.reason}`,
                    referenceType: "production_workflow",
                    referenceId: orders[0].id,
                  }),
              },
            ]
          : []),
      ]);

      res.json({ message: "تم رفض الطلب" });
    } catch (err) {
      if (err instanceof Error && "status" in err) {
        res.status(Number((err as Error & { status?: number }).status) || 422).json({
          error: { message: err.message },
        });
        return;
      }
      if (isBatchReviewUniqueViolation(err)) {
        res
          .status(409)
          .json({ error: { message: batchReviewConflictMessage } });
        return;
      }
      next(err);
    }
  },
);

/* ============================================================
   POST /portal-orders/:id/claim — مسار دفع سطر واحد من المبيعات للتشغيل
   (يُستخدم أيضًا كواجهة صريحة للاختبار/إعادة المحاولة، بينما confirm
   يستدعي نفس الدالة الذرية تلقائيًا).
============================================================ */
router.post(
  "/portal-orders/:id/claim",
  requireAuth,
  requireRole(...PERMISSIONS.sales.write),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: { message: "معرّف غير صحيح" } });
        return;
      }

      const claimed = await db.transaction(async (tx: Transaction) => {
        const [order] = await tx
          .select({
            id: productionWorkflowOrdersTable.id,
            portalCustomerId: productionWorkflowOrdersTable.portalCustomerId,
          })
          .from(productionWorkflowOrdersTable)
          .where(eq(productionWorkflowOrdersTable.id, id))
          .limit(1);
        if (!order || !order.portalCustomerId) {
          throw Object.assign(new Error("سطر طلب البوابة غير موجود"), {
            status: 404,
          });
        }
        return claimOperationsLine(tx, {
          orderId: id,
          actorUserId: req.user!.userId,
          actorName: req.user!.username,
          actionKey: "production_workflow.claimed_by_portal_sales",
          reason: "دفع سطر طلب البوابة إلى التشغيل",
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });
      });

      await notifyRole("operations_manager", {
        type: "operations_line_claimed_by_sales",
        title: "المبيعات استلمت سطرًا وأرسلته للتشغيل",
        body: `تم دفع سطر الإنتاج ${claimed.orderNumber} إلى مسار التشغيل بواسطة ${req.user!.username}.`,
        referenceType: "production_workflow",
        referenceId: claimed.id,
      });
      await notifyRole("production_manager", {
        type: "workflow_new_order",
        title: "سطر إنتاج جاهز للاستلام",
        body: `تم دفع السطر ${claimed.orderNumber} إلى التشغيل بواسطة المبيعات.`,
        referenceType: "production_workflow",
        referenceId: claimed.id,
      });
      res.json({ message: "تم دفع السطر إلى التشغيل", data: claimed });
    } catch (err) {
      if (err instanceof Error && "status" in err) {
        const typed = err as Error & { status?: number; code?: string };
        res.status(Number(typed.status) || 422).json({
          error: { code: typed.code, message: typed.message },
        });
        return;
      }
      next(err);
    }
  },
);

/* ============================================================
   POST /portal-orders/:id/cancel — إلغاء صنف واحد من طرف مبيعات البوابة
   (Phase 3) — نفس حدود الإلغاء اللي عند العميل بالظبط (src/lib/cancellation.ts)،
   ومنفصل عمدًا عن إندپوينت الإلغاء الداخلي العام للإنتاج.
============================================================ */
const cancelPortalOrderItemSchema = z.object({
  reason: z.string().min(1, "سبب الإلغاء مطلوب").max(500),
});

router.post(
  "/portal-orders/:id/cancel",
  requireAuth,
  requireRole(...PERMISSIONS.sales.write),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: { message: "معرّف غير صحيح" } });
        return;
      }
      const data = cancelPortalOrderItemSchema.parse(req.body);

      const updated = await db.transaction(async (tx: Transaction) => {
        const [order] = await tx
          .select()
          .from(productionWorkflowOrdersTable)
          .where(
            and(
              eq(productionWorkflowOrdersTable.id, id),
              isNotNull(productionWorkflowOrdersTable.portalCustomerId),
            ),
          )
          .for("update");
        if (!order) {
          throw Object.assign(new Error("الصنف غير موجود"), { status: 404 });
        }
        assertCancellable(order.workflowStatus);

        const [result] = await tx
          .update(productionWorkflowOrdersTable)
          .set({
            workflowStatus: "cancelled",
            cancelledById: req.user!.userId,
            cancelledByName: req.user!.username,
            cancelledByRole: req.user!.role,
            cancelReason: data.reason,
            cancelledAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(productionWorkflowOrdersTable.id, id))
          .returning();
        return result;
      });

      if (updated.portalCustomerId) {
        await notifyPortalCustomer(updated.portalCustomerId, {
          memberId: updated.submittedByMemberId,
          type: "portal_order_cancelled_by_staff",
          title: "تم إلغاء صنف من طلبك",
          body: `تم إلغاء "${updated.productName}" (${updated.orderNumber}). السبب: ${data.reason}`,
          referenceType: "production_workflow",
          referenceId: updated.id,
        });
      }

      res.json({ message: "تم إلغاء الصنف", order: updated });
    } catch (err: any) {
      if (err?.status) {
        res.status(err.status).json({ error: { message: err.message } });
        return;
      }
      next(err);
    }
  },
);

export default router;
