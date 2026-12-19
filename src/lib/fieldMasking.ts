import { BOM_COST_ROLES } from "./bomExplosionCore";
export const FIELD_VISIBILITY: Record<string, Record<string, readonly string[]>> = {
  inventory_items: {
    unitPrice: ["chairman", "executive_manager", "hr", "hr_manager", "warehouse_manager", "storekeeper"],
    supplierId: ["chairman", "executive_manager", "hr", "hr_manager", "purchasing_manager", "buyer", "warehouse_manager", "storekeeper"],
    // متوسط التكلفة (49ب): تكلفة الشركة نفسها، للإدارة العليا بس (أضيق من سعر الوحدة).
    avgCost: ["chairman", "executive_manager"],
  },
  sales_order_items: {
    unitPrice: ["chairman", "executive_manager", "sales_manager", "hr", "hr_manager"],
  },
};

export const FACTORY_FLOOR_ROLES = new Set([
  "production_manager",
  "supervisor",
  "production_controller",
  "production_quality_controller",
  "quality_engineer",
  "raw_material_quality_controller",
]);

export const PRODUCTION_CUSTOMER_PII_FIELDS = [
  "customerName",
  "customerPhone",
  "customerEmail",
  "customerAddress",
  "portalCustomerId",
  "salesOrderId",
  "salesOrderRef",
  "rootSalesOrderId",
  "parentWorkflowOrderId",
  "createdById",
  "createdByName",
] as const;

/**
 * Serialization boundary for production workflow responses. The frontend
 * cannot opt out of this: the route removes the fields before res.json().
 */
export function maskProductionWorkflowPayload<T>(payload: T, userRole: string): T {
  if (!FACTORY_FLOOR_ROLES.has(userRole)) return payload;

  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== "object") return value;
    if (value instanceof Date) return value;
    const result: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const field of PRODUCTION_CUSTOMER_PII_FIELDS) delete result[field];
    for (const [key, child] of Object.entries(result)) result[key] = visit(child);
    return result;
  };

  return visit(payload) as T;
}

export function maskFields<T extends object>(
  resourceType: string,
  rows: T | T[],
  userRole: string,
): T | T[] {
  const fields = FIELD_VISIBILITY[resourceType] ?? {};
  const mask = (row: T): T => {
    const result = { ...row } as Record<string, unknown>;
    for (const [field, roles] of Object.entries(fields)) {
      if (!roles.includes(userRole)) delete result[field];
    }
    return result as T;
  };
  return Array.isArray(rows) ? rows.map(mask) : mask(rows);
}

/** الأدوار اللي مسموح لها ترى الأرقام المالية في /dashboard (قيمة المخزون والإيرادات). */
export const DASHBOARD_FINANCIAL_ROLES: readonly string[] = ["chairman", "executive_manager"];

/**
 * /dashboard متاح لأدوار التشغيل (مدير العمليات/الإنتاج/متحكم الإنتاج) عشان أرقام الإنتاج والجودة والمخزون،
 * لكن قيمة المخزون والإيرادات أرقام مالية: بتتشال من الرد قبل res.json() لغير الأدوار المالية.
 */
export function maskDashboardPayload<T extends { inventory?: Record<string, unknown>; sales?: Record<string, unknown> }>(
  payload: T,
  userRole: string,
): T {
  if (DASHBOARD_FINANCIAL_ROLES.includes(userRole)) return payload;
  const inventory = payload.inventory ? { ...payload.inventory } : payload.inventory;
  if (inventory) delete inventory.totalValue;
  let sales = payload.sales ? { ...payload.sales } : payload.sales;
  if (sales) {
    delete sales.totalRevenue;
    const trend = sales.trend as Record<string, unknown> | undefined;
    if (trend) {
      const t = { ...trend };
      delete t.last7DaysRevenue;
      sales = { ...sales, trend: t };
    }
  }
  return { ...payload, inventory, sales };
}

/**
 * ADR 0069: تكلفة الأمر المجمّدة بتتشال من أي رد لدور مش في أدوار التكلفة. بتتطبق في apiEnvelope (حدود تسلسل الرد لكل المسارات،
 * مش اختيار الواجهة ولا مسار بعينه). نسخ-عند-الكتابة: لو مفيش الحقل بترجع نفس الكائن من غير نسخ.
 */
export function stripFrozenCostUnlessAllowed<T>(payload: T, userRole: string, allowedRoles: readonly string[] = BOM_COST_ROLES): T {
  if (allowedRoles.includes(userRole)) return payload;
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      let out: unknown[] | null = null;
      value.forEach((v, i) => {
        const r = visit(v);
        if (r !== v) { out ??= [...value]; out[i] = r; }
      });
      return out ?? value;
    }
    if (!value || typeof value !== "object" || value instanceof Date) return value;
    const obj = value as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    if ("frozenCostPiasters" in obj) { out = { ...obj }; delete out.frozenCostPiasters; }
    for (const [k, v] of Object.entries(obj)) {
      const r = visit(v);
      if (r !== v) { out ??= { ...obj }; out[k] = r; }
    }
    return out ?? value;
  };
  return visit(payload) as T;
}
