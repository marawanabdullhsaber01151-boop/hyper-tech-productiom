import { createHash } from "node:crypto";

export const CANONICAL_PRODUCTION_STATUSES = [
  "new",
  "awaiting_operations_claim",
  "claimed",
  "pending_supervisor",
  "materials_requested",
  "materials_approved",
  "materials_partial",
  "materials_rejected",
  "in_production",
  "held",
  "rework",
  "quality_check",
  "partially_completed",
  "completed",
  "delivery_pending_customer",
  "delivery_pending_warehouse",
  "delivered_customer",
  "delivered_warehouse",
  "cancelled",
  "corrected",
  "closed",
] as const;

export type CanonicalProductionStatus =
  (typeof CANONICAL_PRODUCTION_STATUSES)[number];

export type ProductionSourceType =
  | "direct_workflow"
  | "production_request"
  | "operations_case"
  | "sales_order"
  | "legacy_production_order"
  | "split_order";

export type ProductionOrderSnapshot = {
  product: {
    name: string;
    bomRecipeId: number | null;
    bom: unknown;
    routing: unknown;
  };
  customerRequirement: unknown;
  quantity: {
    value: string;
    unit: string;
  };
  dueDate: string | null;
  priority: string;
};

export const CANONICAL_PRODUCTION_TRANSITIONS: Readonly<
  Record<CanonicalProductionStatus, readonly CanonicalProductionStatus[]>
> = {
  new: ["awaiting_operations_claim", "cancelled"],
  awaiting_operations_claim: ["claimed", "cancelled"],
  claimed: ["materials_requested", "cancelled"],
  pending_supervisor: ["materials_requested", "cancelled"],
  materials_requested: [
    "materials_approved",
    "materials_partial",
    "materials_rejected",
    "cancelled",
  ],
  materials_approved: ["in_production", "cancelled"],
  materials_partial: ["in_production", "cancelled"],
  materials_rejected: ["cancelled"],
  in_production: [
    "quality_check",
    "held",
    "rework",
    "partially_completed",
    "cancelled",
  ],
  held: ["in_production", "quality_check", "rework", "cancelled"],
  rework: ["in_production", "quality_check", "held", "cancelled"],
  quality_check: [
    "quality_check",
    "rework",
    "partially_completed",
    "completed",
    "held",
    "cancelled",
  ],
  partially_completed: [
    "in_production",
    "quality_check",
    "completed",
    "held",
    "cancelled",
  ],
  completed: [
    "delivery_pending_customer",
    "delivery_pending_warehouse",
    "corrected",
    "cancelled",
  ],
  delivery_pending_customer: ["delivered_customer", "cancelled"],
  delivery_pending_warehouse: ["delivered_warehouse", "cancelled"],
  delivered_customer: ["closed", "corrected"],
  delivered_warehouse: ["closed", "corrected"],
  corrected: ["quality_check", "in_production", "closed"],
  closed: [],
  cancelled: [],
};

export function isCanonicalProductionStatus(
  value: string,
): value is CanonicalProductionStatus {
  return (CANONICAL_PRODUCTION_STATUSES as readonly string[]).includes(value);
}

export function canTransitionCanonicalProduction(
  from: string,
  to: string,
): to is CanonicalProductionStatus {
  return (
    isCanonicalProductionStatus(from) &&
    isCanonicalProductionStatus(to) &&
    CANONICAL_PRODUCTION_TRANSITIONS[from].includes(to)
  );
}

export function assertCanonicalProductionTransition(
  from: string,
  to: string,
): void {
  if (!canTransitionCanonicalProduction(from, to)) {
    throw Object.assign(
      new Error(`انتقال دورة الإنتاج غير مسموح: ${from} → ${to}`),
      { status: 409, code: "INVALID_CANONICAL_PRODUCTION_TRANSITION" },
    );
  }
}

/**
 * الانتقالات المسموحة من المسار العام /transition (درس L4): هي اللي من غير أي أثر على المخزون أو الجودة.
 * اللي ليه أثر (اعتماد المواد، الجودة، الاكتمال، التسليم) بيعدّي بس من مساراته المخصصة اللي بتعمل الأثر في نفس المعاملة.
 */
export const GENERIC_TRANSITION_TARGETS = ["held", "rework", "corrected", "closed", "in_production"] as const;
const GENERIC_RESUME_FROM = ["held", "rework", "corrected", "partially_completed"] as const;

export function genericTransitionAllowed(from: string, to: string): boolean {
  if (!canTransitionCanonicalProduction(from, to)) return false;
  if (!(GENERIC_TRANSITION_TARGETS as readonly string[]).includes(to)) return false;
  if (to === "in_production") return (GENERIC_RESUME_FROM as readonly string[]).includes(from);
  return true;
}

/** المسار المخصص لكل هدف ليه أثر (للرسالة بس). */
export const DEDICATED_ENDPOINT_HINT: Readonly<Record<string, string>> = {
  awaiting_operations_claim: "إنشاء الأمر",
  claimed: "استلام مدير التشغيل للأمر (operations-claim)",
  materials_requested: "طلب المواد (materials-check)",
  materials_approved: "قرار المخزن على المواد (warehouse-action)",
  materials_partial: "قرار المخزن على المواد (warehouse-action)",
  materials_rejected: "قرار المخزن على المواد (warehouse-action)",
  quality_check: "مرحلة الإنتاج (advance-stage)",
  completed: "قرار الجودة (quality-done)",
  partially_completed: "الإنجاز الجزئي (partial-completion)",
  delivery_pending_customer: "تسليم الأمر (deliver)",
  delivery_pending_warehouse: "تسليم الأمر (deliver)",
  delivered_customer: "تأكيد التسليم (confirm-delivery)",
  delivered_warehouse: "تأكيد التسليم (confirm-delivery)",
  cancelled: "إلغاء الأمر (cancel)",
};

