/** @format */
/**
 * Portal Routes — بوابة عملاء الجملة
 *
 * نقطة دخول عميل الجملة للنظام: يتصفح المنتجات من غير تسجيل دخول، يقدّم
 * طلب انضمام تتم مراجعته، ويبعت طلب (ممكن أكتر من منتج مع بعض في نفس الإرسالة) —
 * كل منتج في الطلب بيتحول لأمر إنتاج حقيقي (production_workflow_orders)
 * بالحالة الأولى "awaiting_operations_claim" عشان كل سطر يعدّي من بوابة
 * مدير التشغيل الذرية قبل ما يبدأ مسار الإنتاج.
 */
import { loadRecipeRoutings } from "../lib/routingResolve";
import { recipeSellableToCustomer } from "../lib/recipeVisibility";
import { lengthMilli, lengthText, portalLengthError } from "../lib/portalLengthCore";
import { Router, Request, Response, NextFunction } from "express";
import { addActivationEvent } from "../lib/activationEvents";
import { and, asc, eq, desc, sql, inArray, gt, gte, isNull, ne, count, or } from "drizzle-orm";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { createHash, randomInt } from "node:crypto";
import { db } from "../db";
import {
  portalCustomersTable,
  portalUsersTable,
  portalMembersTable,
  portalApplicationsTable,
  portalActivationRequestsTable,
  portalActivationTokensTable,
  portalSessionsTable,
  portalOrderReviewsTable,
  loginPortalCustomerSchema,
  contactsTable,
  bomRecipesTable,
  bomRecipeItemsTable,
  bomRecipeLengthsTable,
  deliveryMethodRulesTable,
  productionWorkflowOrdersTable,
  portalCartItemsTable,
  portalWishlistItemsTable,
  portalNotificationsTable,
  foundationItemsTable,
  foundationUnitConversionsTable,
  productImagesTable,
  priceQuotesTable,
  priceQuoteLinesTable,
  priceAgreementsTable,
} from "../db/schema";
import { pickAgreement } from "../lib/priceAgreementCore";
import { ORDER_REFUSAL_TEXT, orderRefusal } from "../lib/priceQuoteCore";
import { todayCairo } from "../lib/operationsCapacityCore";
import {
  requirePortalAuth,
  requirePortalPermission,
  createPortalSession,
  revokePortalSession,
  revokeAllPortalSessions,
  revokeUserSessions,
  getAuthenticatedPortalCustomerId,
} from "../middleware/portal-auth";
import { makeChoiceToken, readChoiceToken } from "../lib/portalChoiceToken";
import { applyUserPassword, syncOwnerUserFromCompany } from "../lib/portalCredentials";
import { provisionCompanyIdentity } from "../lib/portalIdentityProvisioning";
import {
  buildSessionPayload,
  listLoginMemberships,
  provisionLegacyCompaniesForPhone,
  registerFailedLogin,
  registerSuccessfulLogin,
} from "../lib/portalLogin";
import { loginRateLimiter } from "../middleware/rateLimiter";
import { notifyRole } from "../lib/notifications";
import { notifyPortalCustomer } from "../lib/portalNotifications";
import { generateWorkflowOrderNumber } from "./production-workflow";
import { toPortalOrderItem, computeBatchRollupStatus } from "../domain/portal-orders";
import { suggestDueDate } from "../lib/dueDateSuggestion";
import { resolvePortalProductIdentity } from "../lib/portalCatalog";
import { toPortalFeaturedIngredients } from "../lib/featuredIngredients";
import { CartonConversion, toCartonConversion } from "../lib/cartonConversion";
import { loadCartonConversions } from "../lib/cartonLookup";
import { computeDeliveryMethod } from "../lib/deliveryMethod";
import {
  assertCancellable,
  decideCompanyCancel,
  isCancellableStatus,
  isCustomerCancelled,
} from "../lib/cancellation";
import { cancelInvoiceForSalesOrder, type InvoiceCancelOutcome } from "../lib/invoiceCancellation";
import { writePortalAudit } from "../lib/portalAudit";
import { eligibility as feedbackEligibility, memberMayRate } from "../lib/feedbackCore";
import { feedbackOf } from "../lib/orderFeedback";
import { activateWithAuthToken } from "../lib/activationFlow";
import { sendSecurityAlert } from "../lib/channels/deliver";
import { createSettingsResolver } from "../lib/portalSettings";
import { z } from "zod";
import { completenessScore } from "../lib/applicationMatching";
import { addApplicationEvent, stagePatch } from "../lib/applicationEvents";
import { writeAuditEvent } from "../lib/governance";
import { parseIdParam } from "../lib/validate";
import {
  normalizeCompanyName,
  normalizeEmail,
  normalizePhone,
  normalizePortalIdentifier,
} from "../lib/identityNormalization";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const router = Router();
const applicationReferenceAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const portalDummyPasswordHash = bcrypt.hash(
  "portal-timing-padding-password",
  12,
);
const portalAccountLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.PORTAL_ACCOUNT_LOGIN_RATE_MAX) || 5,
  keyGenerator: (req) => {
    const rawIdentifier =
      typeof req.body?.identifier === "string" ?
        req.body.identifier
      : "missing";
    const identifier = normalizePortalIdentifier(rawIdentifier).value || "missing";
    return `${req.ip || "unknown"}:${identifier}`;
  },
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: "PORTAL_LOGIN_RATE_LIMIT_EXCEEDED",
      message: "محاولات تسجيل دخول كثيرة — حاول مرة أخرى بعد 15 دقيقة",
    },
  },
});

function generateApplicationReferenceCode(): string {
  let referenceCode = "";
  for (let i = 0; i < 8; i++) {
    referenceCode += applicationReferenceAlphabet[
      randomInt(applicationReferenceAlphabet.length)
    ];
  }
  return referenceCode;
}

// Kept for the legacy activation-request contact lookup; its identity
// matching is handled in the later contact-linking phase.
function normalizeLookupValue(value: string): string {
  return value.trim().replace(/\s+/g, "").toLowerCase();
}

