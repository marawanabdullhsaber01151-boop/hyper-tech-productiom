/** قواعد تبويب «أوامر الإنتاج»: مين يعمل إيه وعلى أنهي حالة. السيرفر هو الحَكَم الفعلي، وده بس عشان نخفي الأزرار اللي هتترفض. */
import { MATERIALS_DECIDE_ROLES } from "./materialsRules";

/** نفس ACCESS.productionWorkflowRead في السيرفر. */
export const ORDER_VIEW_ROLES = [
  "chairman", "executive_manager", "operations_manager", "sales_manager", "hr", "hr_manager", "production_manager", "production_controller",
  "warehouse_manager", "storekeeper", "supervisor", "production_quality_controller", "quality_engineer", "raw_material_quality_controller",
] as const;
/** نفس POST /production-workflow (اللي يقدر يشوف القايمة منهم). */
export const ORDER_CREATE_ROLES = ["chairman", "executive_manager", "hr", "hr_manager"] as const;
/** نفس WIP_ORDER_CREATE_ROLES في السيرفر (POST /production-workflow/internal): أمر داخلي لمنتج وسيط. */
export const WIP_ORDER_CREATE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager"] as const;
export const ORDER_RECEIVE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager"] as const;
export const ORDER_DELIVER_ROLES = ORDER_RECEIVE_ROLES;
/** نفس صلاحية productionWorkflow.cancel الافتراضية. */
export const ORDER_CANCEL_ROLES = ["chairman", "executive_manager"] as const;
export const CONFIRM_CUSTOMER_ROLES = ["chairman", "executive_manager", "hr", "hr_manager"] as const;
export const CONFIRM_WAREHOUSE_ROLES = ["chairman", "executive_manager", "operations_manager", "warehouse_manager", "storekeeper"] as const;

export const ORDER_STATUSES = [
  "new", "awaiting_operations_claim", "claimed", "pending_supervisor", "materials_requested", "materials_approved", "materials_partial",
  "materials_rejected", "in_production", "held", "rework", "partially_completed", "quality_check", "completed", "delivery_pending_customer", "delivery_pending_warehouse",
  "delivered_customer", "delivered_warehouse", "cancelled", "closed", "corrected",
] as const;
export const FINAL_STATUSES = ["delivered_customer", "delivered_warehouse", "cancelled", "closed"] as const;
/** نفس lifecycleRoles في routes/production-lifecycle.ts. */
export const LIFECYCLE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "production_controller", "supervisor", "production_quality_controller", "warehouse_manager"] as const;
/** نفس أدوار PATCH /production-workflow/:id/dispatch. */
export const DISPATCH_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "production_controller"] as const;
/** نفس أدوار PATCH /production-workflow/:id/advance-stage. */
export const ADVANCE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "supervisor"] as const;
/** مراحل التنفيذ بالترتيب (نفس PRODUCTION_STAGES في السيرفر). */
export const STAGES = ["line_setup", "manufacturing", "assembly_packing", "ready_for_quality"] as const;

/** رقم المرحلة الحالية (من 0). المرحلة الفاضية = تجهيز الخط. */
export const stageIndex = (stage: string | null | undefined) => Math.max(0, STAGES.indexOf((stage || "line_setup") as (typeof STAGES)[number]));

/** نفس assertLifecycleRole للتصحيح (corrected). */
export const CORRECT_ROLES = ["chairman", "executive_manager", "production_manager", "quality_engineer"] as const;
export const ORDER_PRIORITIES = ["urgent", "high", "normal", "low"] as const;

const has = (list: readonly string[], role: string) => list.includes(role);

export type OrderAction = "advance" | "receive" | "cancel" | "deliver" | "confirm" | "dispatch" | "hold" | "resume" | "rework" | "partial" | "correct" | "decide";

/** الكمية الجزئية: أكبر من صفر وأقل من كمية الأمر (نفس قاعدة السيرفر). */
export function partialQtyError(qty: string, total: string): "bad" | "tooMuch" | null {
  if (!isPositiveQty(qty)) return "bad";
  return Number(qty) >= Number(total) ? "tooMuch" : null;
}

export interface OrderLike { workflowStatus: string; createdById?: number }