export function assertGenericTransitionAllowed(from: string, to: string): void {
  if (!genericTransitionAllowed(from, to)) {
    const hint = DEDICATED_ENDPOINT_HINT[to];
    const canonical = canTransitionCanonicalProduction(from, to);
    throw Object.assign(
      new Error(
        canonical && hint
          ? `الانتقال ${from} → ${to} بيعمل أثر على المخزون أو الجودة، فبيتم من: ${hint}`
          : `الانتقال ${from} → ${to} غير مسموح من المسار العام`,
      ),
      { status: 409, code: "USE_DEDICATED_ENDPOINT" },
    );
  }
}

export function stableSnapshotJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableSnapshotJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSnapshotJson(record[key])}`)
    .join(",")}}`;
}

export function hashProductionSnapshot(snapshot: ProductionOrderSnapshot): string {
  return createHash("sha256")
    .update(stableSnapshotJson(snapshot))
    .digest("hex");
}

export function buildProductionOrderSnapshot(input: {
  productName: string;
  bomRecipeId: number | null;
  qty: string;
  unit: string;
  neededBy?: string | null;
  priority: string;
  customerRequirement?: unknown;
  bom?: unknown;
  routing?: unknown;
}): ProductionOrderSnapshot {
  return {
    product: {
      name: input.productName,
      bomRecipeId: input.bomRecipeId,
      bom: input.bom ?? null,
      routing: input.routing ?? null,
    },
    customerRequirement: input.customerRequirement ?? null,
    quantity: { value: input.qty, unit: input.unit },
    dueDate: input.neededBy ?? null,
    priority: input.priority,
  };
}

export function canonicalSourceKey(
  sourceType: ProductionSourceType,
  sourceId: number,
  sourceRevision = 1,
): string {
  return `${sourceType}:${sourceId}:r${sourceRevision}`;
}

export function requiredReasonForCanonicalTransition(
  from: string,
  to: string,
): boolean {
  return (
    to === "cancelled" ||
    to === "held" ||
    to === "rework" ||
    to === "corrected" ||
    from === "partially_completed"
  );
}

export const LIFECYCLE_ADJUSTMENT_TYPES = [
  "cancellation",
  "split",
  "partial_completion",
  "correction",
  "reversal",
  "closure",
] as const;

export type LifecycleAdjustmentType =
  (typeof LIFECYCLE_ADJUSTMENT_TYPES)[number];

export function isLifecycleAdjustmentType(
  value: string,
): value is LifecycleAdjustmentType {
  return (LIFECYCLE_ADJUSTMENT_TYPES as readonly string[]).includes(value);
}

export function assertReason(reason: string | null | undefined, message = "سبب الإجراء مطلوب") {
  if (!reason?.trim()) {
    throw Object.assign(new Error(message), {
      status: 400,
      code: "LIFECYCLE_REASON_REQUIRED",
    });
  }
}

export type LifecycleGate = {
  key: string;
  label: string;
  blocked: boolean;
  detail: string;
};

export function lifecycleGates(order: {
  workflowStatus: string;
  bomRecipeId?: number | null;
  snapshotHash?: string | null;
  supervisorId?: number | null;
  qualityControllerUserId?: number | null;
  closureEvidence?: unknown;
}): LifecycleGate[] {
  const gates: LifecycleGate[] = [
    {
      key: "canonical_identity",
      label: "هوية الأمر canonical",
      blocked: !order.snapshotHash,
      detail: order.snapshotHash
        ? "تم تجميد لقطة المصدر"
        : "لا توجد بصمة snapshot",
    },
    {
      key: "recipe",
      label: "وصفة التصنيع",
      blocked: !order.bomRecipeId,
      detail: order.bomRecipeId ? "مرتبطة" : "الوصفة غير مرتبطة",
    },
  ];
  if (["materials_approved", "materials_partial", "in_production", "quality_check"].includes(order.workflowStatus)) {
    gates.push({
      key: "team",
      label: "تعيين فريق التنفيذ",
      blocked: !order.supervisorId || !order.qualityControllerUserId,
      detail:
        order.supervisorId && order.qualityControllerUserId
          ? "المشرف ومراقب الجودة معيّنان"
          : "التعيين غير مكتمل",
    });
  }
  if (["closed"].includes(order.workflowStatus)) {
    gates.push({
      key: "closure_evidence",
      label: "دليل الإغلاق",
      blocked: !order.closureEvidence,
      detail: order.closureEvidence ? "الدليل محفوظ" : "دليل الإغلاق مفقود",
    });
  }
  return gates;
}

export type ConformanceOrder = {
  id: number;
  workflowStatus: string;
  lifecycleRevision: number;
  snapshotHash: string | null;
  canonicalSourceType: string | null;
  canonicalSourceId: number | null;
};

export function findProductionConformanceIssues(
  order: ConformanceOrder,
  eventRevisions: number[],
): string[] {
  const issues: string[] = [];
  if (!isCanonicalProductionStatus(order.workflowStatus)) {
    issues.push("UNKNOWN_STATUS");
  }
  if (!order.snapshotHash) issues.push("MISSING_SNAPSHOT_HASH");
  if (order.canonicalSourceType && !order.canonicalSourceId) {
    issues.push("SOURCE_ID_MISSING");
  }
  const sorted = [...eventRevisions].sort((a, b) => a - b);
  if (sorted.length && sorted[sorted.length - 1] !== order.lifecycleRevision) {
    issues.push("EVENT_REVISION_MISMATCH");
  }
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      issues.push("EVENT_REVISION_GAP");
      break;
    }
  }
  return issues;
}