function portalIdentifierCondition(
  identifier: string,
  channel: "phone" | "email",
) {
  return channel === "email"
    ? eq(portalCustomersTable.normalizedEmail, identifier)
    : eq(portalCustomersTable.normalizedPhone, identifier);
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

const configuredMinimumOrderQuantityRaw = Number(
  process.env.PORTAL_MIN_ORDER_QTY || "1",
);
const configuredMinimumOrderQuantity =
  (
    Number.isFinite(configuredMinimumOrderQuantityRaw) &&
    Number.isInteger(configuredMinimumOrderQuantityRaw)
  ) ?
    Math.max(1, configuredMinimumOrderQuantityRaw)
  : 1;

const productionTimelineStatuses = new Set([
  "in_production",
  "quality_check",
  "completed",
  "delivery_pending_customer",
  "delivery_pending_warehouse",
  "delivered_customer",
  "delivered_warehouse",
]);
const readyTimelineStatuses = new Set([
  "completed",
  "delivery_pending_customer",
  "delivery_pending_warehouse",
  "delivered_customer",
  "delivered_warehouse",
]);
const deliveredTimelineStatuses = new Set([
  "delivered_customer",
  "delivered_warehouse",
]);
const reviewCompletedStatuses = new Set([
  "materials_requested",
  "materials_approved",
  "materials_partial",
  "materials_rejected",
  ...productionTimelineStatuses,
]);

/**
 * The production table has no dedicated timestamps for `in_production` and
 * `completed`. For the customer-facing timeline, production starts at
 * teamAssignedAt (or receivedAt when that is the only available milestone),
 * and completion is represented by qualityDoneAt after a passed quality gate.
 * These fallbacks keep older orders useful without inventing dates.
 */
function buildPortalTimeline(
  order: typeof productionWorkflowOrdersTable.$inferSelect,
  review: typeof portalOrderReviewsTable.$inferSelect | undefined,
) {
  const status = order.workflowStatus;
  const reviewReached =
    Boolean(order.supervisorAcceptedAt) ||
    reviewCompletedStatuses.has(status) ||
    Boolean(review);
  const priced = review?.status === "confirmed";
  const productionStarted = productionTimelineStatuses.has(status);
  const productionAt =
    productionStarted ? order.teamAssignedAt || order.receivedAt : null;
  const ready =
    readyTimelineStatuses.has(status) ||
    (order.qualityStatus === "passed" && Boolean(order.qualityDoneAt));
  const delivered =
    deliveredTimelineStatuses.has(status) || Boolean(order.deliveredAt);

  let currentKey: string | null = null;
  if (!reviewReached) currentKey = "review";
  else if (!priced) currentKey = "priced";
  else if (!productionStarted) currentKey = "production";
  else if (!ready) currentKey = "ready";
  else if (!delivered) currentKey = "delivered";

  return [
    {
      key: "received",
      label: "تم الاستلام",
      state: "reached",
      at: order.createdAt,
    },
    {
      key: "review",
      label: "قيد المراجعة",
      state: reviewReached ? "reached" : currentKey === "review" ? "current" : "upcoming",
      at: order.supervisorAcceptedAt || null,
    },
    {
      key: "priced",
      label: "تم التسعير",
      state: priced ? "reached" : currentKey === "priced" ? "current" : "upcoming",
      at: priced ? review?.createdAt || null : null,
    },
    {
      key: "production",
      label: "قيد التصنيع",
      state:
        productionStarted ? "reached"
        : currentKey === "production" ? "current"
        : "upcoming",
      at: productionAt,
    },
    {
      key: "ready",
      label: "جاهز للتسليم",
      state: ready ? "reached" : currentKey === "ready" ? "current" : "upcoming",
      at:
        ready && order.qualityStatus === "passed" ?
          order.qualityDoneAt || null
        : null,
    },
    {
      key: "delivered",
      label: "تم التسليم",
      state:
        delivered ? "reached"
        : currentKey === "delivered" ? "current"
        : "upcoming",
      at: delivered ? order.deliveredAt || null : null,
    },
  ];
}

function priorityLabel(p: string): string {
  return (
    { low: "منخفضة", normal: "عادية", high: "مرتفعة", urgent: "عاجلة جداً" }[
      p
    ] || p
  );
}

/* ============================================================
   POST /portal/register — معطّل عمدًا منذ 2026-09-03
   استُبدل بـ /portal/applications و/portal/activation-requests.
   الكود القديم محفوظ في التعليق أدناه لأغراض التوثيق التاريخي فقط.
============================================================ */
router.post(
  "/portal/register",
  loginRateLimiter,
  async (_req: Request, res: Response) => {
    res.status(410).json({
      error: {
        code: "PORTAL_SELF_REGISTRATION_DISABLED",
        message:
          "التسجيل المباشر لم يعد متاحًا، يرجى التقديم كعميل جديد عبر البوابة",
      },
    });
  },
);

/* ============================================================
   POST /portal/applications — طلب انضمام بدون إنشاء حساب
============================================================ */
const portalApplicationSchema = z.object({
  fullName: z.string().trim().min(2, "الاسم مطلوب (حرفين على الأقل)"),
  phone: z.string().trim().min(8, "رقم هاتف غير صحيح"),
  email: z
    .string()
    .trim()
    .email("بريد إلكتروني غير صحيح")
    .optional()
    .nullable(),
  address: z.string().trim().max(500, "العنوان طويل جدًا").optional().nullable(),
  city: z.string().trim().max(80, "اسم المحافظة طويل جدًا").optional().nullable(),
  companyName: z.string().trim().min(2, "اسم الشركة مطلوب"),
  commercialRegisterNo: z.string().trim().max(120).optional().nullable(),
  taxId: z.string().trim().max(120).optional().nullable(),
  expectedMonthlyVolume: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

const APPLICATION_ACK_MESSAGE =
  "وصل طلبك. احتفظ برقم الطلب، وفريق المبيعات هيتواصل معاك قريبًا. تقدر تتابع الحالة من صفحة «متابعة الطلب».";

router.post(
  "/portal/applications",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = portalApplicationSchema.parse(req.body);
      const phone = data.phone.trim();
      const normalizedPhone = normalizePhone(phone);
      const email = normalizeOptionalText(data.email);

      // نفس الرد بالظبط في كل الحالات (من غير ما نكشف إن الرقم له حساب أو طلب).
      const [existingCustomer] = await db
        .select({ id: portalCustomersTable.id })
        .from(portalCustomersTable)
        .where(or(eq(portalCustomersTable.phone, phone), eq(portalCustomersTable.normalizedPhone, normalizedPhone)))
        .limit(1);
      const [existingUser] = existingCustomer
        ? [undefined]
        : await db.select({ id: portalUsersTable.id }).from(portalUsersTable).where(eq(portalUsersTable.normalizedPhone, normalizedPhone)).limit(1);
      const [existingApplication] = await db
        .select({ id: portalApplicationsTable.id })
        .from(portalApplicationsTable)
        .where(
          and(
            or(eq(portalApplicationsTable.phone, phone), eq(portalApplicationsTable.normalizedPhone, normalizedPhone)),
            inArray(portalApplicationsTable.stage, ["new", "needs_info", "ready"]),
          ),
        )
        .orderBy(desc(portalApplicationsTable.createdAt))
        .limit(1);

      const duplicate = !!(existingCustomer || existingUser || existingApplication);
      const stage = duplicate ? "duplicate_auto_closed" : "new";
      const values = {
        fullName: data.fullName,
        companyName: data.companyName,
        phone,
        normalizedPhone,
        email,
        normalizedEmail: email ? normalizeEmail(email) : null,
        normalizedCompanyName: normalizeCompanyName(data.companyName),
        address: normalizeOptionalText(data.address) || "",
        city: normalizeOptionalText(data.city),
        commercialRegisterNo: normalizeOptionalText(data.commercialRegisterNo),
        taxId: normalizeOptionalText(data.taxId),
        expectedMonthlyVolume: normalizeOptionalText(data.expectedMonthlyVolume),
        notes: normalizeOptionalText(data.notes),
      };

      let referenceCode = "";
      for (let attempt = 0; attempt < 5 && !referenceCode; attempt++) {
        try {
          const [application] = await db
            .insert(portalApplicationsTable)
            .values({
              ...values,
              referenceCode: generateApplicationReferenceCode(),
              ...stagePatch(stage),
              completeness: completenessScore(values),
              duplicateCompanyId: existingCustomer?.id ?? null,
            })
            .returning({ id: portalApplicationsTable.id, referenceCode: portalApplicationsTable.referenceCode });
          if (application) {
            referenceCode = application.referenceCode;
            await addApplicationEvent(db, application.id, {
              kind: duplicate ? "auto_closed" : "submitted",
              stageTo: stage,
              actorLabel: "customer",
              note: duplicate ? "أُغلق تلقائيًا: الرقم له حساب أو طلب مفتوح" : null,
            });
          }
        } catch (err) {
          if (attempt === 4 || (err as { code?: string }).code !== "23505") throw err;
        }
      }
      if (!referenceCode) throw new Error("تعذر حفظ طلب الانضمام");

      res.status(202).json({ referenceCode, message: APPLICATION_ACK_MESSAGE });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/activation-requests — عميل موجود يطلب دخول البوابة
============================================================ */
const ACTIVATION_REQUEST_MESSAGE =
  "وصل طلبك. لو عندك حساب بالفعل جرّب «نسيت كلمة السر» من صفحة الدخول. غير كده فريق المبيعات هيتواصل معاك قريبًا.";

const portalActivationRequestSchema = z.object({
  companyName: z.string().trim().min(2, "اسم الشركة مطلوب"),
  phone: z.string().trim().min(8, "رقم هاتف غير صحيح"),
});

async function findPortalActivationContact(
  companyName: string,
  phone: string,
): Promise<number | null> {
  const normalizedPhone = normalizeLookupValue(phone);
  const [phoneMatch] = await db
    .select({ id: contactsTable.id })
    .from(contactsTable)
    .where(
      sql`lower(regexp_replace(coalesce(${contactsTable.phone}, ''), '[[:space:]]', '', 'g')) = ${normalizedPhone}`,
    )
    .limit(1);

  const normalizedCompany = normalizeLookupValue(companyName);
  const [companyMatch] = await db
    .select({ id: contactsTable.id })
    .from(contactsTable)
    .where(
      sql`lower(regexp_replace(coalesce(${contactsTable.company}, ''), '[[:space:]]', '', 'g')) = ${normalizedCompany}`,
    )
    .limit(1);
  // Run both lookups for every request so a phone match does not create a
  // noticeably shorter path than a company-only match.
  return phoneMatch?.id ?? companyMatch?.id ?? null;
}

router.post(
  "/portal/activation-requests",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = portalActivationRequestSchema.parse(req.body);
      const phone = data.phone.trim();
      const companyName = data.companyName.trim();

      const [existingCustomer] = await db
        .select({ id: portalCustomersTable.id })
        .from(portalCustomersTable)
        .where(
          or(
            eq(portalCustomersTable.phone, phone),
            eq(portalCustomersTable.normalizedPhone, normalizePhone(phone)),
          ),
        )
        .limit(1);
      if (existingCustomer) {
        // نفس الرد بالظبط في الحالتين (من غير ما نكشف إن الرقم له حساب).
        res.json({ message: ACTIVATION_REQUEST_MESSAGE });
        return;
      }

      const matchedContactId = await findPortalActivationContact(
        companyName,
        phone,
      );
      const normalizedPhone = normalizePhone(phone);
      // نفس الرقم وفيه طلب مفتوح: ما نعملش صف جديد، نزوّد العدّاد بس.
      const [openSame] = normalizedPhone
        ? await db
            .select({ id: portalActivationRequestsTable.id })
            .from(portalActivationRequestsTable)
            .where(
              and(
                eq(portalActivationRequestsTable.status, "pending"),
                eq(portalActivationRequestsTable.normalizedPhone, normalizedPhone),
              ),
            )
            .limit(1)
        : [];
      // الطلب (أو زيادة العدّاد) + حدثه في السجل معاملة واحدة: انقطاع بينهم كان بيسيب طلب من غير أثر في سجل التتبع.
      await db.transaction(async (tx) => {
        if (openSame) {
          await tx
            .update(portalActivationRequestsTable)
            .set({
              requestCount: sql`${portalActivationRequestsTable.requestCount} + 1`,
              lastRequestedAt: new Date(),
            })
            .where(eq(portalActivationRequestsTable.id, openSame.id));
          await addActivationEvent(tx, openSame.id, { kind: "repeated", actorLabel: "customer" });
        } else {
          const [created] = await tx
            .insert(portalActivationRequestsTable)
            .values({
              companyNameEntered: companyName,
              normalizedCompanyName: normalizeCompanyName(companyName),
              phoneEntered: phone,
              normalizedPhone: normalizedPhone || null,
              matchedContactId,
              status: "pending",
            })
            .returning({ id: portalActivationRequestsTable.id });
          if (created) await addActivationEvent(tx, created.id, { kind: "submitted", actorLabel: "customer" });
        }
      });

      res.json({ message: ACTIVATION_REQUEST_MESSAGE });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/applications/track — تتبع طلب الانضمام
============================================================ */
const EDITABLE_APPLICATION_FIELDS = [
  "fullName", "companyName", "email", "address", "city", "commercialRegisterNo", "taxId", "expectedMonthlyVolume", "notes",
] as const;

async function findApplicationByRefAndPhone(referenceCode: string, phone: string) {
  const [application] = await db
    .select()
    .from(portalApplicationsTable)
    .where(
      and(
        eq(portalApplicationsTable.referenceCode, referenceCode),
        or(eq(portalApplicationsTable.phone, phone), eq(portalApplicationsTable.normalizedPhone, normalizePhone(phone))),
      ),
    )
    .limit(1);
  return application ?? null;
}

const applicationNotFound = {
  error: { code: "APPLICATION_NOT_FOUND", message: "رقم الطلب أو رقم الهاتف غير صحيح" },
};

router.get(
  "/portal/applications/track",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const referenceCode = typeof req.query.referenceCode === "string" ? req.query.referenceCode.trim() : "";
      const phone = typeof req.query.phone === "string" ? req.query.phone.trim() : "";
      if (!referenceCode || !phone) {
        res.status(400).json({
          error: { code: "INVALID_TRACKING_REQUEST", message: "رقم الطلب ورقم الهاتف مطلوبان لمتابعة الحالة" },
        });
        return;
      }
      const application = await findApplicationByRefAndPhone(referenceCode, phone);
      if (!application) {
        res.status(404).json(applicationNotFound);
        return;
      }
      // الطلب المقفول تلقائيًا بيظهر للعميل «تحت المراجعة» (من غير ما نكشف السبب).
      const autoClosed = application.stage === "duplicate_auto_closed";
      const stage = autoClosed ? "new" : application.stage;
      res.json({
        status: autoClosed ? "pending" : application.status,
        stage,
        reviewerNote: autoClosed ? null : application.reviewerNote,
        canEdit: stage === "needs_info",
        fields:
          stage === "needs_info"
            ? Object.fromEntries(EDITABLE_APPLICATION_FIELDS.map((k) => [k, application[k] ?? ""]))
            : null,
      });
    } catch (err) {
      next(err);
    }
  },
);

const applicationReplySchema = z.object({
  phone: z.string().trim().min(8),
  fullName: z.string().trim().min(2).max(120).optional(),
  companyName: z.string().trim().min(2).max(160).optional(),
  email: z.string().trim().email().max(160).optional().or(z.literal("")),
  address: z.string().trim().max(500).optional(),
  city: z.string().trim().max(80).optional(),
  commercialRegisterNo: z.string().trim().max(120).optional(),
  taxId: z.string().trim().max(120).optional(),
  expectedMonthlyVolume: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  reply: z.string().trim().max(1000).optional(),
});

router.patch(
  "/portal/applications/:referenceCode",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = applicationReplySchema.parse(req.body ?? {});
      const referenceCode = String(req.params.referenceCode ?? "").trim();
      const found = await findApplicationByRefAndPhone(referenceCode, body.phone);
      if (!found) {
        res.status(404).json(applicationNotFound);
        return;
      }
      const result = await db.transaction(async (tx) => {
        const [app] = await tx.select().from(portalApplicationsTable).where(eq(portalApplicationsTable.id, found.id)).for("update");
        if (!app || app.stage !== "needs_info") return null;
        const set: Record<string, unknown> = {};
        for (const k of EDITABLE_APPLICATION_FIELDS) {
          const v = body[k];
          if (v === undefined) continue;
          set[k] = k === "address" ? v : v === "" ? null : v;
        }
        if (set.email !== undefined) set.normalizedEmail = set.email ? normalizeEmail(String(set.email)) : null;
        if (set.companyName) set.normalizedCompanyName = normalizeCompanyName(String(set.companyName));
        const merged = { ...app, ...set } as typeof app;
        const now = new Date();
        await tx
          .update(portalApplicationsTable)
          .set({ ...set, ...stagePatch("ready"), completeness: completenessScore(merged), customerResponseAt: now })
          .where(eq(portalApplicationsTable.id, app.id));
        await addApplicationEvent(tx, app.id, {
          kind: "customer_replied",
          stageFrom: "needs_info",
          stageTo: "ready",
          actorLabel: "customer",
          note: body.reply || null,
          data: { fields: Object.keys(set) },
        });
        return true;
      });
      if (!result) {
        res.status(409).json({ error: { code: "APPLICATION_NOT_EDITABLE", message: "الطلب ده مش محتاج معلومات دلوقتي" } });
        return;
      }
      res.json({ message: "وصلتنا المعلومات. فريق المبيعات هيراجع طلبك." });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/login
============================================================ */
router.post(
  "/portal/login",
  loginRateLimiter,
  portalAccountLoginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = loginPortalCustomerSchema.parse(req.body);
      // الدخول بيقبل رقم الهاتف أو الإيميل في نفس الخانة
      const identifier = normalizePortalIdentifier(data.identifier);
      const now = new Date();

      let [user] = await db
        .select()
        .from(portalUsersTable)
        .where(
          identifier.channel === "email"
            ? eq(portalUsersTable.normalizedEmail, identifier.value)
            : eq(portalUsersTable.normalizedPhone, identifier.value),
        )
        .limit(1);

      // حسابات قديمة لسه ما اتعملهاش هوية: بنتحقق من الباسورد القديم وبعدها نعمل الهوية.
      let legacy:
        | { id: number; passwordHash: string }
        | undefined;
      if (!user) {
        [legacy] = await db
          .select({
            id: portalCustomersTable.id,
            passwordHash: portalCustomersTable.passwordHash,
          })
          .from(portalCustomersTable)
          .where(
            and(
              portalIdentifierCondition(identifier.value, identifier.channel),
              eq(portalCustomersTable.isActive, true),
            ),
          )
          .limit(1);
      }

      if (user?.lockedUntil && user.lockedUntil > now) {
        res.status(429).json({
          error: {
            code: "ACCOUNT_LOCKED",
            message: "المحاولات كترت. جرّب تاني بعد شوية",
            retryAfterSeconds: Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000),
          },
        });
        return;
      }

      const passwordMatches = await bcrypt.compare(
        data.password,
        user?.passwordHash ?? legacy?.passwordHash ?? (await portalDummyPasswordHash),
      );
      if (!passwordMatches || (!user && !legacy) || user?.status === "disabled") {
        if (user && !passwordMatches) {
          const result = await registerFailedLogin(user.id, now);
          if (result.locked) {
            res.status(429).json({
              error: {
                code: "ACCOUNT_LOCKED",
                message: "المحاولات كترت. جرّب تاني بعد شوية",
              },
            });
            return;
          }
        }
        res.status(401).json({ error: { message: "بيانات الدخول بتاعتك غلط" } });
        return;
      }

      if (!user && legacy) {
        await db.transaction(async (tx) => {
          await provisionCompanyIdentity(tx, legacy!.id);
        });
        [user] = await db
          .select()
          .from(portalUsersTable)
          .where(
            identifier.channel === "email"
              ? eq(portalUsersTable.normalizedEmail, identifier.value)
              : eq(portalUsersTable.normalizedPhone, identifier.value),
          )
          .limit(1);
        if (!user) {
          res.status(401).json({ error: { message: "بيانات الدخول بتاعتك غلط" } });
          return;
        }
      } else if (user && identifier.channel === "phone") {
        await provisionLegacyCompaniesForPhone(user.normalizedPhone);
      }

      const { active, pending } = await listLoginMemberships(user.id);
      if (active.length === 0) {
        res.status(403).json({
          error: pending
            ? {
                code: "MEMBERSHIP_PENDING",
                message: "طلب انضمامك لسه مستني موافقة مسؤول الشركة",
              }
            : {
                code: "NO_ACTIVE_COMPANY",
                message: "حسابك مش مربوط بأي شركة شغالة دلوقتي",
              },
        });
        return;
      }
      await registerSuccessfulLogin(user.id, now);

      if (active.length > 1) {
        res.json({
          needsCompanyChoice: true,
          choiceToken: makeChoiceToken(user.id, data.rememberMe),
          companies: active.map((m) => ({
            companyId: m.companyId,
            companyName: m.companyName,
            roleName: m.roleName,
            isOwner: m.isOwner,
          })),
        });
        return;
      }

      const membership = active[0]!;
      const token = await createPortalSession(membership.companyId, {
        userId: user.id,
        memberId: membership.memberId,
        rememberMe: data.rememberMe,
        ip: req.ip,
        userAgent: req.get("user-agent"),
      });
      res.json(
        await buildSessionPayload({
          token,
          rememberMe: data.rememberMe,
          user,
          membership,
        }),
      );
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/login/choose-company — الشخص عضو في أكتر من شركة
============================================================ */
router.post(
  "/portal/login/choose-company",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { choiceToken, companyId } = z
        .object({ choiceToken: z.string().min(10), companyId: z.number().int().positive() })
        .parse(req.body);
      const choice = readChoiceToken(choiceToken);
      if (!choice) {
        res.status(401).json({
          error: { code: "CHOICE_EXPIRED", message: "الجلسة انتهت، سجّل دخول من الأول" },
        });
        return;
      }
      const [user] = await db
        .select()
        .from(portalUsersTable)
        .where(eq(portalUsersTable.id, choice.userId))
        .limit(1);
      const { active } = await listLoginMemberships(choice.userId);
      const membership = active.find((m) => m.companyId === companyId);
      if (!user || user.status !== "active" || !membership) {
        res.status(403).json({
          error: { code: "NOT_A_MEMBER", message: "مش عضو في الشركة دي" },
        });
        return;
      }
      const token = await createPortalSession(membership.companyId, {
        userId: user.id,
        memberId: membership.memberId,
        rememberMe: choice.rememberMe,
        ip: req.ip,
        userAgent: req.get("user-agent"),
      });
      res.json(
        await buildSessionPayload({ token, rememberMe: choice.rememberMe, user, membership }),
      );
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/session/companies + POST /portal/session/switch-company
============================================================ */
router.get(
  "/portal/session/companies",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.portalAuth?.userId;
      if (!userId) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      const { active } = await listLoginMemberships(userId);
      res.json({
        currentCompanyId: req.portalAuth!.companyId,
        companies: active.map((m) => ({
          companyId: m.companyId,
          companyName: m.companyName,
          roleName: m.roleName,
          isOwner: m.isOwner,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/portal/session/switch-company",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = z.object({ companyId: z.number().int().positive() }).parse(req.body);
      const auth = req.portalAuth;
      if (!auth) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      const { active } = await listLoginMemberships(auth.userId);
      const membership = active.find((m) => m.companyId === companyId);
      if (!membership) {
        res.status(403).json({ error: { code: "NOT_A_MEMBER", message: "مش عضو في الشركة دي" } });
        return;
      }
      const [user] = await db
        .select()
        .from(portalUsersTable)
        .where(eq(portalUsersTable.id, auth.userId))
        .limit(1);
      if (!user) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      const oldToken = req.headers.authorization!.slice(7).trim();
      const token = await createPortalSession(membership.companyId, {
        userId: user.id,
        memberId: membership.memberId,
        rememberMe: false,
        ip: req.ip,
        userAgent: req.get("user-agent"),
      });
      await revokePortalSession(oldToken);
      res.json(await buildSessionPayload({ token, rememberMe: false, user, membership }));
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/logout — إلغاء الجلسة الحالية فورًا
============================================================ */
router.post(
  "/portal/logout",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authorization = req.headers.authorization!;
      const sessionToken = authorization.slice(7).trim();
      await revokePortalSession(sessionToken);
      res.json({ message: "تم تسجيل الخروج وإلغاء الجلسة الحالية" });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   Portal customer notifications — مستقلة تمامًا عن إشعارات الموظفين
============================================================ */

/** Own notifications + (for people allowed) the company-wide ones. */
function visibleNotifications(req: Request) {
  const auth = req.portalAuth;
  const customerId = getAuthenticatedPortalCustomerId(req);
  const mine = auth ? eq(portalNotificationsTable.memberId, auth.memberId) : sql`false`;
  const shared =
    auth?.can("notifications.company")
      ? isNull(portalNotificationsTable.memberId)
      : sql`false`;
  return and(eq(portalNotificationsTable.portalCustomerId, customerId), or(mine, shared));
}

router.get(
  "/portal/notifications",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const requestedPage = Number(req.query.page ?? 1);
      const requestedLimit = Number(req.query.limit ?? 50);
      const page =
        Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
      const limit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 50;
      const offset = (page - 1) * limit;
      const notifications = await db
        .select()
        .from(portalNotificationsTable)
        .where(visibleNotifications(req))
        .orderBy(desc(portalNotificationsTable.createdAt))
        .limit(limit)
        .offset(offset);
      res.json({
        data: notifications,
        pagination: { page, limit, hasMore: notifications.length === limit },
      });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/portal/notifications/unread-count",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const [result] = await db
        .select({ count: count() })
        .from(portalNotificationsTable)
        .where(
          and(visibleNotifications(req), eq(portalNotificationsTable.isRead, false)),
        );
      res.json({ count: result?.count ?? 0 });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/portal/notifications/:id/read",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseIdParam(req.params.id, res);
      if (id === null) return;
      const [updated] = await db
        .update(portalNotificationsTable)
        .set({ isRead: true })
        .where(
          and(eq(portalNotificationsTable.id, id), visibleNotifications(req)),
        )
        .returning();
      if (!updated) {
        res.status(404).json({ error: { message: "الإشعار غير موجود" } });
        return;
      }
      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/me — بيانات العميل الحالي (للتحقق من صلاحية الجلسة)
============================================================ */
router.get(
  "/portal/me",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const [customer] = await db
        .select({
          portal: portalCustomersTable,
          contact: contactsTable,
        })
        .from(portalCustomersTable)
        .innerJoin(
          contactsTable,
          eq(portalCustomersTable.contactId, contactsTable.id),
        )
        .where(
          eq(portalCustomersTable.id, getAuthenticatedPortalCustomerId(req)),
        )
        .limit(1);
      if (!customer) {
        res.status(404).json({ error: { message: "الحساب غير موجود" } });
        return;
      }
      // ✅ إصلاح: الإيميل كان محفوظ في الحساب بالفعل لكن مش راجع في الرد —
      // العميل ملوش طريقة يشوف بياناته المسجلة كاملة
      res.json({
        id: customer.portal.id,
        fullName: customer.contact.name,
        phone: customer.contact.phone || customer.portal.phone,
        email: customer.contact.email || customer.portal.email,
        companyName: customer.contact.company || customer.portal.companyName,
        address: customer.contact.address,
          city: customer.contact.city || customer.portal.city,
        mustChangePassword: req.portalAuth
          ? (
              await db
                .select({ m: portalUsersTable.mustChangePassword })
                .from(portalUsersTable)
                .where(eq(portalUsersTable.id, req.portalAuth.userId))
                .limit(1)
            )[0]?.m ?? customer.portal.mustChangePassword
          : customer.portal.mustChangePassword,
        member: req.portalAuth
          ? {
              id: req.portalAuth.memberId,
              isOwner: req.portalAuth.isOwner,
              roleKey: req.portalAuth.roleKey,
              permissions: [...req.portalAuth.permissions],
              limits: req.portalAuth.limits,
            }
          : null,
      });
    } catch (err) {
      next(err);
    }
  },
);

function parsePortalSessionId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error("معرّف الجلسة غير صحيح"), {
      status: 400,
      code: "INVALID_SESSION_ID",
    });
  }
  return id;
}

/**
 * Session IPs are deliberately masked before leaving the API. The customer
 * can recognize a device/network without exposing a complete address in the
 * browser UI or an intercepted response.
 */
function maskPortalIpAddress(ipAddress: string | null): string | null {
  const ip = ipAddress?.trim();
  if (!ip) return null;
  if (ip.includes(".")) {
    const parts = ip.split(".");
    return parts.length === 4
      ? `${parts[0]}.${parts[1]}.***.***`
      : `${parts[0]}.***`;
  }
  if (ip.includes(":")) {
    const parts = ip.split(":").filter(Boolean);
    return parts.length > 1 ? `${parts.slice(0, 2).join(":")}:…` : "…";
  }
  return "…";
}

/* ============================================================
   GET /portal/sessions — جلسات العميل النشطة فقط
============================================================ */
router.get(
  "/portal/sessions",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const now = new Date();
      const sessions = await db
        .select({
          id: portalSessionsTable.id,
          deviceLabel: portalSessionsTable.deviceLabel,
          ipAddress: portalSessionsTable.ipAddress,
          lastActiveAt: portalSessionsTable.lastActiveAt,
          expiresAt: portalSessionsTable.expiresAt,
          rememberMe: portalSessionsTable.rememberMe,
        })
        .from(portalSessionsTable)
        .where(
          and(
            eq(
              portalSessionsTable.portalCustomerId,
              getAuthenticatedPortalCustomerId(req),
            ),
            isNull(portalSessionsTable.revokedAt),
            gt(portalSessionsTable.expiresAt, now),
          ),
        )
        .orderBy(desc(portalSessionsTable.lastActiveAt));

      res.json(
        sessions.map((session) => ({
          id: session.id,
          deviceLabel: session.deviceLabel || "متصفح غير معروف",
          ipAddress: maskPortalIpAddress(session.ipAddress),
          lastActiveAt: session.lastActiveAt,
          expiresAt: session.expiresAt,
          rememberMe: session.rememberMe,
          current: session.id === req.portalCustomer!.sessionId,
        })),
      );
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   DELETE /portal/sessions/:id — إلغاء جلسة واحدة فورًا
============================================================ */
router.delete(
  "/portal/sessions/:id",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessionId = parsePortalSessionId(String(req.params.id));
      const revokedAt = new Date();
      await db.transaction(async (tx) => {
        const [revoked] = await tx
          .update(portalSessionsTable)
          .set({ revokedAt })
          .where(
            and(
              eq(portalSessionsTable.id, sessionId),
              eq(
                portalSessionsTable.portalCustomerId,
                getAuthenticatedPortalCustomerId(req),
              ),
              isNull(portalSessionsTable.revokedAt),
            ),
          )
          .returning({
            id: portalSessionsTable.id,
            portalCustomerId: portalSessionsTable.portalCustomerId,
          });
        if (!revoked) {
          throw Object.assign(new Error("جلسة الدخول غير موجودة"), {
            status: 404,
            code: "PORTAL_SESSION_NOT_FOUND",
          });
        }

        await writeAuditEvent({
          executor: tx,
          actorName: "portal_customer",
          actionKey: "portal.session.revoked",
          resourceType: "portal_session",
          resourceId: sessionId,
          beforeData: { portalCustomerId: revoked.portalCustomerId },
          afterData: { revokedAt },
          decision: "revoked",
          reason: "إلغاء جلسة دخول من لوحة العميل",
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });
      });

      res.json({ message: "تم إلغاء جلسة الدخول فورًا" });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/sessions/revoke-others — إلغاء كل الجلسات الأخرى
============================================================ */
router.post(
  "/portal/sessions/revoke-others",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const currentSessionId = req.portalCustomer!.sessionId;
      const revokedAt = new Date();
      const revokedCount = await db.transaction(async (tx) => {
        const revoked = await tx
          .update(portalSessionsTable)
          .set({ revokedAt })
          .where(
            and(
              eq(
                portalSessionsTable.portalCustomerId,
                getAuthenticatedPortalCustomerId(req),
              ),
              ne(portalSessionsTable.id, currentSessionId),
              isNull(portalSessionsTable.revokedAt),
            ),
          )
          .returning({ id: portalSessionsTable.id });

        await writeAuditEvent({
          executor: tx,
          actorName: "portal_customer",
          actionKey: "portal.sessions.other_sessions_revoked",
          resourceType: "portal_customer",
          resourceId: getAuthenticatedPortalCustomerId(req),
          beforeData: { currentSessionId },
          afterData: { revokedAt, revokedCount: revoked.length },
          decision: "revoked_others",
          reason: "تسجيل الخروج من كل الأجهزة الأخرى",
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        return revoked.length;
      });

      res.json({
        message: "تم تسجيل الخروج من كل الأجهزة الأخرى",
        revokedCount,
      });
    } catch (err) {
      next(err);
    }
  },
);

// شروط الدفع الفعلية للعميل (إعداد الشركة أو العام) — بتتعرض قبل تأكيد الطلب. بيانات الجلسة بس.
router.get("/portal/order-terms", requirePortalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = await createSettingsResolver({ companyId: getAuthenticatedPortalCustomerId(req), memberId: req.portalAuth!.memberId });
    res.json({ paymentTerms: settings.get<string>("orders.payment_terms") });
  } catch (err) {
    next(err);
  }
});

router.get("/portal/config", (_req: Request, res: Response) => {
  res.json({
    minimumOrderQuantity: configuredMinimumOrderQuantity,
    supportPhone: process.env.PORTAL_SUPPORT_PHONE?.trim() || "",
  });
});

/* ============================================================
   POST /portal/activate — استهلاك رابط التفعيل لمرة واحدة
   التوكن الخام لا يُحفظ ولا يُعاد في أي استجابة؛ يُحوّل إلى SHA-256
   ويُستهلك داخل transaction مع تغيير كلمة المرور وتسجيل التدقيق.
============================================================ */
const portalActivationSchema = z
  .object({
    token: z.string().trim().min(20).max(200),
    password: z.string().min(6, "كلمة المرور لازم تكون 6 أحرف على الأقل"),
    confirmPassword: z.string().min(6, "تأكيد كلمة المرور مطلوب"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "تأكيد كلمة المرور غير مطابق",
  });

router.post(
  "/portal/activate",
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = portalActivationSchema.parse(req.body);
      const fresh = await activateWithAuthToken(req, data.token, data.password);
      if (fresh) {
        res.json(fresh);
        return;
      }
      const tokenHash = createHash("sha256").update(data.token).digest("hex");
      const now = new Date();
      const customer = await db.transaction(async (tx) => {
        const [activation] = await tx
          .select({
            id: portalActivationTokensTable.id,
            portalCustomerId: portalActivationTokensTable.portalCustomerId,
            expiresAt: portalActivationTokensTable.expiresAt,
            consumedAt: portalActivationTokensTable.consumedAt,
          })
          .from(portalActivationTokensTable)
          .where(eq(portalActivationTokensTable.tokenHash, tokenHash))
          .for("update")
          .limit(1);

        if (!activation) {
          throw Object.assign(new Error("رابط التفعيل غير صحيح أو منتهي"), {
            status: 400,
            code: "INVALID_ACTIVATION_TOKEN",
          });
        }
        if (activation.consumedAt) {
          throw Object.assign(new Error("تم استخدام رابط التفعيل من قبل"), {
            status: 409,
            code: "ACTIVATION_TOKEN_ALREADY_USED",
          });
        }
        if (activation.expiresAt <= now) {
          throw Object.assign(new Error("انتهت صلاحية رابط التفعيل"), {
            status: 410,
            code: "ACTIVATION_TOKEN_EXPIRED",
          });
        }

        const passwordHash = await bcrypt.hash(data.password, 12);
        const [updatedCustomer] = await tx
          .update(portalCustomersTable)
          .set({
            passwordHash,
            mustChangePassword: false,
            activatedAt: sql`coalesce(${portalCustomersTable.activatedAt}, ${now})`,
          })
          .where(eq(portalCustomersTable.id, activation.portalCustomerId))
          .returning({
            id: portalCustomersTable.id,
            fullName: portalCustomersTable.fullName,
            phone: portalCustomersTable.phone,
            email: portalCustomersTable.email,
          });
        if (!updatedCustomer) {
          throw Object.assign(new Error("حساب البوابة غير موجود"), {
            status: 404,
            code: "PORTAL_ACCOUNT_NOT_FOUND",
          });
        }
        await syncOwnerUserFromCompany(tx, activation.portalCustomerId);

        const [consumed] = await tx
          .update(portalActivationTokensTable)
          .set({ consumedAt: now })
          .where(
            and(
              eq(portalActivationTokensTable.id, activation.id),
              isNull(portalActivationTokensTable.consumedAt),
            ),
          )
          .returning({ id: portalActivationTokensTable.id });
        if (!consumed) {
          throw Object.assign(new Error("تم استخدام رابط التفعيل من قبل"), {
            status: 409,
            code: "ACTIVATION_TOKEN_ALREADY_USED",
          });
        }

        await writeAuditEvent({
          executor: tx,
          actorName: "portal_customer_activation",
          actionKey: "portal.customer.password_activated",
          resourceType: "portal_customer",
          resourceId: updatedCustomer.id,
          beforeData: {
            activationTokenId: activation.id,
            activationExpiresAt: activation.expiresAt,
          },
          afterData: { activationTokenConsumedAt: now },
          decision: "activated",
          reason: "تفعيل حساب العميل عبر رابط التفعيل",
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        return updatedCustomer;
      });

      res.json({
        message: "تم تفعيل حسابك بنجاح",
        customer: {
          id: customer.id,
          fullName: customer.fullName,
          phone: customer.phone,
          email: customer.email,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
/* ============================================================
   POST /portal/change-password — تغيير الباسورد بمعرفة الحالي
   بيشيل علامة "لازم تغيّر الباسورد" وبيقفل باقي الجلسات (غير الحالية).
============================================================ */
const changePortalPasswordSchema = z.object({
  currentPassword: z.string().min(1, "كلمة المرور الحالية مطلوبة"),
  newPassword: z.string().min(6, "كلمة المرور لازم تكون 6 أحرف على الأقل"),
});

router.post(
  "/portal/change-password",
  requirePortalAuth,
  loginRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = changePortalPasswordSchema.parse(req.body);
      getAuthenticatedPortalCustomerId(req);
      const userId = req.portalAuth?.userId;
      const currentSessionId = req.portalCustomer?.sessionId;
      if (!userId) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      const [existing] = await db
        .select({ id: portalUsersTable.id, passwordHash: portalUsersTable.passwordHash })
        .from(portalUsersTable)
        .where(eq(portalUsersTable.id, userId))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الحساب غير موجود" } });
        return;
      }
      if (!(await bcrypt.compare(data.currentPassword, existing.passwordHash))) {
        res
          .status(401)
          .json({ error: { code: "WRONG_CURRENT_PASSWORD", message: "كلمة المرور الحالية غير صحيحة" } });
        return;
      }
      if (data.currentPassword === data.newPassword) {
        res.status(400).json({
          error: { code: "PASSWORD_UNCHANGED", message: "اختار كلمة سر مختلفة عن الحالية" },
        });
        return;
      }
      const customerId = req.portalAuth!.companyId;
      await db.transaction(async (tx) => {
        await applyUserPassword(tx, userId, await bcrypt.hash(data.newPassword, 12));
        await revokeUserSessions(userId, tx, currentSessionId);
        await writeAuditEvent({
          executor: tx,
          actorName: "portal_customer",
          actionKey: "portal.customer.password_changed",
          resourceType: "portal_customer",
          resourceId: customerId,
          decision: "password_changed",
          reason: "العميل غيّر كلمة المرور بنفسه",
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });
      });
      await sendSecurityAlert(userId, "password_changed", customerId);
      res.json({ message: "تم تغيير كلمة السر" });
    } catch (err) {
      next(err);
    }
  },
);

const updatePortalProfileSchema = z.object({
  currentPassword: z.string().min(1, "كلمة المرور الحالية مطلوبة"),
  fullName: z.string().min(2, "الاسم مطلوب (حرفين على الأقل)"),
  phone: z.string().min(8, "رقم هاتف غير صحيح"),
  email: z.string().email("بريد إلكتروني غير صحيح").optional().nullable(),
  companyName: z.string().min(2, "اسم الشركة مطلوب"),
  address: z.string().max(500, "العنوان طويل جدًا").optional().nullable(),
  city: z.string().max(80, "اسم المحافظة طويل جدًا").optional().nullable(),
});
router.patch(
  "/portal/me",
  requirePortalAuth,
  requirePortalPermission("company.edit_profile"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = updatePortalProfileSchema.parse(req.body);
      const normalizedPhone = normalizePhone(data.phone);
      const normalizedEmail = normalizeEmail(data.email);
      const normalizedCompanyName = normalizeCompanyName(data.companyName);
      if (!normalizedPhone) {
        res.status(400).json({ error: { message: "رقم هاتف غير صحيح" } });
        return;
      }
      const [existing] = await db
        .select()
        .from(portalCustomersTable)
        .where(
          eq(portalCustomersTable.id, getAuthenticatedPortalCustomerId(req)),
        )
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: { message: "الحساب غير موجود" } });
        return;
      }
      const [editor] = await db
        .select({ passwordHash: portalUsersTable.passwordHash })
        .from(portalUsersTable)
        .where(eq(portalUsersTable.id, req.portalAuth!.userId))
        .limit(1);
      if (
        !editor ||
        !(await bcrypt.compare(data.currentPassword, editor.passwordHash))
      ) {
        res
          .status(401)
          .json({ error: { message: "كلمة المرور الحالية غير صحيحة" } });
        return;
      }
      if (normalizedPhone !== existing.normalizedPhone) {
        const [phoneTaken] = await db
          .select({ id: portalCustomersTable.id })
          .from(portalCustomersTable)
          .where(
            and(
              eq(portalCustomersTable.normalizedPhone, normalizedPhone),
              ne(portalCustomersTable.id, existing.id),
            ),
          )
          .limit(1);
        if (phoneTaken) {
          res
            .status(409)
            .json({ error: { message: "رقم الهاتف مستخدم بالفعل" } });
          return;
        }
      }
      const existingNormalizedEmail =
        existing.normalizedEmail ?? normalizeEmail(existing.email);
      if (normalizedEmail && normalizedEmail !== existingNormalizedEmail) {
        const [emailTaken] = await db
          .select({ id: portalCustomersTable.id })
          .from(portalCustomersTable)
          .where(
            and(
              eq(portalCustomersTable.normalizedEmail, normalizedEmail),
              ne(portalCustomersTable.id, existing.id),
            ),
          )
          .limit(1);
        if (emailTaken) {
          res
            .status(409)
            .json({ error: { message: "البريد الإلكتروني مستخدم بالفعل" } });
          return;
        }
      }
      if (req.portalAuth!.isOwner) {
        const [phoneUserTaken] = await db
          .select({ id: portalUsersTable.id })
          .from(portalUsersTable)
          .where(
            and(
              eq(portalUsersTable.normalizedPhone, normalizedPhone),
              ne(portalUsersTable.id, req.portalAuth!.userId),
            ),
          )
          .limit(1);
        if (phoneUserTaken) {
          res.status(409).json({ error: { message: "رقم الهاتف مستخدم بالفعل" } });
          return;
        }
        if (normalizedEmail) {
          const [emailUserTaken] = await db
            .select({ id: portalUsersTable.id })
            .from(portalUsersTable)
            .where(
              and(
                eq(portalUsersTable.normalizedEmail, normalizedEmail),
                ne(portalUsersTable.id, req.portalAuth!.userId),
              ),
            )
            .limit(1);
          if (emailUserTaken) {
            res.status(409).json({ error: { message: "البريد الإلكتروني مستخدم بالفعل" } });
            return;
          }
        }
      }
      const updated = await db.transaction(async (tx) => {
        if (req.portalAuth!.isOwner) {
          await tx
            .update(portalUsersTable)
            .set({
              fullName: data.fullName,
              phone: data.phone.trim(),
              normalizedPhone,
              email: normalizeOptionalText(data.email),
              normalizedEmail: normalizedEmail || null,
            })
            .where(eq(portalUsersTable.id, req.portalAuth!.userId));
        }
        const [portal] = await tx
          .update(portalCustomersTable)
          .set({
            fullName: data.fullName,
            phone: data.phone.trim(),
            normalizedPhone,
            email: normalizeOptionalText(data.email),
            normalizedEmail: normalizedEmail || null,
            companyName: data.companyName,
            normalizedCompanyName,
            city: data.city ?? null,
          })
          .where(eq(portalCustomersTable.id, existing.id))
          .returning();
        await tx
          .update(contactsTable)
          .set({
            name: data.fullName,
            phone: data.phone.trim(),
            email: normalizeOptionalText(data.email),
            company: data.companyName.trim(),
            address: data.address ?? null,
            city: data.city ?? null,
            updatedAt: new Date(),
          })
          .where(eq(contactsTable.id, existing.contactId));
        return portal;
      });
      res.json({
        id: updated.id,
        fullName: data.fullName,
        phone: data.phone,
        email: data.email ?? null,
        companyName: data.companyName,
        address: data.address ?? null,
        city: data.city ?? null,
      });
    } catch (err) {
      next(err);
    }
  },
);

/** ADR 0091: الأطوال المتاحة للعميل لكل موديل (نصوص بـ3 خانات، مرتبة). */
async function loadOfferedLengths(recipeIds: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (recipeIds.length === 0) return out;
  const rows = await db
    .select({ id: bomRecipeLengthsTable.bomRecipeId, length: bomRecipeLengthsTable.lengthM })
    .from(bomRecipeLengthsTable)
    .where(and(inArray(bomRecipeLengthsTable.bomRecipeId, recipeIds), eq(bomRecipeLengthsTable.isActive, true)))
    .orderBy(bomRecipeLengthsTable.lengthM);
  for (const r of rows) out.set(r.id, [...(out.get(r.id) ?? []), String(r.length)]);
  return out;
}
const lengthFail = (e: { code: string; message: string }) => Object.assign(new Error(e.message), { status: 400, code: e.code });

const portalCartMutationSchema = z.object({
  /** ADR 0091: الطول المختار (بالمتر) لو الموديل ليه أطوال */
  lengthM: z.string().trim().max(12).optional().nullable(),
  bomRecipeId: z.number().int().positive(),
  qty: z.coerce.number().int().min(1, "الكمية يجب أن تكون رقمًا صحيحًا موجبًا"),
  mode: z.enum(["add", "set"]).default("add"),
});
const portalRecipeParam = z.coerce.number().int().positive();

/* ============================================================
   Cart + wishlist — ملكية العميل مشتقة من التوكن فقط
============================================================ */

/** Cart/wishlist owner: one per employee (default) or shared by the company. */
async function resolveCartOwner(req: Request): Promise<{ customerId: number; memberId: number | null }> {
  const customerId = getAuthenticatedPortalCustomerId(req);
  const auth = req.portalAuth;
  if (!auth) throw Object.assign(new Error("غير مصرح"), { status: 401 });
  const settings = await createSettingsResolver({ companyId: customerId, memberId: auth.memberId });
  return {
    customerId,
    memberId: settings.get<string>("cart.scope") === "company" ? null : auth.memberId,
  };
}
const memberIsSql = (column: unknown, memberId: number | null) =>
  memberId === null ? sql`${column} IS NULL` : sql`${column} = ${memberId}`;

router.get(
  "/portal/cart",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = await resolveCartOwner(req);
      const items = await db
        .select({
          id: portalCartItemsTable.id,
          recipeId: portalCartItemsTable.bomRecipeId,
          productName: bomRecipesTable.productName,
          productCode: bomRecipesTable.productCode,
          qty: portalCartItemsTable.qty,
          lengthM: portalCartItemsTable.lengthM,
          available: sql<boolean>`${bomRecipesTable.isActive} and ${bomRecipesTable.portalVisible}`,
          createdAt: portalCartItemsTable.createdAt,
          updatedAt: portalCartItemsTable.updatedAt,
        })
        .from(portalCartItemsTable)
        .innerJoin(
          bomRecipesTable,
          eq(portalCartItemsTable.bomRecipeId, bomRecipesTable.id),
        )
        .where(
          and(
            eq(portalCartItemsTable.portalCustomerId, owner.customerId),
            memberIsSql(portalCartItemsTable.memberId, owner.memberId),
          ),
        )
        .orderBy(portalCartItemsTable.createdAt);
      // تحويل الكرتونة لكل صنف في السلة (للاقتراح وعرض «N كرتونة + M قطعة»): استعلام واحد لكل السلة.
      const byRecipe = await loadCartonConversions(items.map((i) => i.recipeId));
      res.json(items.map((i) => ({ ...i, cartonConversion: byRecipe.get(i.recipeId) ?? null })));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/portal/cart",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = portalCartMutationSchema.parse(req.body);
      const { customerId, memberId: cartMemberId } = await resolveCartOwner(req);
      const result = await db.transaction(async (tx) => {
        const [customer] = await tx
          .select({ minimumOrderQuantity: portalCustomersTable.minimumOrderQuantity })
          .from(portalCustomersTable)
          .where(eq(portalCustomersTable.id, customerId))
          .limit(1);
        if (!customer) {
          throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
        }

        const [recipe] = await tx
          .select({
            id: bomRecipesTable.id,
            productName: bomRecipesTable.productName,
            productCode: bomRecipesTable.productCode,
            isActive: bomRecipesTable.isActive,
          })
          .from(bomRecipesTable)
          .where(and(eq(bomRecipesTable.id, data.bomRecipeId), recipeSellableToCustomer()))
          .limit(1);
        if (!recipe?.isActive) {
          throw Object.assign(new Error("المنتج غير موجود في الكتالوج الحالي"), {
            status: 404,
          });
        }

        const offeredLengths = (await loadOfferedLengths([recipe.id])).get(recipe.id) ?? [];
        const lengthProblem = portalLengthError(offeredLengths, data.lengthM);
        if (lengthProblem) throw lengthFail(lengthProblem);
        const cartLength = data.lengthM ? lengthText(lengthMilli(data.lengthM)!) : null;

        const [existing] = await tx
          .select({ qty: portalCartItemsTable.qty })
          .from(portalCartItemsTable)
          .where(
            and(
              eq(portalCartItemsTable.portalCustomerId, customerId),
              memberIsSql(portalCartItemsTable.memberId, cartMemberId),
              eq(portalCartItemsTable.bomRecipeId, data.bomRecipeId),
              cartLength === null ? sql`${portalCartItemsTable.lengthM} IS NULL` : sql`${portalCartItemsTable.lengthM} = ${cartLength}`,
            ),
          )
          .limit(1);
        const minimum = Math.max(
          configuredMinimumOrderQuantity,
          customer.minimumOrderQuantity,
        );
        const nextQty =
          data.mode === "add" ?
            Number(existing?.qty || 0) + data.qty
          : data.qty;
        if (!Number.isFinite(nextQty) || nextQty < minimum) {
          throw Object.assign(
            new Error(`الحد الأدنى للكمية هو ${minimum} قطعة لكل منتج`),
            { status: 400 },
          );
        }

        const upserted = await tx.execute(sql`
          INSERT INTO portal_cart_items (portal_customer_id, member_id, bom_recipe_id, length_m, qty)
          VALUES (${customerId}, ${cartMemberId}, ${recipe.id}, ${cartLength}, ${String(nextQty)})
          ON CONFLICT (portal_customer_id, (COALESCE(member_id, 0)), bom_recipe_id, (COALESCE(length_m, 0)))
          DO UPDATE SET qty = EXCLUDED.qty, updated_at = now()
          RETURNING id, qty, length_m AS "lengthM", bom_recipe_id AS "recipeId"
        `);
        const saved = upserted.rows[0] as { id: number; qty: string; lengthM: string | null; recipeId: number };
        return { ...saved, ...recipe };
      });
      res.json(result);
    } catch (err: any) {
      if (err?.status) {
        res.status(err.status).json({ error: { ...(err.code ? { code: err.code } : {}), message: err.message } });
        return;
      }
      next(err);
    }
  },
);

router.delete(
  "/portal/cart/:bomRecipeId",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bomRecipeId = portalRecipeParam.parse(req.params.bomRecipeId);
      const owner = await resolveCartOwner(req);
      // ADR 0091: ?length= بيحدد السطر (نفس الموديل بطولين = سطرين)؛ من غيره بيمسح كل أسطر الموديل (السلوك القديم).
      const lengthRaw = typeof req.query.length === "string" ? req.query.length : null;
      const lengthDel = lengthRaw === null ? undefined : lengthMilli(lengthRaw);
      if (lengthRaw !== null && lengthDel === null) {
        res.status(400).json({ error: { message: "الطول غير صالح" } });
        return;
      }
      await db
        .delete(portalCartItemsTable)
        .where(
          and(
            eq(portalCartItemsTable.portalCustomerId, owner.customerId),
            memberIsSql(portalCartItemsTable.memberId, owner.memberId),
            eq(portalCartItemsTable.bomRecipeId, bomRecipeId),
            lengthDel === undefined ? undefined : sql`${portalCartItemsTable.lengthM} = ${lengthText(lengthDel!)}`,
          ),
        );
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/portal/wishlist",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = await resolveCartOwner(req);
      const items = await db
        .select({
          id: portalWishlistItemsTable.id,
          recipeId: portalWishlistItemsTable.bomRecipeId,
          productName: bomRecipesTable.productName,
          productCode: bomRecipesTable.productCode,
          description: bomRecipesTable.description,
          available: bomRecipesTable.isActive,
          createdAt: portalWishlistItemsTable.createdAt,
        })
        .from(portalWishlistItemsTable)
        .innerJoin(
          bomRecipesTable,
          eq(portalWishlistItemsTable.bomRecipeId, bomRecipesTable.id),
        )
        .where(
          and(
            eq(portalWishlistItemsTable.portalCustomerId, owner.customerId),
            memberIsSql(portalWishlistItemsTable.memberId, owner.memberId),
          ),
        )
        .orderBy(desc(portalWishlistItemsTable.createdAt));
      res.json(items);
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  "/portal/wishlist",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bomRecipeId = portalRecipeParam.parse(req.body?.bomRecipeId);
      const { customerId, memberId: wishMemberId } = await resolveCartOwner(req);
      const [recipe] = await db
        .select({
          id: bomRecipesTable.id,
          productName: bomRecipesTable.productName,
          productCode: bomRecipesTable.productCode,
        })
        .from(bomRecipesTable)
        .where(
          and(
            eq(bomRecipesTable.id, bomRecipeId),
            eq(bomRecipesTable.isActive, true),
            recipeSellableToCustomer(),
          ),
        )
        .limit(1);
      if (!recipe) {
        res
          .status(404)
          .json({ error: { message: "المنتج غير موجود في الكتالوج الحالي" } });
        return;
      }
      const wished = await db.execute(sql`
        INSERT INTO portal_wishlist_items (portal_customer_id, member_id, bom_recipe_id)
        VALUES (${customerId}, ${wishMemberId}, ${bomRecipeId})
        ON CONFLICT (portal_customer_id, (COALESCE(member_id, 0)), bom_recipe_id) DO NOTHING
        RETURNING id
      `);
      const saved = wished.rows[0] as { id: number } | undefined;
      res.status(201).json({
        id: saved?.id || null,
        recipeId: recipe.id,
        productName: recipe.productName,
        productCode: recipe.productCode,
        active: true,
      });
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  "/portal/wishlist/:bomRecipeId",
  requirePortalAuth,
  requirePortalPermission("cart.use"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const bomRecipeId = portalRecipeParam.parse(req.params.bomRecipeId);
      const owner = await resolveCartOwner(req);
      await db
        .delete(portalWishlistItemsTable)
        .where(
          and(
            eq(portalWishlistItemsTable.portalCustomerId, owner.customerId),
            memberIsSql(portalWishlistItemsTable.memberId, owner.memberId),
            eq(portalWishlistItemsTable.bomRecipeId, bomRecipeId),
          ),
        );
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/my-orders — تتبع حقيقي لطلبات العميل
   بنجمّع أوامر الإنتاج الحقيقية بتاعة العميل حسب الإرسالية (batchRef)،
   وبنرجّع workflowStatus الحالي مباشرة من أمر الإنتاج.
============================================================ */
router.get(
  "/portal/my-orders",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerId = getAuthenticatedPortalCustomerId(req);
      const auth = req.portalAuth;
      if (!auth || !(auth.can("orders.view_own") || auth.can("orders.view_company"))) {
        res.status(403).json({
          error: { code: "PORTAL_PERMISSION_DENIED", message: "مفيش عندك صلاحية للحاجة دي" },
        });
        return;
      }
      // "mine" = اللي أنا بعتها بس. الرئيس/اللي ليه صلاحية يشوف الشركة كلها.
      const wantsAll = req.query.scope !== "mine" && auth.can("orders.view_company");
      const cancelSettings = await createSettingsResolver({ companyId: customerId, memberId: auth.memberId });
      const cancelMax = cancelSettings.get<string | null>("orders.cancel.company_max_status");
      const requestedPage = Number(req.query.page ?? 1);
      const requestedLimit = Number(req.query.limit ?? 20);
      const page =
        Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
      const limit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 50)
          : 20;
      const offset = (page - 1) * limit;
      const rawOrders = await db
        .select()
        .from(productionWorkflowOrdersTable)
        .where(
          and(
            eq(productionWorkflowOrdersTable.portalCustomerId, customerId),
            wantsAll
              ? undefined
              : eq(productionWorkflowOrdersTable.submittedByMemberId, auth.memberId),
          ),
        )
        .orderBy(desc(productionWorkflowOrdersTable.createdAt))
        .limit(limit)
        .offset(offset);
      const submitterIds = [
        ...new Set(rawOrders.flatMap((o) => (o.submittedByMemberId ? [o.submittedByMemberId] : []))),
      ];
      const submitters = submitterIds.length
        ? await db
            .select({ memberId: portalMembersTable.id, fullName: portalUsersTable.fullName })
            .from(portalMembersTable)
            .innerJoin(portalUsersTable, eq(portalUsersTable.id, portalMembersTable.userId))
            .where(
              and(
                inArray(portalMembersTable.id, submitterIds),
                eq(portalMembersTable.companyId, customerId),
              ),
            )
        : [];
      const submitterName = new Map(submitters.map((m) => [m.memberId, m.fullName]));
      const recipeIds = [
        ...new Set(
          rawOrders.flatMap((order) =>
            order.bomRecipeId ? [order.bomRecipeId] : [],
          ),
        ),
      ];
      const recipeCodes = recipeIds.length
        ? await db
            .select({
              id: bomRecipesTable.id,
              productCode: bomRecipesTable.productCode,
            })
            .from(bomRecipesTable)
            .where(inArray(bomRecipesTable.id, recipeIds))
        : [];
      const productCodeByRecipe = new Map(
        recipeCodes.map((recipe) => [recipe.id, recipe.productCode]),
      );
      const orders = rawOrders.map((order) => ({
        ...order,
        productCode: order.bomRecipeId
          ? productCodeByRecipe.get(order.bomRecipeId) || null
          : null,
      }));

      // تجميع الأصناف حسب مرجع الإرسالة الواحدة (batchRef) — نفس المنطق
      // المستخدم في صفحة مراجعة الطلبات عند الموظف (portal-orders.ts)
      const batchesMap = new Map<
        string,
        { batchRef: string; createdAt: Date; items: typeof orders }
      >();
      for (const o of orders) {
        const ref = o.salesOrderRef || o.orderNumber;
        if (!batchesMap.has(ref))
          batchesMap.set(ref, {
            batchRef: ref,
            createdAt: o.createdAt,
            items: [],
          });
        batchesMap.get(ref)!.items.push(o);
      }

      const batchRefs = [...batchesMap.keys()];
      const reviews =
        batchRefs.length ?
          await db
            .select()
            .from(portalOrderReviewsTable)
            .where(inArray(portalOrderReviewsTable.batchRef, batchRefs))
        : [];
      const reviewByBatch = new Map(reviews.map((r) => [r.batchRef, r]));
      const feedbackByBatch = await feedbackOf(db, customerId, batchRefs);
      const data = [...batchesMap.values()]
        .map((b) => ({
          batchRef: b.batchRef,
          createdAt: b.createdAt,
          // 58: تقييم الطلب بعد التسليم. التقييم نفسه + هل العضو ده يقدر يقيّم دلوقتي (اتسلّم كله، ماتقيّمش، وليه صلاحية).
          feedback: feedbackByBatch.get(b.batchRef) ?? null,
          canRate:
            !feedbackByBatch.has(b.batchRef) &&
            feedbackEligibility(b.items.map((i) => (i.customerCancelledAt ? "cancelled" : i.workflowStatus))) === "ok" &&
            memberMayRate({ canViewCompany: auth.can("orders.view_company"), canViewOwn: auth.can("orders.view_own"), memberId: auth.memberId, submitters: b.items.map((i) => i.submittedByMemberId ?? null) }),
          overallStatus: computeBatchRollupStatus({
            itemStatuses: b.items.map((i) => (i.customerCancelledAt ? "cancelled" : i.workflowStatus)),
            hasReview: reviewByBatch.has(b.batchRef),
          }),
          items: b.items.map((raw) => {
            // العميل بيشوف الصنف الملغي منه "ملغي" حتى لو الإنتاج لسه ماشي عندنا.
            const item = raw.customerCancelledAt ? { ...raw, workflowStatus: "cancelled", notes: raw.customerCancelReason ?? raw.notes } : raw;
            const review = reviewByBatch.get(b.batchRef);
            const rejection =
              item.workflowStatus === "cancelled" ?
                {
                  type: "cancelled",
                  reason: item.notes || null,
                }
              : item.workflowStatus === "materials_rejected" ?
                {
                  type: "materials_rejected",
                  reason: item.warehouseComment || null,
                }
              : review?.status === "rejected" ?
                {
                  type: "review_rejected",
                  reason: review.rejectReason || review.replyMessage || null,
                }
              : null;
            return {
              ...toPortalOrderItem(item),
              bomRecipeId: item.bomRecipeId,
              productCode: item.productCode,
              timeline: buildPortalTimeline(item, review),
              rejection,
              // Phase 3: الفرونت إند يعتمد على القيمة دي بس عشان يقرر يعرض
              // زرار الإلغاء ولا لأ — نفس منطق src/lib/cancellation.ts بالظبط.
              // Plan 02: الإلغاء بيتحدد بصلاحيات الموظف مش بالمرحلة بس.
              canCancel: (() => {
                if (auth.can("orders.cancel_company")) {
                  return decideCompanyCancel(item.workflowStatus, cancelMax).allowed;
                }
                return (
                  auth.can("orders.cancel_own") &&
                  item.submittedByMemberId === auth.memberId &&
                  isCancellableStatus(item.workflowStatus)
                );
              })(),
              lateCancel:
                auth.can("orders.cancel_company") &&
                decideCompanyCancel(item.workflowStatus, cancelMax).allowed &&
                !isCancellableStatus(item.workflowStatus),
              submittedBy: item.submittedByMemberId
                ? {
                    memberId: item.submittedByMemberId,
                    name: submitterName.get(item.submittedByMemberId) ?? null,
                    isMe: item.submittedByMemberId === auth.memberId,
                  }
                : null,
            };
          }),
          review:
            reviewByBatch.get(b.batchRef) ?
              {
                status: reviewByBatch.get(b.batchRef)!.status,
                replyMessage: reviewByBatch.get(b.batchRef)!.replyMessage,
                rejectReason: reviewByBatch.get(b.batchRef)!.rejectReason,
                expectedDelivery:
                  reviewByBatch.get(b.batchRef)!.expectedDelivery,
                createdAt: reviewByBatch.get(b.batchRef)!.createdAt,
              }
            : null,
        }))
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );

      res.json({
        data,
        pagination: {
          page,
          limit,
          hasMore: rawOrders.length === limit,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/products — كتالوج المنتجات (عام، من غير تسجيل دخول)
   بيسحب من وصفات التصنيع الحقيقية — أي منتج يتضاف في صفحة الهندسة (تبويب وصفات التصنيع) يظهر هنا تلقائي
============================================================ */
router.get(
  "/portal/products",
  // BR-1: لا تصفّح قبل تسجيل الدخول. كان الكتالوج (بصور المنتجات كلها base64 وعدد الطلبات
  // لكل منتج) متاح لأي زائر بدون تسجيل.
  requirePortalAuth,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      // Phase 1 (Governance & Portal project): the catalog is now sourced
      // from صفحة البيانات الأساسية (Foundation) when a recipe is linked —
      // Foundation's code/name/base unit are preferred over the BOM
      // recipe's own denormalized fields. Legacy recipes without a
      // foundation_item_id yet keep working exactly as before, unaffected.
      const recipes = await db
        .select({
          id: bomRecipesTable.id,
          productCode: bomRecipesTable.productCode,
          productName: bomRecipesTable.productName,
          description: bomRecipesTable.description,
          isActive: bomRecipesTable.isActive,
          foundationItemId: bomRecipesTable.foundationItemId,
          foundationCode: foundationItemsTable.code,
          foundationName: foundationItemsTable.name,
          foundationBaseUnit: foundationItemsTable.baseUnit,
          orderCount: sql<number>`count(${productionWorkflowOrdersTable.id})::int`,
        })
        .from(bomRecipesTable)
        .leftJoin(
          productionWorkflowOrdersTable,
          eq(
            productionWorkflowOrdersTable.bomRecipeId,
            bomRecipesTable.id,
          ),
        )
        .leftJoin(
          foundationItemsTable,
          eq(foundationItemsTable.id, bomRecipesTable.foundationItemId),
        )
        .where(and(eq(bomRecipesTable.isActive, true), recipeSellableToCustomer()))
        .groupBy(
          bomRecipesTable.id,
          bomRecipesTable.productCode,
          bomRecipesTable.productName,
          bomRecipesTable.description,
          bomRecipesTable.isActive,
          bomRecipesTable.foundationItemId,
          foundationItemsTable.code,
          foundationItemsTable.name,
          foundationItemsTable.baseUnit,
        )
        .orderBy(bomRecipesTable.productName);

      // Phase 2 (Governance & Portal project): attach each product's primary
      // image (if any) in one extra query rather than joining (joining would
      // multiply rows once secondary images exist too, which would break the
      // groupBy above).
      const recipeIds = recipes.map((r) => r.id);
      const primaryImages = recipeIds.length
        ? await db
            .select({
              bomRecipeId: productImagesTable.bomRecipeId,
              imageData: productImagesTable.imageData,
            })
            .from(productImagesTable)
            .where(
              and(
                inArray(productImagesTable.bomRecipeId, recipeIds),
                eq(productImagesTable.role, "primary"),
              ),
            )
        : [];
      const primaryImageByRecipe = new Map(
        primaryImages.map((img) => [img.bomRecipeId, img.imageData]),
      );

      const cartonByRecipe = await loadCartonConversions(recipeIds);
      const lengthsByRecipe = await loadOfferedLengths(recipeIds);
      const products = recipes.map((r) => {
        const identity = resolvePortalProductIdentity(
          { productCode: r.productCode, productName: r.productName },
          r.foundationCode
            ? {
                code: r.foundationCode,
                name: r.foundationName!,
                baseUnit: r.foundationBaseUnit!,
              }
            : null,
        );
        return {
          id: r.id,
          ...identity,
          description: r.description,
          isActive: r.isActive,
          orderCount: r.orderCount,
          primaryImage: primaryImageByRecipe.get(r.id) ?? null,
          cartonConversion: cartonByRecipe.get(r.id) ?? null,
          lengths: lengthsByRecipe.get(r.id) ?? [],
        };
      });
      res.json(products);
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   GET /portal/products/:id — تفاصيل منتج واحد (لما العميل يدوس على الاسم)
============================================================ */
router.get(
  "/portal/products/:id",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!id) {
        res.status(400).json({ error: { message: "منتج غير صحيح" } } as any);
        return;
      }

      const [recipe] = await db
        .select()
        .from(bomRecipesTable)
        .where(
          and(eq(bomRecipesTable.id, id), eq(bomRecipesTable.isActive, true), recipeSellableToCustomer()),
        )
        .limit(1);
      if (!recipe) {
        res.status(404).json({ error: { message: "المنتج غير موجود" } });
        return;
      }

      // Phase 1 (Governance & Portal project): prefer Foundation's code/name/
      // base unit when this recipe is linked, same rule as GET /portal/products.
      let foundationItem: typeof foundationItemsTable.$inferSelect | undefined;
      if (recipe.foundationItemId) {
        [foundationItem] = await db
          .select()
          .from(foundationItemsTable)
          .where(eq(foundationItemsTable.id, recipe.foundationItemId))
          .limit(1);
      }

      // Phase 5 (Governance & Portal project): carton ↔ piece ordering. A
      // "carton" conversion is any صفحة البيانات الأساسية unit conversion
      // for this item whose toUnit is the item's own base selling unit —
      // i.e. "1 <fromUnit> = <factor> <baseUnit>" (e.g. "1 box = 12 piece").
      // Only exposed when it's a real whole-number multiple > 1; otherwise
      // there is no carton option and the portal only offers the base unit.
      let cartonConversion: CartonConversion | null = null;
      if (foundationItem) {
        const [conversion] = await db
          .select()
          .from(foundationUnitConversionsTable)
          .where(
            and(
              eq(foundationUnitConversionsTable.itemId, foundationItem.id),
              eq(foundationUnitConversionsTable.toUnit, foundationItem.baseUnit),
              eq(foundationUnitConversionsTable.active, true),
            ),
          )
          .limit(1);
        cartonConversion = toCartonConversion(conversion);
      }

      const items = await db
        .select()
        .from(bomRecipeItemsTable)
        .where(eq(bomRecipeItemsTable.recipeId, id));

      // Phase 3 (Governance & Portal project): "أهم مكونات هذا المنتج".
      // ⚠️ أمان: بنختار الأعمدة المسموحة بالاسم فقط (الاسم + الصورة) —
      // مش بنعمل spread للصف كله — عشان الكمية والوحدة وسعر التكلفة
      // (بيانات داخلية) يستحيل تتسرب لردّ العميل بالغلط لو الجدول اتوسّع بعدين.
      // نفس القاعدة دي مطبّقة ومختبرة في src/lib/featuredIngredients.ts.
      const featuredRows = await db
        .select({
          materialName: bomRecipeItemsTable.materialName,
          isFeatured: bomRecipeItemsTable.isFeatured,
          featuredImageData: bomRecipeItemsTable.featuredImageData,
        })
        .from(bomRecipeItemsTable)
        .where(
          and(
            eq(bomRecipeItemsTable.recipeId, id),
            eq(bomRecipeItemsTable.isFeatured, true),
          ),
        );
      const featuredIngredients = toPortalFeaturedIngredients(featuredRows);

      // Phase 2 (Governance & Portal project): primary + ordered secondary
      // images, never leaked with any cost/qty data (this route never
      // selected those fields anyway).
      const images = await db
        .select({
          role: productImagesTable.role,
          imageData: productImagesTable.imageData,
          sortOrder: productImagesTable.sortOrder,
        })
        .from(productImagesTable)
        .where(eq(productImagesTable.bomRecipeId, id))
        .orderBy(productImagesTable.sortOrder);
      const primaryImage =
        images.find((img) => img.role === "primary")?.imageData ?? null;
      const secondaryImages = images
        .filter((img) => img.role === "secondary")
        .map((img) => img.imageData);

      const identity = resolvePortalProductIdentity(
        { productCode: recipe.productCode, productName: recipe.productName },
        foundationItem ?? null,
      );
      res.json({
        id: recipe.id,
        ...identity,
        description: recipe.description,
        componentsCount: items.length,
        primaryImage,
        secondaryImages,
        featuredIngredients,
        cartonConversion,
        lengths: (await loadOfferedLengths([recipe.id])).get(recipe.id) ?? [],
      });
    } catch (err) {
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/orders — إرسال طلب (ممكن أكتر من منتج في نفس الإرسالة)
   كل منتج بيتحول لأمر إنتاج مستقل بالحالة "new"، وكل الأوامر دي بتتشارك
   نفس "مرجع الإرسالة" (batchRef) عشان الاتش آر يشوفهم مجمّعين مع بعض.
============================================================ */
export const submitOrderSchema = z.object({
  items: z
    .array(
      z.object({
        bomRecipeId: z.number().int().positive(),
        qty: z
          .string()
          .regex(/^(?=.*[1-9])[0-9]{1,6}(?:\.[0-9]{1,3})?$/),
        unit: z.string().optional().default("قطعة"),
        /** ADR 0091: الطول المختار بالمتر (إجباري لو الموديل ليه أطوال متاحة) */
        lengthM: z.string().trim().max(12).optional().nullable(),
        // Phase 5 (Governance & Portal project): which unit the customer
        // typed `qty` in. "piece" (default) means qty is already canonical.
        // "carton" means qty is a carton count and must be converted to
        // pieces server-side (never trust a client-computed piece count).
        orderUnit: z.enum(["piece", "carton"]).optional().default("piece"),
      }),
    )
    .min(1, "لازم تختار منتج واحد على الأقل")
    .max(50, "لا يمكن إرسال أكثر من 50 منتجًا في الطلب الواحد"),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  notes: z.string().max(1000).optional().nullable(),
  idempotencyKey: z.string().min(8).max(150),
  /** عرض سعر (45أ): لو اتبعت، السطور والكميات والأسعار بتيجي من العرض نفسه مش من الطلب. */
  quoteId: z.number().int().positive().optional(),
});

router.post(
  "/portal/orders",
  requirePortalAuth,
  requirePortalPermission("orders.create"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = submitOrderSchema.parse(req.body);
      const auth = req.portalAuth!;
      const [customer] = await db
        .select()
        .from(portalCustomersTable)
        .where(
          eq(portalCustomersTable.id, getAuthenticatedPortalCustomerId(req)),
        )
        .limit(1);
      if (!customer) {
        res.status(404).json({ error: { message: "الحساب غير موجود" } });
        return;
      }
      const [submitter] = await db
        .select({
          fullName: portalUsersTable.fullName,
          mustChangePassword: portalUsersTable.mustChangePassword,
        })
        .from(portalUsersTable)
        .where(eq(portalUsersTable.id, auth.userId))
        .limit(1);
      if (!submitter) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      if (submitter.mustChangePassword) {
        res.status(403).json({
          error: {
            code: "PASSWORD_CHANGE_REQUIRED",
            message: "غيّر كلمة السر المؤقتة الأول، وبعدها ابعت الطلب",
          },
        });
        return;
      }
      // Phase 5 (Governance & Portal project): canonicalize every carton-
      // entered item to a piece quantity BEFORE any validation or storage,
      // using the conversion looked up server-side (never trust a
      // client-computed piece count — a customer could otherwise claim any
      // conversion factor to sneak under the minimum-quantity check).
      // طلب من عرض سعر (45أ): السطور والكميات من العرض مش من العميل، والسعر متفق عليه.
      let quoteCtx: { id: number; prices: Map<number, string> } | null = null;
      let sourceItems = data.items;
      if (data.quoteId !== undefined) {
        const [quote] = await db.select().from(priceQuotesTable).where(eq(priceQuotesTable.id, data.quoteId)).limit(1);
        const refused = orderRefusal(quote ?? null, customer.id, todayCairo(new Date()));
        if (refused !== null) {
          res.status(refused === "NOT_FOUND" ? 404 : 409).json({ error: { code: `QUOTE_${refused}`, message: ORDER_REFUSAL_TEXT[refused] } });
          return;
        }
        const quoteLines = await db.select().from(priceQuoteLinesTable).where(eq(priceQuoteLinesTable.quoteId, data.quoteId)).orderBy(asc(priceQuoteLinesTable.id));
        quoteCtx = { id: data.quoteId, prices: new Map(quoteLines.map((l) => [l.bomRecipeId, l.unitPrice])) };
        sourceItems = quoteLines.map((l) => ({ bomRecipeId: l.bomRecipeId, qty: String(Number(l.qty)), unit: "قطعة", orderUnit: "piece" as const }));
      }
      const canonicalItems = await Promise.all(
        sourceItems.map(async (item) => {
          if (item.orderUnit !== "carton") {
            return { ...item, qty: item.qty, unit: item.unit };
          }
          const [recipeForConversion] = await db
            .select({ foundationItemId: bomRecipesTable.foundationItemId })
            .from(bomRecipesTable)
            .where(eq(bomRecipesTable.id, item.bomRecipeId))
            .limit(1);
          if (!recipeForConversion?.foundationItemId) {
            throw Object.assign(
              new Error(
                "المنتج ده مش متاح للطلب بالكرتونة — اطلبه بالقطعة",
              ),
              { status: 400 },
            );
          }
          const [foundationItemForConversion] = await db
            .select()
            .from(foundationItemsTable)
            .where(eq(foundationItemsTable.id, recipeForConversion.foundationItemId))
            .limit(1);
          const [conversion] = await db
            .select()
            .from(foundationUnitConversionsTable)
            .where(
              and(
                eq(
                  foundationUnitConversionsTable.itemId,
                  recipeForConversion.foundationItemId,
                ),
                eq(
                  foundationUnitConversionsTable.toUnit,
                  foundationItemForConversion?.baseUnit ?? "",
                ),
                eq(foundationUnitConversionsTable.active, true),
              ),
            )
            .limit(1);
          const factor = conversion ? Number(conversion.factor) : 0;
          if (!conversion || !Number.isInteger(factor) || factor <= 1) {
            throw Object.assign(
              new Error(
                "المنتج ده مش متاح للطلب بالكرتونة — اطلبه بالقطعة",
              ),
              { status: 400 },
            );
          }
          const pieceQty = Number(item.qty) * factor;
          return { ...item, qty: String(pieceQty), unit: "قطعة" };
        }),
      );

      const orderSettings = await createSettingsResolver({
        companyId: customer.id,
        memberId: auth.memberId,
      });
      const paymentTerms = orderSettings.get<string>("orders.payment_terms"); // لقطة وقت الطلب
      const effectiveMinQty = Math.max(
        configuredMinimumOrderQuantity,
        customer.minimumOrderQuantity,
        orderSettings.get<number>("orders.min_qty"),
      );
      for (const item of canonicalItems) {
        const quantity = Number(item.qty);
        if (!Number.isFinite(quantity) || quantity < effectiveMinQty) {
          res.status(400).json({
            error: {
              message: `الحد الأدنى للكمية هو ${effectiveMinQty} قطعة لكل منتج`,
            },
          });
          return;
        }
      }

      // حدود الموظف (بتحطها إدارة الشركة): الرئيس مالوش حدود.
      const limits = auth.isOwner ? {} : auth.limits;
      const refusal = (message: string) => {
        res.status(422).json({ error: { code: "MEMBER_LIMIT_EXCEEDED", message } });
      };
      if (limits.maxLinesPerOrder && canonicalItems.length > limits.maxLinesPerOrder) {
        refusal(`الحد المسموح لك ${limits.maxLinesPerOrder} منتج في الطلب الواحد`);
        return;
      }
      if (
        limits.maxQtyPerLine &&
        canonicalItems.some((i) => Number(i.qty) > limits.maxQtyPerLine!)
      ) {
        refusal(`أقصى كمية مسموحة لك للمنتج الواحد ${limits.maxQtyPerLine}`);
        return;
      }
      if (limits.maxOrdersPerDay) {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [today] = await db
          .select({ n: sql<number>`count(distinct ${productionWorkflowOrdersTable.salesOrderRef})::int` })
          .from(productionWorkflowOrdersTable)
          .where(
            and(
              eq(productionWorkflowOrdersTable.submittedByMemberId, auth.memberId),
              gte(productionWorkflowOrdersTable.createdAt, since),
            ),
          );
        if ((today?.n ?? 0) >= limits.maxOrdersPerDay) {
          refusal(`وصلت للحد اليومي (${limits.maxOrdersPerDay} طلبات في 24 ساعة)`);
          return;
        }
      }
      // batchRef بسيط لتجميع منتجات نفس الإرسالة بصريًا عند الاتش آر
      const batchRef = `PORTAL-${Date.now().toString(36).toUpperCase()}`;

      // Phase 3: قواعد طريقة التسليم بتتقرا مرة واحدة برّه الحلقة — نفس
      // القواعد بتتطبق على كل سطر في الإرسالية.
      const deliveryRules = await db
        .select()
        .from(deliveryMethodRulesTable)
        .where(eq(deliveryMethodRulesTable.isActive, true));

      // عدد القطع في الكرتونة وقت الطلب (بيتسجّل على كل سطر عشان العرض بالكراتين والقطع)
      const cartonAtOrder = await loadCartonConversions(canonicalItems.map((i) => i.bomRecipeId));

      // اتفاقيات الأسعار الشغالة (45ب): لو مفيش عرض، السطر بياخد سعر الاتفاقية تلقائيًا ومتقفل.
      const agreementToday = todayCairo(new Date());
      const agreements = quoteCtx
        ? []
        : await db
            .select()
            .from(priceAgreementsTable)
            .where(and(eq(priceAgreementsTable.portalCustomerId, customer.id), eq(priceAgreementsTable.status, "active")));

      const routingByRecipe = await loadRecipeRoutings(canonicalItems.map((i) => i.bomRecipeId), todayCairo(new Date()));
      const createdOrders = await db.transaction(async (tx: Transaction) => {
        const results = [];
        let runningValue = 0;
        if (quoteCtx) {
          // قفل العرض: طلبين متزامنين من نفس العرض ما يعدّوش الاتنين.
          const [locked] = await tx.select().from(priceQuotesTable).where(eq(priceQuotesTable.id, quoteCtx.id)).for("update").limit(1);
          const again = orderRefusal(locked ?? null, customer.id, todayCairo(new Date()));
          if (again !== null) throw Object.assign(new Error(ORDER_REFUSAL_TEXT[again]), { status: 409, code: `QUOTE_${again}` });
        }
        const offeredByRecipe = await loadOfferedLengths(canonicalItems.map((i) => i.bomRecipeId));
        for (const item of canonicalItems) {
          const [recipe] = await tx
            .select()
            .from(bomRecipesTable)
            .where(
              and(
                eq(bomRecipesTable.id, item.bomRecipeId),
                eq(bomRecipesTable.isActive, true),
                recipeSellableToCustomer(),
              ),
            )
            .limit(1);
          if (!recipe) {
            throw Object.assign(
              new Error(
                `أحد المنتجات المختارة غير موجود (رقم ${item.bomRecipeId})`,
              ),
              { status: 400 },
            );
          }
          // ADR 0091: الطول إجباري ومن الأطوال المتاحة لو الموديل ليه أطوال. طلب عرض السعر مالوش طول (الموظف بيحدده).
          let orderLength: string | null = null;
          if (!quoteCtx) {
            const lengthProblem = portalLengthError(offeredByRecipe.get(item.bomRecipeId) ?? [], item.lengthM);
            if (lengthProblem) throw lengthFail(lengthProblem);
            orderLength = item.lengthM ? lengthText(lengthMilli(item.lengthM)!) : null;
          }
          const orderNumber = await generateWorkflowOrderNumber(tx);
          const qtyNumber = Number(item.qty);

          // Phase 3: اقتراح تاريخ تسليم تلقائي — راجع src/lib/dueDateSuggestion.ts
          // للصيغة الكاملة. neededBy يبدأ مساوي للاقتراح ويقدر يتغيّر بعدين
          // لو المبيعات عدّلته وقت المراجعة (POST /portal-orders/:batchRef/confirm).
          const suggestion = await suggestDueDate({
            expectedProductionDays: recipe.expectedProductionDays,
            qty: qtyNumber,
            outputQty: Number(recipe.outputQty),
          });

          // Phase 3: تسعير مرجعي فقط — بيتعرض للعميل كتقدير، ومايتحسبش في
          // أي فاتورة أو رصيد. السعر الحقيقي لسه بيتحدد يدويًا وقت المراجعة
          // بدون أي تغيير في المنطق ده.
          const agreement = quoteCtx ? null : pickAgreement(agreements, item.bomRecipeId, agreementToday);
          const agreedUnitPrice = quoteCtx?.prices.get(item.bomRecipeId) ?? agreement?.unitPrice ?? null;
          const referenceUnitPrice = agreedUnitPrice ?? recipe.referencePrice;
          const referenceLineTotal =
            referenceUnitPrice !== null ?
              (qtyNumber * Number(referenceUnitPrice)).toFixed(2)
            : null;

          const suggestedDeliveryMethod = computeDeliveryMethod(
            deliveryRules,
            {
              qty: qtyNumber,
              value: Number(referenceLineTotal ?? 0),
              timing: "any",
            },
          );

          const [inserted] = await tx
            .insert(productionWorkflowOrdersTable)
            .values({
              orderNumber,
               workflowStatus: "awaiting_operations_claim",
              productName: recipe.productName,
              qty: item.qty,
              unit: item.unit,
              lengthM: orderLength,
              piecesPerCarton: cartonAtOrder.get(item.bomRecipeId)?.piecesPerCarton ?? null,
              paymentTerms,
              bomRecipeId: item.bomRecipeId,
              routingSnapshot: routingByRecipe.get(item.bomRecipeId) ?? null,
              customerName:
                customer.companyName ?
                  `${customer.fullName} — ${customer.companyName}`
                : customer.fullName,
              customerPhone: customer.phone,
              orderSource: "website",
              salesOrderRef: batchRef,
               portalCustomerId: customer.id,
              priority: data.priority,
              notes: data.notes ?? null,
              neededBy: suggestion.date,
              suggestedDueDate: suggestion.date,
              referenceUnitPrice,
              referenceLineTotal,
              quoteId: quoteCtx?.id ?? null,
              agreedUnitPrice,
              agreementId: agreement?.id ?? null,
              suggestedDeliveryMethod,
              // ✅ عميل البوابة مش موظف، فمفيش له userId حقيقي في نظام الموظفين —
              // بنسجّل رقمه هو نفسه هنا (namespace مختلف عن system_users، مرجعي بس)
              createdById: customer.id,
              createdByName: `${submitter.fullName} (عبر بوابة العملاء)`,
              createdByKind: "portal_member",
              submittedByMemberId: auth.memberId,
            })
            .returning();
          results.push(inserted);
          if (limits.maxOrderValue) {
            runningValue += Number(referenceLineTotal ?? 0);
            if (runningValue > limits.maxOrderValue) {
              throw Object.assign(
                new Error(
                  `قيمة الطلب التقديرية أكبر من الحد المسموح لك (${limits.maxOrderValue})`,
                ),
                { status: 422, code: "MEMBER_LIMIT_EXCEEDED" },
              );
            }
          }
        }
        if (quoteCtx) {
          await tx
            .update(priceQuotesTable)
            .set({ status: "ordered", batchRef, decidedAt: new Date(), decidedByName: submitter.fullName, updatedAt: new Date() })
            .where(eq(priceQuotesTable.id, quoteCtx.id));
        }
        return results;
      });

      const totalItems = createdOrders.length;
      await notifyRole("hr", {
        type: "portal_order_received",
        title: `طلب جديد من بوابة العملاء — ${customer.fullName}`,
        body: `${customer.fullName}${customer.companyName ? " (" + customer.companyName + ")" : ""} بعت طلب فيه ${totalItems} ${totalItems === 1 ? "منتج" : "منتجات"}. الأولوية: ${priorityLabel(data.priority)}.`,
        referenceType: "production_workflow",
        referenceId: createdOrders[0].id,
      });
      await notifyRole("chairman", {
        type: "portal_order_received",
        title: `طلب جديد من بوابة العملاء — ${customer.fullName}`,
        body: `${customer.fullName}${customer.companyName ? " (" + customer.companyName + ")" : ""} بعت طلب فيه ${totalItems} ${totalItems === 1 ? "منتج" : "منتجات"}.`,
        referenceType: "production_workflow",
        referenceId: createdOrders[0].id,
      });
      await notifyRole("operations_manager", {
        type: "operations_line_awaiting_claim",
        title: `طلب بوابة ينتظر استلام مدير التشغيل — ${batchRef}`,
        body: `وصلت ${totalItems} سطور إنتاج من طلب البوابة ${batchRef}، وهي تنتظر بوابة مدير التشغيل.`,
        referenceType: "production_workflow",
        referenceId: createdOrders[0].id,
      });

      res.status(201).json({
        message: "تم إرسال طلبك بنجاح، وهيتم التواصل معك قريبًا",
        orders: createdOrders,
        batchRef,
      });
    } catch (err: any) {
      if (err?.status) {
        res
          .status(err.status)
          .json({ error: { ...(err.code ? { code: err.code } : {}), message: err.message } } as any);
        return;
      }
      next(err);
    }
  },
);

/* ============================================================
   POST /portal/orders/:id/cancel — إلغاء صنف واحد من طرف العميل نفسه
   (Phase 3) — مسموح بس لسه قبل الإنتاج؛ راجع src/lib/cancellation.ts
   للحدود بالظبط وليه الإندپوينت ده منفصل عن إلغاء الموظف الداخلي العام.
============================================================ */
const cancelPortalOrderSchema = z.object({
  reason: z.string().max(500).optional().nullable(),
});

router.post(
  "/portal/orders/:id/cancel",
  requirePortalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: { message: "معرّف غير صحيح" } });
        return;
      }
      const data = cancelPortalOrderSchema.parse(req.body ?? {});
      const customerId = getAuthenticatedPortalCustomerId(req);
      const auth = req.portalAuth;
      if (!auth) {
        res.status(401).json({ error: { message: "غير مصرح" } });
        return;
      }
      const canCompany = auth.can("orders.cancel_company");
      const canOwn = auth.can("orders.cancel_own");
      if (!canCompany && !canOwn) {
        res.status(403).json({
          error: { code: "PORTAL_PERMISSION_DENIED", message: "مفيش عندك صلاحية للحاجة دي" },
        });
        return;
      }
      const settings = await createSettingsResolver({ companyId: customerId, memberId: auth.memberId });
      const maxStatus = settings.get<string | null>("orders.cancel.company_max_status");

      const { updated, late, stage, invoiceOutcome } = await db.transaction(async (tx: Transaction) => {
        const [order] = await tx
          .select()
          .from(productionWorkflowOrdersTable)
          .where(eq(productionWorkflowOrdersTable.id, id))
          .for("update");
        // Another company's order is indistinguishable from a missing one.
        if (!order || order.portalCustomerId !== customerId) {
          throw Object.assign(new Error("الصنف غير موجود"), { status: 404 });
        }
        // إلغاء متأخر اتسجّل قبل كده: الحالة لسه بتتحرك مع الإنتاج، فلازم نمنع التكرار صراحة.
        if (isCustomerCancelled(order)) {
          throw Object.assign(new Error("الصنف ده اتلغى قبل كده"), { status: 409 });
        }
        const isMine = order.submittedByMemberId === auth.memberId;
        let late = false;
        if (canCompany) {
          const decision = decideCompanyCancel(order.workflowStatus, maxStatus);
          if (!decision.allowed) {
            throw Object.assign(
              new Error(
                decision.reason === "finished"
                  ? "الصنف ده خلص أو ملغي قبل كده، ولا يمكن إلغاؤه"
                  : "الإلغاء في المرحلة دي محتاج تواصل مع المبيعات",
              ),
              { status: 409 },
            );
          }
          late = decision.late;
        } else {
          if (!isMine) throw Object.assign(new Error("الصنف غير موجود"), { status: 404 });
          assertCancellable(order.workflowStatus);
        }

        const [actor] = await tx
          .select({ fullName: portalUsersTable.fullName })
          .from(portalUsersTable)
          .where(eq(portalUsersTable.id, auth.userId))
          .limit(1);

        // ADR 0066: إلغاء متأخر = الإنتاج بيكمل (الحالة ما بتتغيّرش)، والإلغاء بيتسجّل كعلامة. الإلغاء المبكر زي ما هو (حالة cancelled).
        const cancelledAt = new Date();
        const [result] = late
          ? await tx
              .update(productionWorkflowOrdersTable)
              .set({
                customerCancelledAt: cancelledAt,
                customerCancelStage: order.workflowStatus,
                customerCancelReason: data.reason ?? null,
                customerCancelledByMemberId: auth.memberId,
                updatedAt: cancelledAt,
              })
              .where(eq(productionWorkflowOrdersTable.id, id))
              .returning()
          : await tx
              .update(productionWorkflowOrdersTable)
              .set({
                workflowStatus: "cancelled",
                cancelledById: customerId,
                cancelledByName: actor?.fullName ?? null,
                cancelledByRole: "customer",
                cancelledByMemberId: auth.memberId,
                cancelStage: order.workflowStatus,
                cancelReason: data.reason ?? null,
                cancelledAt,
                updatedAt: cancelledAt,
              })
              .where(eq(productionWorkflowOrdersTable.id, id))
              .returning();
        const invoiceOutcome: InvoiceCancelOutcome = await cancelInvoiceForSalesOrder(tx, order.salesOrderId, {
          source: late ? "customer_late_cancel" : "customer_cancel",
          productionOrderId: id,
          reason: data.reason ?? null,
          actorName: actor?.fullName ?? null,
        });
        await writePortalAudit(tx, {
          companyId: customerId,
          actorMemberId: auth.memberId,
          actorLabel: `member:${auth.memberId}`,
          action: late ? "order.cancelled_late" : "order.cancelled",
          targetType: "order",
          targetId: id,
          before: { status: order.workflowStatus },
          after: { by: isMine ? "submitter" : "company", stage: order.workflowStatus, productionContinues: late, invoice: invoiceOutcome },
          ip: req.ip,
          userAgent: req.get("user-agent"),
        });
        return { updated: result, late, stage: order.workflowStatus, invoiceOutcome };
      });

      await notifyRole("hr", {
        type: late ? "order.cancelled_late" : "portal_order_cancelled_by_customer",
        title: late ? "العميل ألغى صنفًا بعد بداية التنفيذ" : "العميل ألغى صنفًا من طلبه",
        body: `${updated.customerName || "عميل البوابة"} ألغى "${updated.productName}" (${updated.orderNumber})${late ? ` وهو في مرحلة ${stage}. الإنتاج هيكمل والناتج هيدخل المخزن حر (مش لعميل).` : "."}${invoiceOutcome === "cancelled" ? " الفاتورة اتلغت." : ""}`,
        referenceType: "production_workflow",
        referenceId: updated.id,
      });
      if (late) {
        for (const role of ["operations_manager", "chairman"] as const) {
          await notifyRole(role, {
            type: "order.cancelled_late",
            title: "إلغاء متأخر لطلب بوابة",
            body: `${updated.orderNumber} ألغاه العميل وهو في مرحلة ${stage}. الإنتاج بيكمل، وعند التسليم اختار المخزن وصنف المخزون عشان الناتج يتسجّل.${invoiceOutcome === "partial" ? " الفاتورة فيها أسطر شغالة تانية: محتاجة إشعار دائن بالسطر ده." : ""}`,
            referenceType: "production_workflow",
            referenceId: updated.id,
          });
        }
      }

      res.json({ message: "تم إلغاء الصنف", order: updated, lateCancel: late, invoice: invoiceOutcome });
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