/** الإجراءات المتاحة للدور على الأمر (غير تعديل الموعد، لأنه مربوط بصاحب الطلب). */
export function orderActions(role: string, status: string): OrderAction[] {
  const out: OrderAction[] = [];
  if (status === "claimed" && has(ORDER_RECEIVE_ROLES, role)) out.push("receive");
  if (status === "completed" && has(ORDER_DELIVER_ROLES, role)) out.push("deliver");
  if (status === "delivery_pending_customer" && has(CONFIRM_CUSTOMER_ROLES, role)) out.push("confirm");
  if (status === "delivery_pending_warehouse" && has(CONFIRM_WAREHOUSE_ROLES, role)) out.push("confirm");
  if (status === "materials_requested" && has(MATERIALS_DECIDE_ROLES, role)) out.push("decide");
  if (status === "in_production" && has(ADVANCE_ROLES, role)) out.push("advance");
  if ((status === "materials_approved" || status === "materials_partial") && has(DISPATCH_ROLES, role)) out.push("dispatch");
  if (has(LIFECYCLE_ROLES, role)) {
    if (["in_production", "quality_check", "partially_completed", "rework"].includes(status)) out.push("hold");
    if (status === "held") out.push("resume");
    if (["in_production", "quality_check", "held"].includes(status)) out.push("rework");
    if (status === "in_production" || status === "quality_check") out.push("partial");
  }
  if (["completed", "delivered_customer", "delivered_warehouse"].includes(status) && has(CORRECT_ROLES, role)) out.push("correct");
  if (!has(FINAL_STATUSES, status) && has(ORDER_CANCEL_ROLES, role)) out.push("cancel");
  return out;
}

/** تعديل موعد التسليم: صاحب الطلب بس (نفس قاعدة السيرفر NEEDED_BY_LOCKED) وقبل النهاية. */
export const canEditNeededBy = (userId: number | undefined, order: OrderLike) =>
  userId !== undefined && order.createdById === userId && !has(FINAL_STATUSES, order.workflowStatus);

/** تحديد/تعديل طول المنتج: نفس أدوار الاستلام، وقبل تجهيز الخامات بس (نفس حدود المسار في السيرفر، ADR 0071). */
export const LENGTH_EDIT_ROLES = ["production_manager", "operations_manager", "executive_manager", "chairman"] as const;
export const LENGTH_EDIT_STATUSES = ["new", "awaiting_operations_claim", "claimed", "pending_supervisor"] as const;
export const canSetLength = (role: string, order: { workflowStatus: string }) => has(LENGTH_EDIT_ROLES, role) && has(LENGTH_EDIT_STATUSES, order.workflowStatus);

export const canCreateOrder = (role: string) => has(ORDER_CREATE_ROLES, role);
export const canCreateInternalOrder = (role: string) => has(WIP_ORDER_CREATE_ROLES, role);
export const canViewOrders = (role: string) => has(ORDER_VIEW_ROLES, role);

/** الحالات اللي «الدور بتاعها» مسؤول عنها، لفلتر «ينتظر إجراءك» (حتى لو إجراءاتها في شاشات تانية). */
const WAITING: Record<string, readonly string[]> = {
  claimed: ORDER_RECEIVE_ROLES,
  pending_supervisor: ["supervisor"],
  materials_requested: MATERIALS_DECIDE_ROLES,
  materials_approved: DISPATCH_ROLES,
  materials_partial: DISPATCH_ROLES,
  held: ["production_manager", "supervisor"],
  in_production: ["supervisor"],
  quality_check: ["production_quality_controller", "quality_engineer"],
  completed: ORDER_DELIVER_ROLES,
  delivery_pending_customer: CONFIRM_CUSTOMER_ROLES,
  delivery_pending_warehouse: CONFIRM_WAREHOUSE_ROLES,
};
export const isWaitingForRole = (role: string, status: string) => has(WAITING[status] ?? [], role);

/** الدور المسؤول عن الخطوة الجاية، لعرض «عند مين الأمر؟». */
export function ownerRoleKey(status: string): string {
  if (status === "new" || status === "awaiting_operations_claim") return "operations";
  if (status === "claimed" || status === "completed") return "production_manager";
  if (["pending_supervisor", "in_production", "held", "rework", "partially_completed"].includes(status)) return "supervisor";
  if (status === "materials_approved" || status === "materials_partial") return "production_manager";
  if (status === "materials_requested" || status === "delivery_pending_warehouse") return "warehouse";
  if (status === "materials_rejected") return "production_manager";
  if (status === "quality_check") return "quality";
  if (status === "delivery_pending_customer") return "hr";
  return "none";
}

export function countByStatus(rows: Array<{ workflowStatus: string }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.workflowStatus] = (out[r.workflowStatus] ?? 0) + 1;
  return out;
}

export type OrderGroup = "waiting" | "inProgress" | "done" | "cancelled";
export function groupOf(status: string): OrderGroup {
  if (status === "cancelled" || status === "closed") return "cancelled";
  if (status === "delivered_customer" || status === "delivered_warehouse" || status === "corrected") return "done";
  if (["new", "awaiting_operations_claim", "claimed", "pending_supervisor", "materials_rejected"].includes(status)) return "waiting";
  return "inProgress";
}

/** أمر متأخر: موعد التسليم عدّى وهو لسه مش في حالة نهائية. التاريخ بصيغة YYYY-MM-DD. */
export function isOverdue(neededBy: string | null | undefined, status: string, today: string): boolean {
  if (!neededBy || has(FINAL_STATUSES, status)) return false;
  return neededBy.slice(0, 10) < today;
}

/** أقل مشرف/مراقب حِمل (الأقل أوامر جارية) كاقتراح تلقائي عند الاستلام، والأول في القايمة لو التعادل. */
export function leastLoaded<T extends { id: number; activeCount: number }>(list: T[]): T | undefined {
  let best: T | undefined;
  for (const x of list) if (!best || x.activeCount < best.activeCount) best = x;
  return best;
}

export function receiveError(v: { supervisorId: string; qcId: string; line: string; startDate: string; operational: string; pendingReason: string }):
  "supervisor" | "qc" | "line" | "start" | "pending" | null {
  if (!v.supervisorId) return "supervisor";
  if (!v.qcId) return "qc";
  if (!v.line.trim()) return "line";
  if (!v.startDate) return "start";
  if (v.operational === "pending" && !v.pendingReason.trim()) return "pending";
  return null;
}

export const QTY_RE = /^\d+(\.\d{1,4})?$/;
export const isPositiveQty = (s: string) => QTY_RE.test(s.trim()) && Number(s) > 0;

/** مرآة لـ src/lib/orderIntakeCore.ts (checkOrderCreate): نفس الحدود، واختبار التطابق بيمسك أي اختلاف. */
export const CREATE_QTY_RE = /^\d+(\.\d{1,3})?$/;
const isRealDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
};
/** تاريخ اليوم بتوقيت القاهرة YYYY-MM-DD. */
export const cairoToday = (now: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export type CreateErrorKind = "recipe" | "qty" | "customer" | "date" | "datePast" | "phone" | "email";

export function createError(
  v: { recipeId: string; qty: string; customer: string; neededBy: string; phone?: string; email?: string },
  today: string = cairoToday(),
): CreateErrorKind | null {
  if (!v.recipeId) return "recipe";
  const qty = v.qty.trim();
  if (!CREATE_QTY_RE.test(qty) || Number(qty) <= 0) return "qty";
  if (!v.customer.trim()) return "customer";
  if (!v.neededBy || !isRealDate(v.neededBy)) return "date";
  if (v.neededBy < today) return "datePast";
  const phone = (v.phone ?? "").trim();
  if (phone && phone.replace(/\D/g, "").length < 7) return "phone";
  const email = (v.email ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "email";
  return null;
}

export type InternalErrorKind = "recipe" | "qty" | "date" | "datePast";
/** تحقق أمر داخلي لمنتج وسيط: منتج وكمية وتاريخ مطلوب (مش في الماضي)، من غير عميل. */
export function internalOrderError(v: { recipeId: string; qty: string; neededBy: string }, today: string = cairoToday()): InternalErrorKind | null {
  if (!v.recipeId) return "recipe";
  const qty = v.qty.trim();
  if (!CREATE_QTY_RE.test(qty) || Number(qty) <= 0) return "qty";
  if (!v.neededBy || !isRealDate(v.neededBy)) return "date";
  if (v.neededBy < today) return "datePast";
  return null;
}
